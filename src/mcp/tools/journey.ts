import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UserFacingError } from "../../core/types.js";
import { addDays, isCalendarDate, localMidnightEpoch, serviceDayStartEpoch, toLocal } from "../../core/time.js";
import { operatorsWithoutTimetable } from "../../store/horizon.js";
import { journeyAlertLines, journeyAlerts } from "../../journey/alerts.js";
import { NO_FARE_DATA_REASON, planAndCompare } from "../../journey/compare.js";
import { noTripFeedReason } from "../../journey/csa.js";
import { operatorAlertFeeds, relevantAlertFeeds } from "../../realtime/alert-feeds.js";
import { overlayInputs } from "../../realtime/overlay.js";
import type { RtAlert, RtSnapshot } from "../../realtime/types.js";
import type { Place } from "../../journey/types.js";
import { resolveStop } from "../../stops/index.js";
import { outsideRegion, outsideText } from "../../stops/util.js";
import { CO_LOCATED_M, type NearPoint } from "../../stops/resolve.js";
import { expiredTimetables } from "../../store/index.js";
import type { ToolContext } from "../context.js";
import { failure, guarded, ok } from "../respond.js";
import { purchaseInfo } from "./fares.js";
import { consentParam, stopsDeps } from "./stops.js";
import { reasonText } from "../../stops/phrases.js";

/** Name candidates closer than this to the first one are treated as one place (e.g. metro + FGC + Rodalies at Pl. Catalunya). */
const SAME_PLACE_M = CO_LOCATED_M;

export const placeShape = (side: "from" | "to") => ({
  [`${side}_stop_id`]: z.string().max(200).optional().describe(`${side} stop id (from resolve_stop)`),
  [`${side}_query`]: z.string().max(120).optional().describe(`${side} place or stop name`),
  [`${side}_lat`]: z.number().min(-90).max(90).optional(),
  [`${side}_lon`]: z.number().min(-180).max(180).optional(),
});

type PlaceArgs = Record<string, unknown>;

/** Resolve one side of a journey. Returns a Place, or a candidate list the user must choose from. */
export function resolvePlace(
  ctx: ToolContext,
  a: PlaceArgs,
  side: "from" | "to",
  consent: boolean | undefined,
  near?: NearPoint,
) {
  const stopId = a[`${side}_stop_id`] as string | undefined;
  const query = a[`${side}_query`] as string | undefined;
  const lat = a[`${side}_lat`] as number | undefined;
  const lon = a[`${side}_lon`] as number | undefined;
  // An empty string counts as not given: clients often send "" for fields they do not use.
  const given = [!!stopId && `${side}_stop_id`, !!query && `${side}_query`, (lat !== undefined || lon !== undefined) && `${side}_lat/${side}_lon`].filter(Boolean);
  if (given.length > 1) throw new UserFacingError("bad-input", `Give only one of ${given.join(", ")} for the ${side === "from" ? "origin" : "destination"}; they conflict.`);
  if (stopId) {
    if (!ctx.get().store.getStop(stopId)) throw new UserFacingError("unknown-stop", `Unknown stop id '${stopId}'. Use resolve_stop.`);
    return { place: { kind: "stop", stopId } as Place, note: null };
  }
  if (lat !== undefined && lon !== undefined) {
    if (!consent) {
      throw new UserFacingError(
        "location-permission-required",
        `Coordinates were given for '${side}' without location_consent=true. Only use a location the user explicitly shared for this request; otherwise ask for a place name.`,
      );
    }
    if (outsideRegion(ctx.region, lat, lon)) throw new UserFacingError("out-of-region", outsideText(ctx.coverageName ?? ctx.region.name));
    return { place: { kind: "coord", lat, lon, label: side === "from" ? "your location" : "destination" } as Place, note: null };
  }
  if (query) {
    const r = resolveStop(stopsDeps(ctx), { query, ...(near ? { near } : {}) });
    const first = r.candidates[0];
    if (r.status === "resolved" && first) return { place: { kind: "stop", stopId: first.stopId } as Place, note: null };
    if (r.status === "ambiguous" && r.candidates.length > 1 && first && r.candidates.every((c) => distanceM(c, first) <= SAME_PLACE_M)) {
      return {
        place: { kind: "coord", lat: first.lat, lon: first.lon, label: first.name } as Place,
        note: `'${query}' matched several co-located stops (${r.candidates.map((c) => c.stopId).join(", ")}); planned from the area around ${first.name}.`,
      };
    }
    // Same name in several places (e.g. a town and another city's metro station named after it): never pick
    // one by proximity to the other endpoint — the rider chooses (proximity only ORDERS the candidates).
    return { candidates: r };
  }
  throw new UserFacingError("missing-place", `Give ${side}_stop_id, ${side}_query, or ${side}_lat/${side}_lon.`);
}

