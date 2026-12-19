/**
 * On-demand disruption check of one journey (no polling, no monitoring: callable by an external
 * worker later). Plain JSON data in and out.
 *
 *  1. Journey: a previously planned Itinerary (JSON round-tripped is fine) or {from, to, date,
 *     departSeconds}, which is planned exactly as plan_journey plans it (with the same live overlay) and its
 *     recommended alternative checked, so both tools reason from the same live journey.
 *  2. Live inputs: one overlay from the TripUpdates of EVERY region operator with a trip feed (so a
 *     re-planned alternative on another operator is live-checked too), plus the Alerts of every
 *     operator on the journey and on the alternative. Each input is reported with provenance and
 *     freshness; alert feeds that could not be used are stated as caveats. Only `live` inputs count.
 *  3. assessItinerary → per-leg status (estimates labelled) and per-transfer verdict; never blended.
 *  4. Relevant alerts: live alerts active now whose informed entities name a trip, route or stop of a
 *     transit leg. A stop matches a leg boarding or alighting there or at a platform whose static
 *     parent_station is that stop. A selector naming a trip applies to that trip's run on its
 *     start_date only (at its stop, when it names one), never to other trains of its line nor to the
 *     same trip id on another service day; a trip id the timetable does not know, or a run without a
 *     service date on the alert or the leg, is reported as uncertain, never widened. Effects UNKNOWN_EFFECT / OTHER_EFFECT are
 *     "unclassified — may be disruptive, read the text" (Renfe and FGC classify nothing), never
 *     "not disruptive".
 *  5. Status:
 *     - "cannot-assess": no transit leg has live data and no live alert worries about the journey;
 *     - "disrupted": live data shows a canceled / skipped leg or a missed connection;
 *     - "at-risk": endangered connection, a leg ≥ 5 min late, or an alert with a known disruptive
 *       effect that applies to the journey, from a live alert feed (even when no leg has live trip data:
 *       the alert is live evidence);
 *     - "partially-unknown": nothing found, but some legs have no live data, the alerts of an
 *       operator on the journey could not be checked, or an applicable alert publishes no usable effect
 *       (UNKNOWN_EFFECT / OTHER_EFFECT / none — on a line or stop of the journey, or for its own train)
 *       or names a train that cannot be identified with certainty (impact unknown — even with no live
 *       leg). Such an alert is listed, never dropped, but never makes a journey at-risk on its own;
 *     - "no-disruption-found": every transit leg is live-verified and nothing was found.
 *  6. When disrupted / at-risk: re-plan with real-time from the current position — the boarding stop
 *     of the first transit leg that has not departed (live departure when known), or the original
 *     origin if that is the first leg — and recommend the best alternative (fare-aware ranking of
 *     compare.ts). Coordinates from a client-supplied itinerary are only reused with location
 *     consent; otherwise the first/last stop of the journey is used, and that is said.
 */
import { UserFacingError, type StaticProvenance } from "../core/types.js";
import { addDays, isServiceDate, serviceDayStartEpoch, toLocal } from "../core/time.js";
import { formatCents, type FareEngine } from "../fares/index.js";
import { assessItinerary, type ItineraryAssessment } from "../journey/assess.js";
import { compareItineraries, planAndCompare, type ComparedAlternative } from "../journey/compare.js";
import { windowMemo } from "../journey/connections.js";
import { noTripFeedReason, REALTIME_LOOKBACK_SECONDS, type CsaRegion } from "../journey/csa.js";
import type { Itinerary, Place, TransitLeg, WalkEnd } from "../journey/types.js";
import { OLDER_TIMETABLE_DETAIL, overlayInputs } from "../realtime/overlay.js";
import type { RealtimeService } from "../realtime/service.js";
import type { RtAlert, RtSnapshot } from "../realtime/types.js";
import { describeExpired, relevantExpired, type ExpiredTimetable } from "../store/horizon.js";
import type { StaticStore } from "../store/types.js";
import { namesNoLineStopOrTrain, operatorAlertFeeds, relevantAlertFeeds } from "../realtime/alert-feeds.js";
import { alertText, collapse, quoteDescription } from "../realtime/alert-text.js";

export { ALERT_DESCRIPTION_MAX_CHARS, alertText, quoteDescription } from "../realtime/alert-text.js";

export type CheckInput = { itinerary: Itinerary } | { from: Place; to: Place; date: string; departSeconds: number };

export interface CheckDeps {
  store: StaticStore;
  region: CsaRegion;
  /** null when the region has no fare data (fares reported unknown). */
  fareEngine: FareEngine | null;
  realtime: Pick<RealtimeService, "tripUpdates" | "alerts" | "buildOverlay">;
  /** Operators whose static timetable does not cover a service date (store/horizon.ts). */
  expiredTimetables?: (serviceDate: string) => ExpiredTimetable[];
  riderCategoryIds: string[] | null;
  /** Epoch ms; defaults to Date.now. Should match the RealtimeService clock. */
  now?: () => number;
  /** The user consented to using coordinates contained in a supplied itinerary. Default false. */
  locationConsent?: boolean;
  /** Preferred alert languages, most preferred first. Default: the alert's own language order. */
  languages?: string[];
}

