/**
 * TrainService: numbered-train status and the running-train snapshot. Fetches each train operator's
 * trip updates and vehicle positions through RealtimeService (cached per feed TTL, so every tool
 * call shares one upstream fetch) and builds views with src/trains/build.ts.
 */
import type { RegionConfig } from "../config/types.js";
import { addDays, toLocal } from "../core/time.js";
import type { RealtimeService } from "../realtime/service.js";
import type { StaticStore } from "../store/types.js";
import { haversineM } from "../store/text.js";
import { freshness } from "../realtime/overlay.js";
import { buildTrains, collectLive, dropTwinViews, hhmm, makeView, trainVariants, type DelayDoubts, type OperatorLive } from "./build.js";
import { trainPhrases } from "./phrases.js";
import type { TrainSnapshot, TrainView } from "./types.js";

export interface TrainStatusArgs {
  trainNumber?: string;
  /** YYYYMMDD service day; default: today (or yesterday's run when it is still running). */
  date?: string;
  delayedOnly?: boolean;
  minDelayMinutes?: number;
  /** List mode: trains the live feeds report cancelled (instead of the running ones). */
  cancelledOnly?: boolean;
  /** Matches product, category or line, case-insensitive (e.g. "AVE", "high-speed", "C4"). */
  product?: string;
  near?: { lat: number; lon: number; radiusKm: number; label: string };
  limit?: number;
  language?: string;
}

export interface TrainStatusResult {
  status: "ok" | "ambiguous" | "not-found" | "unavailable";
  mode: "train" | "list";
  trains: TrainView[];
  /** Matching running trains before `limit` (list mode). */
  totalMatching: number;
  /** List mode: age of the oldest live trip-update feed the list was built from (seconds); null without one. */
  feedAgeSeconds?: number | null;
  feeds: TrainSnapshot["feeds"];
  disclaimer: string;
  summary: string;
}

const MAX_LIMIT = 100;
/** "Delayed" everywhere (counts, delayed_only): at least 5 min late. */
export const DELAYED_SECONDS = 300;
/** How late a train is known to be: its live delay, or the lower bound its reported position sets when that contradicts the feed's delay. */
export const lateness = (t: TrainView): number => t.delaySeconds ?? t.delayConflict?.atLeastSeconds ?? 0;

/** How long a built train list is reused while the live feeds it came from are unchanged (seconds). */
const BUILD_REUSE_SECONDS = 10;
type Built = ReturnType<typeof buildTrains>;
// Per real-time service (one per running store): the last build, keyed by the feed payloads it used.
// Repeated train_status calls inside one feed TTL then share one build.
const lastBuild = new WeakMap<object, { store: StaticStore; at: number; key: unknown[]; built: Built }>();

/**
 * A reused build with the ages it reports brought to this call: each feed's note and provenance (age, fromCache) from
 * this call's snapshots, each position's age plus the time since the build. Whatever else the build decided (a train's
 * state, a position turning stale) can lag by up to BUILD_REUSE_SECONDS.
 */
function aged(built: Built, elapsed: number, inputs: OperatorLive[]): Built {
  return {
    ...built,
    trains: elapsed === 0 ? built.trains : built.trains.map((t) => (t.position?.ageSeconds != null ? { ...t, position: { ...t.position, ageSeconds: t.position.ageSeconds + elapsed } } : t)),
    feeds: built.feeds.map((f, i) => {
      const { tu, vp } = inputs[i]!;
      return {
        ...f,
        tripUpdates: tu?.note ?? f.tripUpdates,
        vehiclePositions: vp?.note ?? f.vehiclePositions,
        provenance: [tu?.provenance, vp?.provenance].filter((p): p is NonNullable<typeof p> => !!p),
      };
    }),
  };
}

export class TrainService {
  constructor(
    private readonly region: RegionConfig,
    private readonly store: StaticStore,
    private readonly realtime: RealtimeService,
    private readonly now: () => number,
  ) {}