/**
 * The user-shared coordinates of one side, if that side was given as lat/lon (consent already checked by
 * resolvePlace). Only a rider's own location orders the other side's candidates: a NAMED endpoint is no
 * evidence (H2: "Girona" → "Barcelona Sants" must not favour Barcelona's metro station Girona).
 */
function sharedLocation(a: PlaceArgs, side: "from" | "to", r: ReturnType<typeof resolvePlace>): NearPoint | null {
  const lat = a[`${side}_lat`];
  const lon = a[`${side}_lon`];
  if (!("place" in r) || typeof lat !== "number" || typeof lon !== "number") return null;
  return { lat, lon, label: side === "from" ? "your location" : "the shared destination location" };
}

/**
 * Both sides of a journey. When one side is a user-shared location and the other is ambiguous, the
 * ambiguous side's candidates are listed nearest to that location first. It stays ambiguous: never auto-picked.
 */
export function resolvePlaces(ctx: ToolContext, a: PlaceArgs, consent: boolean | undefined) {
  let from = resolvePlace(ctx, a, "from", consent);
  let to = resolvePlace(ctx, a, "to", consent);
  const fromAnchor = sharedLocation(a, "from", from);
  const toAnchor = sharedLocation(a, "to", to);
  if ("candidates" in to && fromAnchor) to = resolvePlace(ctx, a, "to", consent, fromAnchor);
  else if ("candidates" in from && toAnchor) from = resolvePlace(ctx, a, "from", consent, toAnchor);
  return { from, to };
}

/** Every candidate, with operator, lines and distance from the first, so same-named stops in different towns are told apart. */
export function candidateList(r: ReturnType<typeof resolveStop>): string {
  if (r.status !== "ambiguous") return "";
  const lines = (ls: string[]) => (ls.length ? `, lines ${ls.slice(0, 8).join(", ")}${ls.length > 8 ? ", …" : ""}` : "");
  const items = r.candidates.map((c, i) => `${i + 1}. ${c.name} [${c.stopId}] — ${c.operatorName ?? "unknown operator"}${lines(c.lines)}${c.distanceHint ? ` (${c.distanceHint})` : ""}`);
  return ` Candidates: ${items.join("; ")}. Same-named stops can be in different towns (a city's metro or bus stop may share another town's name); do not assume one.`;
}

function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

/** Epoch of a wall-clock time (seconds since local midnight, < 24 h) on a local date, DST-aware. */
export function wallClockToEpoch(date: string, wallSeconds: number, tz: string): number {
  let epoch = localMidnightEpoch(date, tz) + wallSeconds;
  // Correct for a DST switch between midnight and the requested time (at most two passes).
  for (let i = 0; i < 2; i++) {
    const got = toLocal(epoch, tz);
    const gotSeconds = got.seconds + (got.date === date ? 0 : got.date > date ? 86400 : -86400);
    if (gotSeconds === wallSeconds) break;
    epoch += wallSeconds - gotSeconds;
  }
  return epoch;
}

/**
 * Service date + SERVICE seconds (since noon − 12 h, as GTFS stop_times) for an optional
 * "YYYY-MM-DD" / "HH:MM" wall-clock time, defaulting to now in the region timezone. On DST days
 * service seconds differ from wall-clock seconds by the switch; times ≥ 24:00 are taken as
 * service times as given (up to 47:59, as in timetables). Invalid input is rejected, never normalized:
 * a date that is not a real calendar day, or a time with minutes ≥ 60 or hours ≥ 48.
 */
export function whenOf(ctx: ToolContext, date?: string, time?: string): { date: string; seconds: number } {
  const tz = ctx.region.timezone;
  const nowEpoch = Math.floor(ctx.now() / 1000);
  const now = toLocal(nowEpoch, tz);
  let d = now.date;
  if (date !== undefined) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    d = m ? `${m[1]}${m[2]}${m[3]}` : "";
    if (!isCalendarDate(d)) throw new UserFacingError("bad-date", `date '${date}' is not a real calendar date in YYYY-MM-DD form (e.g. 2026-12-11).`);
  }
  let epoch: number;
  if (time === undefined) {
    // "Now" on another date means the current wall-clock time on that date.
    epoch = d === now.date ? nowEpoch : wallClockToEpoch(d, now.seconds, tz);
  } else {
    const t = /^(\d{1,2}):(\d{2})$/.exec(time);
    if (!t || Number(t[1]) > 47 || Number(t[2]) > 59) {
      throw new UserFacingError("bad-time", `time '${time}' is not a valid HH:MM time (minutes 00–59; hours 00–23, or 24–47 for after midnight on the same service day).`);
    }
    const s = Number(t[1]) * 3600 + Number(t[2]) * 60;
    if (s >= 86400) return { date: d, seconds: s };
    epoch = wallClockToEpoch(d, s, tz);
  }
  const seconds = epoch - serviceDayStartEpoch(d, tz);
  // Before this service day starts (e.g. 00:30 on the autumn DST day): it belongs to the previous one.
  if (seconds < 0) {
    const prev = addDays(d, -1);
    return { date: prev, seconds: epoch - serviceDayStartEpoch(prev, tz) };
  }
  return { date: d, seconds };
}