export interface RtInputProvenance {
  operatorId: string;
  kind: "trip-updates" | "alerts";
  feedId: string;
  coverage: string;
  reason: string | null;
  detail: string;
  /** Source label, including "[REPLAY of recorded snapshot]" in replay mode. */
  source: string | null;
  fetchedAt: string | null;
  feedTimestamp: string | null;
  ageSeconds: number | null;
  fromCache: boolean | null;
}

export interface RelevantAlert {
  operatorId: string;
  entityId: string;
  cause: string;
  effect: string;
  /** "unclassified": UNKNOWN/OTHER effect — may be disruptive, read the text. */
  classification: "disruptive" | "unclassified" | "informational";
  /** Alert text: the header as published (the description when the header is empty). */
  text: string;
  language: string | null;
  /**
   * The description, in full, when it says more than `text` (null when absent or a repeat of it). The
   * report's text shows it whitespace-collapsed and shortened past ALERT_DESCRIPTION_MAX_CHARS, with a marker.
   */
  description: string | null;
  /** Which leg ids the alert names, e.g. "route ROD_51T0033R2". */
  matches: string[];
  /**
   * What the matches name. "line-or-stop": a line, stop or station of the journey (no trip in the
   * selector). "trip": only the journey's own train (a trip-specific selector naming a trip of a leg).
   * "unresolved-trip": a train that could not be identified with certainty, at a stop or line of the
   * journey — its id is not in the timetable, or the alert or the leg gives no service date to tell its
   * run apart. It may or may not be this train, so it is never widened to the whole stop or line.
   * "undetermined": a train id not in the timetable, from an operator of the journey, whose selector
   * names no stop and no line — whether it concerns this journey cannot be determined; never widened.
   */
  appliesTo: "line-or-stop" | "trip" | "unresolved-trip" | "undetermined";
}

export interface DisruptionReport {
  status: "disrupted" | "at-risk" | "partially-unknown" | "no-disruption-found" | "cannot-assess";
  checkedAt: string;
  original: Itinerary;
  /** The journey uses several operators: cross-operator stitching is experimental. */
  experimental: boolean;
  assessment: ItineraryAssessment;
  alerts: RelevantAlert[];
  replannedFrom: { place: Place; date: string; departSeconds: number; reason: string } | null;
  /** Recommended alternative under current conditions (null when none was needed or found). */
  alternative: ComparedAlternative | null;
  /** Live alerts naming the alternative's legs. */
  alternativeAlerts: RelevantAlert[];
  /** Fare of the original journey under the same reference title as the alternative. */
  originalFare: ComparedAlternative["fare"] | null;
  explanation: string;
  provenance: RtInputProvenance[];
  staticProvenance: StaticProvenance;
}

/**
 * A live delay (arrival, else departure) of at least this much on any leg makes the journey at-risk, which
 * triggers the re-plan for a faster option. A smaller delay is reported per leg ("delayed") but on its own
 * changes no status: it still endangers a connection through assess.ts's transfer check, which works
 * from the actual transfer slack, not from this value. Not set by any requirement: a product choice, kept equal
 * to the re-plan's ranking tolerance (compare.ts TIME_TOLERANCE_SECONDS): arrivals within it of the earliest
 * rank as equal and the cheapest wins, so a smaller delay could not make a faster alternative the
 * recommendation. Early running never counts.
 */