  private async live(): Promise<OperatorLive[]> {
    const cfg = this.region.trains;
    if (!cfg) return [];
    return Promise.all(
      cfg.operators.map(async (t) => {
        const op = this.region.operators.find((o) => o.id === t.operatorId)!;
        const has = (kind: string) => this.region.realtimeFeeds.some((f) => f.kind === kind && (f.operatorId === op.id || op.realtimeFeedIds.includes(f.id)));
        const [tu, vp] = await Promise.all([
          has("trip-updates") ? this.realtime.tripUpdates(op.id) : Promise.resolve(null),
          has("vehicle-positions") ? this.realtime.vehiclePositions(op.id) : Promise.resolve(null),
        ]);
        return { cfg: t, op, tu, vp };
      }),
    );
  }

  private build(now: number, inputs: OperatorLive[]): Built {
    const key = inputs.flatMap((i) => [i.tu?.items, i.tu?.coverage, i.vp?.items, i.vp?.coverage]);
    const prev = lastBuild.get(this.realtime);
    if (prev && prev.store === this.store && now >= prev.at && now - prev.at < BUILD_REUSE_SECONDS && key.every((k, i) => k === prev.key[i])) {
      return aged(prev.built, now - prev.at, inputs);
    }
    const built = buildTrains(this.region, this.store, now, inputs);
    lastBuild.set(this.realtime, { store: this.store, at: now, key, built });
    return built;
  }

  private nowEpoch(): number {
    return Math.floor(this.now() / 1000);
  }

  /** Trips whose live delay is contradicted by other live data (the same build train_status lists from). */
  async delayDoubts(): Promise<DelayDoubts> {
    if (!this.region.trains) return new Map();
    return this.build(this.nowEpoch(), await this.live()).doubts;
  }

  /** Every train with live data (running, plus not-started/arrived/stale entries the feeds carry). */
  async snapshot(): Promise<TrainSnapshot> {
    const inputs = await this.live();
    const { trains, feeds } = this.build(this.nowEpoch(), inputs);
    return {
      generatedAt: new Date(this.now()).toISOString(),
      regionId: this.region.id,
      trains,
      feeds,
      counts: (() => {
        const running = trains.filter((t) => t.state === "running");
        return {
          running: running.length,
          reported: running.filter((t) => t.position?.class === "reported").length,
          estimated: running.filter((t) => t.position?.class === "estimated").length,
          stale: running.filter((t) => t.position?.class === "stale").length,
          delayed: running.filter((t) => lateness(t) >= DELAYED_SECONDS).length,
          cancelled: trains.filter((t) => t.state === "cancelled").length,
        };
      })(),
      disclaimer: this.region.trains?.disclaimer ?? "",
    };
  }