export const riderCategoriesParam = z
  .array(z.string().max(100))
  .max(50)
  .optional()
  .describe("Rider categories the USER confirmed (omit if not asked — never infer; [] = none apply).");

export function registerJourneyTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "plan_journey",
    {
      title: "Plan and compare journeys (time, transfers, fare)",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Multimodal journey planning across the integrated operators, comparing alternatives on travel time, transfers and fare, with per-leg live/scheduled confidence. " +
        "For each of from and to give exactly ONE of *_stop_id, *_query (a name) or *_lat + *_lon (a user-shared location, requires location_consent). " +
        "An ambiguous name returns candidates: ask the user which one. Real-time delays/cancellations are applied where operators publish them.",
      inputSchema: {
        ...placeShape("from"),
        ...placeShape("to"),
        location_consent: consentParam.optional(),
        date: z.string().max(20).optional().describe("YYYY-MM-DD, a real calendar date (default today, local time)"),
        time: z.string().max(20).optional().describe("Departure time HH:MM, minutes 00–59 (default now); 24:00–47:59 = after midnight on the same service day"),
        apply_realtime: z.boolean().optional().describe("Default true"),
        rider_categories: riderCategoriesParam,
        max_alternatives: z.number().int().min(1).max(5).optional(),
      },
    },
    guarded(async (a: PlaceArgs) => {
      // Validate date/time before anything else: invalid input is rejected, never normalized.
      const when = whenOf(ctx, a.date as string | undefined, a.time as string | undefined);
      const consent = a.location_consent as boolean | undefined;
      const { from, to } = resolvePlaces(ctx, a, consent);
      // Every unresolved side in one answer, so the user is asked once for both.
      const open = ([["origin", from], ["destination", to]] as const).flatMap(([side, r]) => ("candidates" in r && r.candidates ? [[side, r.candidates] as const] : []));
      if (open.length) {
        return failure(
          "place-ambiguous",
          `${open.map(([side, c]) => `The ${side} is ambiguous or unknown: ${c.message}${candidateList(c)}`).join(" ")} Ask the user which one they mean.`,
          Object.fromEntries(open),
        );
      }
      const s = ctx.get();
      const applyRealtime = (a.apply_realtime as boolean | undefined) ?? true;
      const overlay = applyRealtime ? await s.realtime.buildOverlay() : undefined;
      const plan = await planAndCompare(
        {
          from: (from as { place: Place }).place,
          to: (to as { place: Place }).place,
          date: when.date,
          departSeconds: when.seconds,
          ...(a.max_alternatives ? { maxAlternatives: a.max_alternatives as number } : {}),
          ...(overlay ? { overlay, applyRealtime: true } : { applyRealtime: false }),
        },
        {
          store: s.store,
          region: s.region,
          fareEngine: s.fares,
          riderCategoryIds: (a.rider_categories as string[] | undefined) ?? null,
          expiredTimetables: (d) => expiredTimetables(s.store, s.region, d),
          now: ctx.now,
        },
      );
      const placeNotes = [from, to].map((r) => ("note" in r ? r.note : null)).filter(Boolean);
      const realtimeOperators = overlay ? overlayInputs(overlay) : [];
      // An operator without any timetable has no scheduled times either: no-data, not scheduled-only.
      const noTimetable = new Set(operatorsWithoutTimetable(s.store, s.region).map((o) => o.id));
      const noTripFeed = s.region.operators
        .filter((o) => noTripFeedReason(s.region, o.id) !== null)
        .map((o) => ({
          operatorId: o.id,
          coverage: noTimetable.has(o.id) ? ("no-data" as const) : ("scheduled-only" as const),
          reason: noTimetable.has(o.id) ? "no-valid-timetable" : "operator-has-no-trip-feed",
          detail: noTripFeedReason(s.region, o.id)!,
          feedId: null,
          source: null,
          fetchedAt: null,
          feedTimestamp: null,
          ageSeconds: null,
          fromCache: null,
        }));
      // The summary names only operators running a leg of a returned alternative (all of them when none is
      // returned); realtimeOperators below keeps every operator's status.
      const onPlan = new Set(plan.alternatives.flatMap((x) => x.itinerary.legs.flatMap((l) => (l.mode === "transit" && l.operatorId ? [l.operatorId] : []))));
      const relevant = (o: { operatorId: string }) => plan.alternatives.length === 0 || onPlan.has(o.operatorId);
      const rtNote = overlay
        ? `Live data used: ${
            [
              ...realtimeOperators.filter(relevant).map(
                (o) =>
                  `${o.operatorId} ${o.coverage}${o.reason ? ` (${reasonText(o.reason)})` : ""}${o.source ? ` — ${o.source}` : ""}` +
                  (o.feedId
                    ? ` [feed ${o.feedId}${o.feedTimestamp ? `, feed time ${o.feedTimestamp}` : ""}${o.fetchedAt ? `, fetched ${o.fetchedAt}` : ""}` +
                      `${o.ageSeconds !== null ? `, ${o.ageSeconds} s old` : ""}${o.fromCache ? ", cached" : ""}]`
                    : ""),
              ),
              ...noTripFeed.filter(relevant).map((o) => `${o.operatorId} ${o.coverage} (${reasonText(o.reason)})`),
            ].join(", ") || "none"
          }.`
        : "Real-time not applied (timetable only).";
      const experimental = plan.alternatives.some((x) => x.experimental)
        ? "Experimental: some alternatives combine several operators; cross-operator stitching is experimental."
        : null;
      const priced = plan.alternatives.some((x) => (x.fare.reference?.cents ?? 0) > 0); // a walk costs 0
      const fareNote = s.fares ? (priced ? s.fares.oldPricesNote() : null) : `Fares: unknown — ${NO_FARE_DATA_REASON}.`;
      // Alerts on the legs (regions that opt in): fetched per operator on the plan, warnings only.
      let alertNotes: string[] = [];
      let alertData = {};
      if (s.region.alertsInJourneys && plan.alternatives.length) {
        const legs = plan.alternatives.flatMap((x) => x.itinerary.legs.flatMap((l) => (l.mode === "transit" && l.operatorId ? [l] : [])));
        const snaps: Array<RtSnapshot<RtAlert>> = [];
        const noSource: string[] = [];
        for (const op of [...new Set(legs.map((l) => l.operatorId!))]) {
          const own = legs.filter((l) => l.operatorId === op);
          const feeds = operatorAlertFeeds(s.region, op);
          const ids = feeds.length <= 1 ? [undefined] : relevantAlertFeeds(s.region, op, { stopIds: own.flatMap((l) => [l.fromStopId, l.toStopId]), routeIds: own.map((l) => l.routeId) }).map((f) => f.id);
          if (!feeds.length) noSource.push(op);
          else for (const f of ids) snaps.push(await s.realtime.alerts(op, f));
        }
        const notLive = [...new Set(snaps.flatMap((x) => (x.coverage === "live" ? [] : [x.operatorId])))];
        const stop = (id: string) => s.store.getStop(id);
        const found = journeyAlerts(plan.alternatives.map((x) => x.itinerary), snaps, { name: (id) => stop(id)?.name ?? null, parent: (id) => stop(id)?.parentStation ?? null }, s.region.languages);
        alertNotes = [
          ...journeyAlertLines(found, plan.alternatives.length),
          ...(noSource.length ? [`Alerts could not be checked for ${noSource.join(", ")} (no live alert source here).`] : []),
          ...(notLive.length ? [`Alerts could not be checked for ${notLive.join(", ")} (the alert feed gave no current data).`] : []),
        ];
        alertData = {
          alerts: found,
          alertFeeds: snaps.map((x) => ({ operatorId: x.operatorId, feedId: x.feedId, coverage: x.coverage, reason: x.note.reason, fetchedAt: x.provenance?.fetchedAt ?? null, feedTimestamp: x.provenance?.feedTimestamp ?? null })),
        };
      }
      return ok([plan.explanation, ...placeNotes, ...alertNotes, rtNote, ...(experimental ? [experimental] : []), ...(fareNote ? [fareNote] : [])].join("\n"), {
        plan,
        ...alertData,
        experimental: experimental !== null,
        realtimeOperators: [...realtimeOperators, ...(overlay ? noTripFeed : [])],
        staticProvenance: s.store.provenance(),
        purchase: purchaseInfo(s.region),
      });
    }),
  );
}