export const SIGNIFICANT_DELAY_SECONDS = 5 * 60;
const DISRUPTIVE_EFFECTS = new Set(["NO_SERVICE", "REDUCED_SERVICE", "SIGNIFICANT_DELAYS", "DETOUR", "MODIFIED_SERVICE", "STOP_MOVED"]);
const UNCLASSIFIED_EFFECTS = new Set(["UNKNOWN_EFFECT", "OTHER_EFFECT", ""]);
/** Disclosed on every re-plan: the planner applies live trip updates, never service alerts. */
const REPLAN_IGNORES_ALERTS = "Re-planning applies live trip updates only; service alerts (closures, detours) are not taken into account.";
const LIVE_STATUSES = new Set(["on-time", "delayed", "early", "canceled", "board-stop-skipped", "alight-stop-skipped"]);
const min = (s: number) => `${Math.round(Math.abs(s) / 60)} min`;
const hhmm = (s: number) => {
  const m = Math.floor((((s % 86400) + 86400) % 86400) / 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
/** The widest scope among an alert's matches: a line/stop match outweighs a trip match, which outweighs an unknown train. */
/** Match label of a notice that names no line, stop or train (e.g. network-wide). */
const NO_SELECTOR_MATCH = "no line, stop or train named (may concern the whole network)";
const scopeOf = (kinds: Set<RelevantAlert["appliesTo"]>): RelevantAlert["appliesTo"] =>
  kinds.has("line-or-stop") ? "line-or-stop" : kinds.has("trip") ? "trip" : kinds.has("unresolved-trip") ? "unresolved-trip" : "undetermined";
const rides = (it: Itinerary) => it.legs.filter((l): l is TransitLeg => l.mode === "transit");

function provOf(op: string, kind: RtInputProvenance["kind"], s: RtSnapshot<unknown>): RtInputProvenance {
  return {
    operatorId: op,
    kind,
    feedId: s.feedId,
    coverage: s.coverage,
    reason: s.note.reason,
    detail: s.note.detail,
    source: s.provenance?.source ?? null,
    fetchedAt: s.provenance?.fetchedAt ?? null,
    feedTimestamp: s.provenance?.feedTimestamp ?? null,
    ageSeconds: s.provenance?.ageSeconds ?? null,
    fromCache: s.provenance?.fromCache ?? null,
  };
}

export async function checkJourney(input: CheckInput, deps: CheckDeps): Promise<DisruptionReport> {
  const nowMs = (deps.now ?? Date.now)();
  const nowEpoch = Math.floor(nowMs / 1000);
  // Service date + SERVICE seconds of "now" (since noon − 12 h): they differ from wall-clock seconds on
  // DST days; before that day's service start (autumn switch) "now" belongs to the previous day.
  const wallDate = toLocal(nowEpoch, deps.region.timezone).date;
  const localDate = nowEpoch < serviceDayStartEpoch(wallDate, deps.region.timezone) ? addDays(wallDate, -1) : wallDate;
  const local = { date: localDate, seconds: nowEpoch - serviceDayStartEpoch(localDate, deps.region.timezone) };
  // One connection window per call: the initial plan and the re-plan share it when they can.
  const memo = windowMemo(deps.store);
  const planDeps = { ...deps, fetchConnections: memo.fetch };

  // --- trip updates: one overlay over every region operator with a trip feed, also used to plan a from/to journey
  const overlay = await deps.realtime.buildOverlay();
  let original: Itinerary;
  let planned: Awaited<ReturnType<typeof planAndCompare>> | null = null;
  if ("itinerary" in input) {
    original = input.itinerary;
  } else {
    // With planning areas every plan reads its own layers, which the memo passes through: a prefetch would be wasted
    // (on spain, every service in Spain over four hours).
    if (input.date === local.date && !deps.region.planner.areas) {
      const w = deps.region.planner.searchWindowSeconds;
      memo.prefetch(input.date, Math.min(input.departSeconds, local.seconds - REALTIME_LOOKBACK_SECONDS), Math.max(input.departSeconds, local.seconds) + w);
    }
    planned = await planAndCompare({ ...input, overlay, applyRealtime: true }, planDeps);
    const best = planned.recommended !== null ? planned.alternatives[planned.recommended] : undefined;
    if (!best) {
      const expired = planned.notes.some((n) => n.code === "no-connection-timetable-expired");
      const before = planned.notes.some((n) => n.code === "no-connection-before-timetable");
      throw new UserFacingError(expired ? "timetable-expired" : before ? "before-timetable" : "no-journey", `No journey found to check: ${planned.notes.map((n) => n.message).join(" ")}`);
    }
    original = best.itinerary;
  }
  const opsOf = (it: Itinerary) => [...new Set(rides(it).map((l) => l.operatorId).filter((o): o is string => o !== null))];
  const operators = opsOf(original);
  const experimental = operators.length > 1;

  const provenance: RtInputProvenance[] = overlayInputs(overlay).map((i) => ({ kind: "trip-updates" as const, ...i }));
  for (const op of operators) {
    if (!provenance.some((p) => p.operatorId === op)) provenance.push(provOf(op, "trip-updates", await deps.realtime.tripUpdates(op)));
  }
  const tuOf = (op: string | null) => provenance.find((p) => p.kind === "trip-updates" && p.operatorId === op);

  // --- alerts: per operator, the alert feeds covering the itinerary's legs of that operator (an operator
  // with metro and bus alert feeds is checked against each on its own); each fetched once per call.
  const alertSnaps = new Map<string, RtSnapshot<RtAlert>>(); // `${op}|${feedId}` ("" = the operator's only feed)
  const feedsOf = (it: Itinerary, op: string): string[] => {
    if (operatorAlertFeeds(deps.region, op).length <= 1) return [""];
    const legs = rides(it).filter((l) => l.operatorId === op);
    return relevantAlertFeeds(deps.region, op, { stopIds: legs.flatMap((l) => [l.fromStopId, l.toStopId]), routeIds: legs.map((l) => l.routeId) }).map((f) => f.id);
  };
  const snapsOf = (it: Itinerary, op: string) =>
    feedsOf(it, op).flatMap((f) => {
      const s = alertSnaps.get(`${op}|${f}`);
      return s ? [s] : [];
    });
  const alertsFor = async (it: Itinerary) => {
    for (const op of opsOf(it)) {
      for (const f of feedsOf(it, op)) {
        const k = `${op}|${f}`;
        if (alertSnaps.has(k)) continue;
        const s = f === "" ? await deps.realtime.alerts(op) : await deps.realtime.alerts(op, f);
        alertSnaps.set(k, s);
        provenance.push(provOf(op, "alerts", s));
      }
    }
  };
  // Parent station of a platform-level stop, used only when the static data has that station.
  const parents = new Map<string, string | null>();
  const parentOf = (stopId: string): string | null => {
    if (!parents.has(stopId)) {
      const p = deps.store.getStop(stopId)?.parentStation ?? null;
      parents.set(stopId, p !== null && deps.store.getStop(p) !== undefined ? p : null);
    }
    return parents.get(stopId)!;
  };
  // "stop S" when the leg boards/alights at S; "station S (platform P)" when P's parent station is S.
  const atStop = (l: TransitLeg, stopId: string): string | null => {
    if (l.fromStopId === stopId || l.toStopId === stopId) return `stop ${stopId}`;
    const p = [l.fromStopId, l.toStopId].find((s) => parentOf(s) === stopId);
    return p ? `station ${stopId} (platform ${p})` : null;
  };
  type Match = { label: string; kind: RelevantAlert["appliesTo"] };
  const matchAlerts = (it: Itinerary): RelevantAlert[] => {
    const rs = rides(it);
    const routes = new Set(rs.map((l) => l.routeId));
    const anyAt = (stopId: string) => rs.map((l) => atStop(l, stopId)).find((x) => x !== null) ?? null;
    const matchesOf = (e: RtAlert["informedEntities"][number]): Match[] => {
      if (e.rtTripId !== null) {
        if (e.tripId === null) {
          // Unknown train: never widened to its stop or line; reported as uncertain when it is at a stop or on a line of the journey.
          const where = e.stopId !== null ? anyAt(e.stopId) : e.routeId !== null && routes.has(e.routeId) ? `route ${e.routeId}` : null;
          if (e.stopId === null && e.routeId === null) {
            // Nothing to place it by: kept (never dropped, never widened), its applicability stated as unknown.
            return [{ label: `train ${e.rtTripId} (not found in the timetable; the alert names no stop or line, so whether it concerns this journey cannot be determined)`, kind: "undetermined" }];
          }
          return where ? [{ label: `train ${e.rtTripId} (not found in the timetable) at ${where}`, kind: "unresolved-trip" }] : [];
        }
        // A trip id names one run per service day: only a leg on that trip AND that service date (at the
        // named stop, when there is one). Another date is another train. No date on either side: uncertain.
        for (const l of rs.filter((x) => x.tripId === e.tripId)) {
          const where = e.stopId !== null ? atStop(l, e.stopId) : "";
          if (where === null) continue;
          const at = where ? ` at ${where}` : "";
          if (!isServiceDate(e.startDate) || !isServiceDate(l.serviceDate)) {
            const why = !isServiceDate(e.startDate) ? "the alert gives no service date" : "the journey leg has no service date";
            return [{ label: `trip ${e.tripId}${at}, run not identified (${why}): may or may not be your train`, kind: "unresolved-trip" }];
          }
          if (e.startDate === l.serviceDate) return [{ label: `trip ${e.tripId}${at}`, kind: "trip" }];
        }
        return [];
      }
      // Line AND stop named: "this line at that stop" — only a leg of that line at that stop (or station) matches.
      if (e.routeId && e.stopId) {
        const where = rs.filter((l) => l.routeId === e.routeId).map((l) => atStop(l, e.stopId!)).find((x) => x !== null);
        return where ? [{ label: `route ${e.routeId} at ${where}`, kind: "line-or-stop" }] : [];
      }
      const where = e.stopId ? anyAt(e.stopId) : null;
      return [
        ...(e.routeId && routes.has(e.routeId) && !e.stopId ? [{ label: `route ${e.routeId}`, kind: "line-or-stop" as const }] : []),
        ...(where ? [{ label: where, kind: "line-or-stop" as const }] : []),
      ];
    };
    const out: RelevantAlert[] = [];
    for (const op of opsOf(it)) {
      for (const snap of snapsOf(it, op)) {
      if (snap.coverage !== "live") continue;
      for (const alert of snap.items) {
        const active = alert.activePeriods.length === 0 || alert.activePeriods.some((p) => (p.start ?? -Infinity) <= nowEpoch && nowEpoch <= (p.end ?? Infinity));
        if (!active) continue;
        // A notice that names no line, stop or train (e.g. network-wide) may concern any journey: kept, undetermined.
        const found: Match[] = namesNoLineStopOrTrain(alert.informedEntities) ? [{ label: NO_SELECTOR_MATCH, kind: "undetermined" }] : alert.informedEntities.flatMap(matchesOf);
        // On a line of this journey at a stop that could not be located: may or may not concern these
        // stops, so it is reported (never dropped) and a disruptive effect is downgraded to "may be disruptive".
        const unlocated =
          found.length === 0
            ? [...new Set(alert.informedEntities.flatMap((e) => (e.unlocatedRouteId && routes.has(e.unlocatedRouteId) ? [`route ${e.unlocatedRouteId} at a stop that could not be located`] : [])))]
            : [];
        if (found.length === 0 && unlocated.length === 0) continue;
        const matches = [...new Set([...found.map((m) => m.label), ...unlocated])];
        const kinds = new Set(found.map((m) => m.kind));
        const appliesTo = scopeOf(unlocated.length ? new Set<RelevantAlert["appliesTo"]>(["line-or-stop"]) : kinds);
        const t = alertText(alert, deps.languages);
        const effectClass = DISRUPTIVE_EFFECTS.has(alert.effect) ? "disruptive" : UNCLASSIFIED_EFFECTS.has(alert.effect) ? "unclassified" : "informational";
        const classification = (unlocated.length || appliesTo === "unresolved-trip" || appliesTo === "undetermined") && effectClass === "disruptive" ? "unclassified" : effectClass;
        // Operators publish the same notice under several entity ids: list it once, with every match.
        const dup = out.find((x) => x.operatorId === op && x.text === t.text && x.description === t.description && x.effect === alert.effect && t.text !== "");
        if (dup) {
          dup.matches = [...new Set([...dup.matches, ...matches])];
          dup.appliesTo = scopeOf(new Set([dup.appliesTo, appliesTo]));
          if (classification === "disruptive") dup.classification = "disruptive";
          continue;
        }
        out.push({ operatorId: op, entityId: alert.entityId, cause: alert.cause, effect: alert.effect, classification, text: t.text, language: t.language, description: t.description, matches, appliesTo });
      }
      }
    }
    return out;
  };
  await alertsFor(original);
  const alerts = matchAlerts(original);
  const assessment = assessItinerary(original, overlay, deps.store, deps.region.planner, deps.region);

  // --- status
  // A known disruptive effect that applies to the journey: at risk. No usable effect (UNKNOWN / OTHER /
  // none), at any scope: impact unknown (partially-unknown), not at risk — some operators attach effect-less
  // notices about other sections' works to every line, which would otherwise flag on-time trains.
  const worrying = (a: RelevantAlert) => a.classification === "disruptive";
  const uncertain = alerts.filter((a) => a.classification === "unclassified");
  let status: DisruptionReport["status"];
  const alertsUnchecked = operators.filter((op) => {
    const ss = snapsOf(original, op);
    return ss.length === 0 || ss.some((s) => s.coverage !== "live");
  });
  // A worrying alert from a LIVE alert feed is live evidence even when no leg has live trip data.
  if (assessment.liveLegs === 0) status = alerts.some(worrying) ? "at-risk" : uncertain.length ? "partially-unknown" : "cannot-assess";
  else if (assessment.overall === "disrupted") status = "disrupted";
  else if (
    assessment.overall === "at-risk" ||
    alerts.some(worrying) ||
    assessment.legs.some((l) => (l.arrivalDelaySeconds ?? l.departureDelaySeconds ?? 0) >= SIGNIFICANT_DELAY_SECONDS)
  )
    status = "at-risk";
  else if (assessment.liveLegs < assessment.transitLegs || alertsUnchecked.length > 0 || uncertain.length > 0) status = "partially-unknown";
  else status = "no-disruption-found";

  // --- wording helpers
  const legLabel = (it: Itinerary, i: number) => {
    const l = it.legs[i] as TransitLeg;
    const sf = deps.store.getStop(l.fromStopId)?.name ?? l.fromStopId;
    const st = deps.store.getStop(l.toStopId)?.name ?? l.toStopId;
    return `${l.routeShortName ?? l.routeId} (${l.operatorId ?? "unknown operator"}) ${hhmm(l.scheduledDepartureSeconds)} ${sf} → ${st}`;
  };
  const sourceOf = (op: string | null) => {
    const p = tuOf(op);
    return p?.source ? `${p.source}${p.ageSeconds !== null ? `, feed ${p.ageSeconds} s old` : ""}${p.fromCache ? ", cached" : ""}` : "no live source";
  };
  const appliesNote = (a: RelevantAlert) =>
    a.appliesTo === "trip"
      ? " — applies to your train only"
      : a.appliesTo === "unresolved-trip"
        ? " — names a train that could not be identified with certainty: it may or may not be yours (not applied to the whole stop or line)"
        : a.appliesTo === "undetermined"
          ? a.matches.includes(NO_SELECTOR_MATCH)
            ? " — names no line, stop or train: it may concern the whole network; whether it concerns this journey cannot be determined"
            : " — names a train not found in the timetable and no stop or line: whether it concerns this journey cannot be determined (not applied to any stop or line)"
          : "";
  const alertLine = (a: RelevantAlert) =>
    `Alert (${a.operatorId}, ${a.classification === "unclassified" ? `unclassified effect ${a.effect || "none"} — may be disruptive, read the text` : `${a.classification} ${a.effect}`}${appliesNote(a)}): ${collapse(a.text) || "(no text)"}${a.description ? ` — ${quoteDescription(a.description)}` : ""} [${a.matches.join(", ")}].`;
  const lines: string[] = [];
  const caveats = assessment.legs
    .filter((l) => !LIVE_STATUSES.has(l.status))
    .map((l) => `${legLabel(original, l.legIndex)}: ${l.status === "no-data" ? "no live data" : "scheduled only"} — ${l.reason ? `${l.reason}: ` : ""}${l.detail}`)
    .concat(assessment.legs.filter((l) => l.timetableFromPreviousFile).map((l) => `${legLabel(original, l.legIndex)}: ${OLDER_TIMETABLE_DETAIL}`));
  const alertCaveats = () =>
    [
      ...[...alertSnaps.entries()]
        .filter(([, s]) => s.coverage !== "live")
        .map(([k, s]) => {
          const [op, f] = k.split("|");
          return `Alerts could not be checked for ${op}${f ? ` (${f})` : ""}: ${s.note.reason ?? s.coverage} — ${s.note.detail}`;
        }),
      ...operators.filter((op) => snapsOf(original, op).length === 0).map((op) => `Alerts could not be checked for ${op}: none of its alert feeds covers this journey's legs.`),
      ...(alternative ? opsOf(alternative.itinerary).filter((op) => snapsOf(alternative!.itinerary, op).length === 0) : []).map(
        (op) => `Alerts could not be checked for ${op}: none of its alert feeds covers the alternative's legs.`,
      ),
    ];

  // --- re-plan when needed
  let replannedFrom: DisruptionReport["replannedFrom"] = null;
  let alternative: ComparedAlternative | null = null;
  let alternativeAlerts: RelevantAlert[] = [];
  let originalFare: DisruptionReport["originalFare"] = null;
  if (status === "disrupted" || status === "at-risk") {
    if (assessment.liveLegs === 0) {
      lines.push("No leg has live trip data, so no leg is verified; a live operator alert names this journey (below), so it is treated as at risk.");
    }
    for (const l of assessment.legs) {
      if (["canceled", "board-stop-skipped", "alight-stop-skipped", "delayed", "early"].includes(l.status)) {
        lines.push(`Affected: ${legLabel(original, l.legIndex)} — ${l.detail} (source: ${sourceOf(l.operatorId)}).`);
      }
    }
    for (const t of assessment.transfers.filter((x) => x.verdict === "connection-missed" || x.verdict === "connection-endangered")) {
      lines.push(`Connection from ${legLabel(original, t.fromLegIndex)} to ${legLabel(original, t.toLegIndex)}: ${t.verdict} — ${t.detail}`);
    }
    for (const a of alerts) lines.push(alertLine(a));

    const next = assessment.legs.find((l) => {
      const leg = original.legs[l.legIndex] as TransitLeg;
      const depEpoch = leg.departureEpoch - ((leg.realtimeDepartureSeconds ?? leg.scheduledDepartureSeconds) - leg.scheduledDepartureSeconds);
      return depEpoch + (l.departureDelaySeconds ?? 0) >= nowEpoch;
    });
    if (!next) {
      lines.push("Every leg has already departed: no re-plan was attempted.");
    } else {
      const firstRide = original.legs.findIndex((l) => l.mode === "transit");
      const atStart = next.legIndex === firstRide;
      const notes: string[] = [];
      const useEnd = (e: WalkEnd, fallbackStop: string, side: string): Place => {
        if (e.kind === "stop" || deps.locationConsent === true) return e;
        notes.push(`the ${side} coordinates in the supplied itinerary were not reused without location consent; used stop ${fallbackStop} instead`);
        return { kind: "stop", stopId: fallbackStop };
      };
      const first = original.legs[0]!;
      const last = original.legs[original.legs.length - 1]!;
      const nextLeg = original.legs[next.legIndex] as TransitLeg;
      const lastRide = rides(original).at(-1)!;
      const place: Place = !atStart
        ? { kind: "stop", stopId: nextLeg.fromStopId }
        : first.mode === "walk"
          ? useEnd(first.from, nextLeg.fromStopId, "origin")
          : { kind: "stop", stopId: first.fromStopId };
      const to: Place = last.mode === "walk" ? useEnd(last.to, lastRide.toStopId, "destination") : { kind: "stop", stopId: last.toStopId };
      replannedFrom = {
        place,
        date: local.date,
        departSeconds: local.seconds,
        reason:
          (atStart ? "The journey has not started: re-planned from the original origin." : `Re-planned from the boarding stop of the next leg that has not departed (leg ${next.legIndex}).`) +
          (notes.length ? ` Note: ${notes.join("; ")}.` : "") +
          ` ${REPLAN_IGNORES_ALERTS}`,
      };
      if (notes.length) lines.push(`Re-plan: ${notes.join("; ")}.`);
      // A from/to journey not yet started and planned for now (within a minute) was already planned live from its origin
      // with this overlay: the same request again would return the same plan, so it is reused.
      const samePlan = planned !== null && atStart && !("itinerary" in input) && input.date === local.date && Math.abs(input.departSeconds - local.seconds) <= 60;
      const res = samePlan ? planned! : await planAndCompare({ from: place, to, date: local.date, departSeconds: local.seconds, overlay, applyRealtime: true }, planDeps);
      alternative = res.recommended !== null ? res.alternatives[res.recommended]! : null;
      if (!alternative) {
        lines.push(`No alternative found with the live data available: ${res.notes.map((n) => n.message).join(" ")}`);
      } else {
        await alertsFor(alternative.itinerary);
        alternativeAlerts = matchAlerts(alternative.itinerary);
        const fares = compareItineraries([original, alternative.itinerary], deps.fareEngine, deps.riderCategoryIds, undefined, deps.region.fareUnavailableByOperator);
        originalFare = fares.alternatives.find((a) => a.itinerary === original)!.fare;
        const altFare = fares.alternatives.find((a) => a.itinerary === alternative!.itinerary)!.fare;
        alternative = { ...alternative, fare: altFare };
        const tripsOf = (x: Itinerary) => rides(x).map((l) => l.tripId).join(",");
        const dArr = alternative.itinerary.arrivalEpoch - original.arrivalEpoch;
        const altRides = rides(alternative.itinerary);
        const altLive = altRides.filter((l) => l.realtime.status !== "scheduled-only").length;
        const same = tripsOf(alternative.itinerary) === tripsOf(original);
        // Arrival if the rider keeps the original journey (only when it still works and the last leg has a live arrival).
        const lastAssessed = assessment.legs[assessment.legs.length - 1]!;
        const lastLeg = original.legs[lastAssessed.legIndex] as TransitLeg;
        const waitArr =
          status === "at-risk" && lastAssessed.arrivalDelaySeconds !== null
            ? original.arrivalEpoch - ((lastLeg.realtimeArrivalSeconds ?? lastLeg.scheduledArrivalSeconds) - lastLeg.scheduledArrivalSeconds) + lastAssessed.arrivalDelaySeconds
            : null;
        const estimated =
          lastAssessed.arrivalEstimate !== null || rides(alternative.itinerary).some((l) => l.realtime.departureEstimate || l.realtime.arrivalEstimate);
        const vsWait =
          waitArr === null
            ? ""
            : waitArr - alternative.itinerary.arrivalEpoch > 0
              ? `, ${min(waitArr - alternative.itinerary.arrivalEpoch)} earlier than staying on the delayed journey`
              : waitArr === alternative.itinerary.arrivalEpoch
                ? ", the same as staying on the delayed journey"
                : `, ${min(alternative.itinerary.arrivalEpoch - waitArr)} later than staying on the delayed journey`;
        // Only live legs are "current conditions"; with none, every time below is the timetable's.
        const timesAre =
          altLive === 0
            ? "no leg of it has live data, so its times are SCHEDULED (timetable), not current conditions"
            : altLive < altRides.length
              ? `${altLive}/${altRides.length} legs have live data; the other legs' times are scheduled`
              : "every leg has live data";
        lines.push(
          same
            ? altLive === 0
              ? `Re-planning found nothing better than the planned journey; ${timesAre}: scheduled arrival ${hhmm(alternative.itinerary.arrivalSeconds)}.`
              : `Best option with the live data available is still the planned journey, now arriving ${hhmm(alternative.itinerary.arrivalSeconds)} (${dArr >= 0 ? `${min(dArr)} later` : `${min(dArr)} earlier`} than planned; ${timesAre}).`
            : `Alternative: ${alternative.summary}. It arrives ${dArr === 0 ? "at the planned time" : `${min(dArr)} ${dArr > 0 ? "later" : "earlier"} than originally planned`}${vsWait} (${timesAre}).`,
        );
        // The re-plan applies live trip updates only: an alert on the original (or the same) journey still stands.
        if (alerts.some(worrying)) {
          lines.push(
            same
              ? `${REPLAN_IGNORES_ALERTS} The alert above still names this journey, so keeping it is NOT confirmed safe — read the alert and consider another route.`
              : `${REPLAN_IGNORES_ALERTS} The alternative was not chosen to avoid the alert above; check the alert text against it.`,
          );
        } else if (uncertain.length) {
          lines.push(
            same
              ? `${REPLAN_IGNORES_ALERTS} The notice above publishes no usable effect: whether it affects this journey is unknown — read it.`
              : `${REPLAN_IGNORES_ALERTS} The alternative was not chosen to avoid the alert above; check the alert text against it.`,
          );
        }
        if (estimated && (vsWait || dArr !== 0)) lines.push("These time differences rely on estimated live times (a delay reported at another stop or side is assumed), not exact predictions.");
        if (tripsOf(alternative.itinerary) !== tripsOf(original) && res.alternatives.length > 1 && res.recommendationReason) {
          lines.push(`Why this alternative: ${res.recommendationReason}`);
        }
        const o = originalFare.reference;
        const a = altFare.reference;
        if (o && a) {
          const d = a.cents - o.cents;
          const currency = altFare.titles.find((t) => t.cost)?.cost?.currency ?? originalFare.titles.find((t) => t.cost)?.cost?.currency ?? null;
          lines.push(
            d === 0
              ? `Fare: same as the original (${a.display} with ${a.title}), no extra cost.`
              : `Fare: ${a.display} instead of ${o.display} with ${a.title} (${d > 0 ? "+" : "−"}${currency ? formatCents(Math.abs(d), currency) : `${Math.abs(d)} cents`}).`,
          );
        } else {
          lines.push(`Fare comparison unavailable: ${altFare.reason ?? originalFare.reason ?? "no common priced title"}.`);
        }
        if (tripsOf(alternative.itinerary) !== tripsOf(original)) {
          for (const x of alternativeAlerts.filter((y) => y.classification !== "informational")) lines.push(`The alternative is also named in an alert: ${alertLine(x)}`);
        }
      }
    }
  } else if (status === "cannot-assess") {
    lines.push("Cannot assess this journey: no live data covers any of its legs, so no disruption can be ruled out.");
    for (const a of alerts) lines.push(alertLine(a));
  } else {
    const liveLegs = assessment.legs.filter((l) => LIVE_STATUSES.has(l.status));
    // An estimated time (delay carried forward / other side) is live data, but not a verification.
    const estimateOf = (l: (typeof liveLegs)[number]) =>
      [l.departureEstimate ? `departure ${l.departureEstimate}` : null, l.arrivalEstimate ? `arrival ${l.arrivalEstimate}` : null].filter(Boolean).join(", ");
    const anyEstimate = liveLegs.some((l) => estimateOf(l) !== "");
    const described = liveLegs
      .map((l) => `${legLabel(original, l.legIndex)} (${l.status}; ${sourceOf(l.operatorId)}${estimateOf(l) ? `; estimate: ${estimateOf(l)}` : ""})`)
      .join("; ");
    const unknown = assessment.legs.length - liveLegs.length;
    const lineOrStop = uncertain.filter((a) => a.appliesTo === "line-or-stop").length;
    const ownTrain = uncertain.filter((a) => a.appliesTo === "trip").length;
    const unknownTrain = uncertain.filter((a) => a.appliesTo === "unresolved-trip").length;
    const unnamed = uncertain.filter((a) => a.appliesTo === "undetermined" && a.matches.includes(NO_SELECTOR_MATCH)).length;
    const undetermined = uncertain.filter((a) => a.appliesTo === "undetermined").length - unnamed;
    const gaps = [
      ...(unknown > 0 ? [`${unknown} leg${unknown === 1 ? "" : "s"} could not be checked (no live data)`] : []),
      ...(alertsUnchecked.length > 0 ? [`alerts could not be checked for ${alertsUnchecked.join(", ")}`] : []),
      ...(lineOrStop > 0
        ? [`${lineOrStop} operator notice(s) on a line or stop of this journey publish no usable effect, so whether they affect your trip is unknown (read below)`]
        : []),
      ...(ownTrain > 0 ? [`${ownTrain} operator notice(s) for your specific train: no effect published, so the impact is unknown (read below)`] : []),
      ...(unknownTrain > 0 ? [`${unknownTrain} operator notice(s) naming a train that could not be identified (not in the timetable, or no service date to tell its run apart), at a stop or on a line of this journey (read below)`] : []),
      ...(undetermined > 0 ? [`${undetermined} operator notice(s) naming a train not found in the timetable and no stop or line, so whether they concern this journey cannot be determined (read below)`] : []),
      ...(unnamed > 0 ? [`${unnamed} operator notice(s) that name no line, stop or train and may concern the whole network, so whether they concern this journey cannot be determined (read below)`] : []),
    ];
    // An effect-less notice on a line, stop or train of this journey can describe a real interruption: while
    // one applies, say what the trip data shows, never "no disruption found". ("undetermined" notices are not
    // known to concern this journey; a notice naming nothing may concern the whole network, so it counts.)
    const onJourney = uncertain.some((a) => a.appliesTo !== "undetermined" || a.matches.includes(NO_SELECTOR_MATCH));
    const found = onJourney
      ? `The live trip data shows no cancellation, missed connection or delay of ${min(SIGNIFICANT_DELAY_SECONDS)} or more`
      : "No disruption found";
    const head =
      liveLegs.length === 0
        ? "No leg has live trip data, so no leg is verified"
        : anyEstimate
          ? `${found}${onJourney ? "" : " in the live data"} (some times are estimates, not exact predictions, so they are not verified)`
          : status === "partially-unknown"
            ? `${found} on the live-verified legs`
            : "No disruption found; every leg is live-verified";
    lines.push(
      status === "partially-unknown"
        ? `${head}${described ? `: ${described}` : ""}. ${gaps.join("; ").replace(/^./, (c) => c.toUpperCase())}, so the journey as a whole is NOT verified.`
        : `${head}: ${described}.`,
    );
    for (const a of alerts) lines.push(alertLine(a));
  }
  if (experimental) lines.push("This journey combines several operators: cross-operator stitching is experimental.");
  if (!("itinerary" in input)) {
    lines.push("Checked journey: the one plan_journey recommends for this origin, destination and time with the same live data. To check a journey already chosen, pass its itinerary.");
  }
  const journeyDate = "itinerary" in input ? (rides(original)[0]?.serviceDate ?? local.date) : input.date;
  for (const d of [...new Set([journeyDate, ...(replannedFrom ? [replannedFrom.date] : [])])]) {
    const expired = describeExpired(relevantExpired(deps.expiredTimetables?.(d) ?? [], rides(original)), d);
    if (expired) lines.push(expired);
  }
  const noFeedOps = operators.filter((op) => noTripFeedReason(deps.region, op) !== null);
  if (noFeedOps.length) lines.push(`No trip-level live feed exists for: ${noFeedOps.join(", ")} (scheduled only).`);
  const allCaveats = [...caveats, ...alertCaveats()];
  if (allCaveats.length) lines.push(`Coverage caveats: ${allCaveats.join(" | ")}`);

  return {
    status,
    checkedAt: new Date(nowMs).toISOString(),
    original,
    experimental,
    assessment,
    alerts,
    replannedFrom,
    alternative,
    alternativeAlerts,
    originalFare,
    explanation: lines.join("\n"),
    provenance,
    staticProvenance: deps.store.provenance(),
  };
}