  async status(args: TrainStatusArgs): Promise<TrainStatusResult> {
    const ph = trainPhrases(args.language);
    const disclaimer = this.region.trains?.disclaimerByLanguage?.[ph.primary] ?? this.region.trains?.disclaimer ?? "";
    if (!this.region.trains) {
      return { status: "unavailable", mode: args.trainNumber ? "train" : "list", trains: [], totalMatching: 0, feeds: [], disclaimer, summary: "This region has no numbered-train data." };
    }
    const inputs = await this.live();
    const now = this.nowEpoch();
    const tz = this.region.timezone;
    const posText = (t: TrainView) => {
      if (!t.position) return "";
      if (t.position.class === "estimated") return ph.estimatedPosition;
      if (t.position.class === "stale") return ph.stalePosition;
      const cfg = this.region.trains!.operators.find((o) => o.operatorId === t.operatorId);
      const src = cfg?.positionSourceLabels?.[ph.primary] ?? t.position.source;
      return ph.position(src, t.position.ageSeconds !== null ? ph.ago(t.position.ageSeconds) : "");
    };
    // `older`: mark a train matched to the previous daily timetable file (single answers say it in their notes instead).
    const line = (t: TrainView, older = true): string => {
      const name = `${t.product}${t.line && t.line !== t.product ? ` ${t.line}` : ""} ${t.trainNumber}`;
      // A cancelled train is named by its departure (its number alone is easy to confuse in a list).
      const route = `${t.origin.name}${t.state === "cancelled" ? ` ${hhmm(Date.parse(t.origin.scheduledDeparture) / 1000, tz)}` : ""} → ${t.destination.name}`;
      const delay =
        t.state === "cancelled"
          ? ""
          : t.delayConflict
            ? `${t.delayConflict.reason === "cancel-conflict" ? ph.cancelUnclear(t.delayConflict.ownFeedCancelled === true) : t.delayConflict.atLeastSeconds !== null ? ph.delayUnclear(Math.round(t.delayConflict.atLeastSeconds / 60)) : ph.delayOutdated} (${ph.label(t.delayLabel)})`
            : t.delaySeconds === null
              ? `${ph.noDelay} (${ph.label(t.delayLabel)})`
            : `${t.delaySeconds >= 60 ? ph.late(Math.round(t.delaySeconds / 60)) : t.delaySeconds <= -60 ? ph.early(Math.round(-t.delaySeconds / 60)) : ph.onTime} (${ph.label("LIVE")})`;
      const next = t.nextStop
        ? ph.next(t.nextStop.name, `${hhmm(Date.parse(t.nextStop.estimatedArrival ?? t.nextStop.scheduledArrival) / 1000, tz)} (${ph.label(t.nextStop.label)})`)
        : "";
      // The other number's live state only when it contradicts this one (a cancellation one feed does not report).
      const otherState = (a: NonNullable<TrainView["alsoRunsAs"]>[number]) =>
        a.cancelled && t.state !== "cancelled" ? `, ${ph.state.cancelled}` : !a.cancelled && (t.state === "cancelled" || t.delayConflict?.ownFeedCancelled) && a.delaySeconds !== null ? `, ${ph.notCancelledThere}` : "";
      const also = t.alsoRunsAs?.length
        ? ph.alsoRunsAs(t.alsoRunsAs.map((a) => `${a.product}${a.line && a.line !== a.product ? ` ${a.line}` : ""} ${a.trainNumber} (${a.from} → ${a.to}${otherState(a)})`).join(", "))
        : "";
      return [name, route, ph.state[t.state], delay, next, posText(t), also, older && t.timetableFromPreviousFile ? ph.olderTimetable : ""].filter(Boolean).join(" · ");
    };

    if (args.trainNumber) {
      const raw = args.trainNumber.trim().replace(/\s+/g, "");
      const forms = /^\d+$/.test(raw) ? [...new Set([raw, raw.replace(/^0+(?=\d)/, ""), ...[4, 5, 6].map((w) => raw.replace(/^0+(?=\d)/, "").padStart(w, "0"))])] : [raw];
      const today = toLocal(now, tz).date;
      const dates = args.date ? [args.date] : [today, addDays(today, -1)];
      const { accs } = collectLive(this.store, inputs, this.region.staticFeeds.some((f) => f.trainIdentity), freshness(this.region, now));
      const views: TrainView[] = [];
      for (const live of inputs) {
        for (const n of forms) {
          for (const d of dates) {
            if (trainVariants(this.region, this.store, live.op.id, n, d).length === 0) continue;
            const v = makeView(this.region, this.store, now, live, n, d, accs.get(`${live.op.id}|${n}|${d}`) ?? null, { includeStops: true }, { accs, inputs });
            if (v) views.push(v);
          }
        }
      }
      // Without a date: yesterday's run only while it is still on the way; otherwise today's.
      const candidates = args.date
        ? views
        : views.filter((v) => v.serviceDate === today || v.state === "running" || v.state === "arrived").filter((v, _, all) => v.serviceDate === today ? !all.some((o) => o.operatorId === v.operatorId && o.trainNumber === v.trainNumber && o.serviceDate !== today && o.state === "running") : true);
      // One number in both Renfe timetables for one physical train: one answer, not an ambiguity.
      const picked = [...candidates];
      dropTwinViews(this.store, picked);
      const { feeds } = this.build(now, inputs);
      if (picked.length === 0) {
        return { status: "not-found", mode: "train", trains: [], totalMatching: 0, feeds, disclaimer, summary: `${ph.notFound(raw, args.date ?? today)} ${disclaimer}` };
      }
      if (new Set(picked.map((v) => v.key)).size > 1) {
        return {
          status: "ambiguous",
          mode: "train",
          trains: picked,
          totalMatching: picked.length,
          feeds,
          disclaimer,
          summary: `${ph.ambiguous(raw)} ${picked.map((v, i) => `${i + 1}. ${v.operatorName}: ${line(v)} [${v.serviceDate}]`).join("; ")}.`,
        };
      }
      const v = picked[0]!;
      const notes = v.noteCodes.map((c) => ph.notes[c.code](c.n ?? 0)).join(" ");
      return { status: "ok", mode: "train", trains: [v], totalMatching: 1, feeds, disclaimer, summary: `${line(v, false)}.${notes ? ` ${notes}` : ""} ${disclaimer}` };
    }

    const { trains, feeds } = this.build(now, inputs);
    const minDelay = Math.max((args.minDelayMinutes ?? 0) * 60, args.delayedOnly ? DELAYED_SECONDS : 0);
    const want = args.product?.trim().toLowerCase();
    let list = trains.filter((t) => t.state === (args.cancelledOnly ? "cancelled" : "running"));
    if (minDelay > 0) list = list.filter((t) => lateness(t) >= minDelay);
    if (want) list = list.filter((t) => [t.product, t.category, t.line ?? "", t.gtfsLabel ?? ""].some((s) => s.toLowerCase() === want));
    if (args.near) {
      const { lat, lon, radiusKm } = args.near;
      list = list.filter((t) => t.position && t.position.class !== "stale" && haversineM(lat, lon, t.position.lat, t.position.lon) <= radiusKm * 1000);
    }
    list.sort((a, b) => (minDelay > 0 ? lateness(b) - lateness(a) : 0) || (a.trainNumber < b.trainNumber ? -1 : 1));
    const limit = Math.min(MAX_LIMIT, Math.max(1, args.limit ?? 20));
    const shown = list.slice(0, limit);
    const ages = inputs.flatMap((i) => (i.tu?.coverage === "live" && i.tu.provenance?.ageSeconds != null ? [i.tu.provenance.ageSeconds] : []));
    const feedAgeSeconds = ages.length ? Math.max(...ages) : null;
    const age = feedAgeSeconds === null ? "" : ` (${ph.feedAge(feedAgeSeconds < 60 ? `${feedAgeSeconds} s` : `${Math.round(feedAgeSeconds / 60)} min`)})`;
    // "With live data" only when a listed train's operator has live trip updates now; otherwise the feeds are stale or unavailable.
    const liveOps = new Set(inputs.filter((i) => i.tu?.coverage === "live").map((i) => i.op.id));
    const running = list.some((t) => liveOps.has(t.operatorId)) ? ph.running(list.length) : ph.runningNotLive(list.length);
    const head = `${args.cancelledOnly ? ph.cancelledList(list.length) : running}${args.near ? ` (${args.near.label}, ${args.near.radiusKm} km)` : ""}${age}:`;
    const none = args.cancelledOnly ? ph.noneCancelled : liveOps.size ? ph.noneMatch : ph.noneLive;
    const summary = shown.length ? `${head} ${shown.map((t) => line(t)).join("; ")}.${list.length > shown.length ? ` (+${list.length - shown.length})` : ""} ${disclaimer}` : `${none}${age} ${disclaimer}`;
    return { status: "ok", mode: "list", trains: shown, totalMatching: list.length, feedAgeSeconds, feeds, disclaimer, summary };
  }
}
