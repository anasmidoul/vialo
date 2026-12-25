/**
 * Alerts in planned journeys (audit T9), for regions that set `alertsInJourneys`.
 *
 * A published alert is listed with a planned alternative when one of its selectors names a leg of it (the trip on
 * that service date, the line, a boarding or alighting stop or its station, or the line at that stop) AND one of
 * its active periods overlaps that leg: the boarding time for the boarding stop, the arrival time for the
 * alighting stop, the whole ride for the line or the trip. An alert without active periods is always active.
 *
 * Warnings only: no leg is removed. The alerts seen so far (Renfe, EMT) carry no effect code precise enough to say
 * a leg cannot run. Notices that name no line, stop or train are left to check_journey_disruptions, which lists them.
 * A notice whose active period is open-ended (Renfe publishes from the day it is posted, naming whole lines) is listed
 * for every journey on that line until it ends: its text says when the disruption happens. When that text gives its
 * dates unambiguously (realtime/alert-dates.ts) and none is the date of a leg it names, the notice is still listed, on a
 * line of its own for notices dated for other days: it is never dropped, since the text may be wrong or out of date.
 * Station accessibility notices (a lift or escalator out of service: realtime/alert-kind.ts) get a line of their own too.
 */
import type { RtAlert, RtSnapshot } from "../realtime/types.js";
import { alertTextDates } from "../realtime/alert-dates.js";
import { alertKind, type AlertKind } from "../realtime/alert-kind.js";
import { addDays } from "../core/time.js";
import { alertText, quoteAlert } from "../realtime/alert-text.js";
import type { Itinerary, TransitLeg } from "./types.js";

export interface JourneyAlert {
  operatorId: string;
  feedId: string;
  entityId: string;
  effect: string;
  text: string;
  language: string | null;
  description: string | null;
  /** 1-based numbers of the alternatives it concerns. */
  alternatives: number[];
  /** Where it meets them, e.g. "C3 at Sol", "line 1". */
  matches: string[];
  /** As published (epoch seconds; empty = always). Renfe's are open-ended from publication: its text gives the dates. */
  activePeriods: RtAlert["activePeriods"];
  /** (additive) Dates (YYYY-MM-DD) the Spanish text of an open-ended notice gives for it; null when it gives none or is not read with certainty. */
  textDates: string[] | null;
  /** (additive) Whether a leg it names runs on one of textDates (null when textDates is null). False: listed apart, still listed. */
  onTravelDate: boolean | null;
  /** (additive) "accessibility": a lift, escalator or reduced-mobility notice (realtime/alert-kind.ts), listed on a line of its own. */
  kind: AlertKind;
}

/** The dates an open-ended notice's Spanish text gives for it (YYYYMMDD), or null. Notices with a published end keep it. */
function noticeDates(alert: RtAlert): string[] | null {
  const starts = alert.activePeriods.map((p) => p.start);
  if (!alert.activePeriods.length || alert.activePeriods.some((p) => p.end !== null) || starts.some((x) => x === null)) return null;
  const text = [alert.header.es, alert.description.es].filter((x) => x?.trim()).join(" ");
  if (!text) return null;
  const start = new Date(Math.min(...(starts as number[])) * 1000).toISOString().slice(0, 10).replaceAll("-", "");
  return alertTextDates(text, start);
}

export function journeyAlerts(
  itineraries: Itinerary[],
  snaps: Array<RtSnapshot<RtAlert>>,
  stops: { name(stopId: string): string | null; parent(stopId: string): string | null },
  languages?: string[],
): JourneyAlert[] {
  const out: JourneyAlert[] = [];
  for (const snap of snaps) {
    if (snap.coverage !== "live") continue;
    for (const alert of snap.items) {
      const during = (from: number, to: number) => alert.activePeriods.length === 0 || alert.activePeriods.some((p) => (p.start ?? -Infinity) <= to && from <= (p.end ?? Infinity));
      const alternatives: number[] = [];
      const matches = new Set<string>();
      // Dates of the legs it names: the service date and the next (a leg past midnight), so "another date" is never said of a night train.
      const legDates = new Set<string>();
      itineraries.forEach((it, i) => {
        let hit = false;
        for (const l of it.legs.filter((x): x is TransitLeg => x.mode === "transit")) {
          const line = l.routeShortName ?? l.routeId;
          const at = (stopId: string, end: "board" | "alight") => {
            const s = end === "board" ? l.fromStopId : l.toStopId;
            if (s !== stopId && stops.parent(s) !== stopId) return null;
            const t = end === "board" ? l.departureEpoch : l.arrivalEpoch;
            return during(t, t) ? (stops.name(s) ?? s) : null;
          };
          for (const e of alert.informedEntities) {
            let where: string | null = null;
            if (e.tripId) {
              if (e.tripId === l.tripId && (e.startDate === null || e.startDate === l.serviceDate) && during(l.departureEpoch, l.arrivalEpoch)) where = `${line} (this train)`;
            } else if (e.stopId) {
              if (e.routeId && e.routeId !== l.routeId) continue;
              const s = at(e.stopId, "board") ?? at(e.stopId, "alight");
              if (s) where = e.routeId ? `${line} at ${s}` : s;
            } else if ((e.routeId ?? e.unlocatedRouteId) === l.routeId && during(l.departureEpoch, l.arrivalEpoch)) {
              where = e.routeId ? `line ${line}` : `line ${line} (at a stop not in the timetable)`;
            }
            if (where) {
              hit = true;
              matches.add(where);
              legDates.add(l.serviceDate).add(addDays(l.serviceDate, 1));
            }
          }
        }
        if (hit) alternatives.push(i + 1);
      });
      if (!alternatives.length) continue;
      const dates = noticeDates(alert);
      const textDates = dates && dates.map((d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`);
      const onTravelDate = dates && dates.some((d) => legDates.has(d));
      const t = alertText(alert, languages);
      // Operators publish one notice under several entity ids: listed once.
      const dup = out.find((x) => x.operatorId === snap.operatorId && x.text === t.text && x.description === t.description && t.text !== "");
      if (dup) {
        dup.alternatives = [...new Set([...dup.alternatives, ...alternatives])].sort((a, b) => a - b);
        dup.matches = [...new Set([...dup.matches, ...matches])];
        // Listed apart only if every copy is dated for other days.
        if (dup.onTravelDate === false && onTravelDate !== false) [dup.textDates, dup.onTravelDate] = [textDates, onTravelDate];
        continue;
      }
      out.push({ operatorId: snap.operatorId, feedId: snap.feedId, entityId: alert.entityId, effect: alert.effect, ...t, alternatives, matches: [...matches], activePeriods: alert.activePeriods, textDates, onTravelDate, kind: alertKind(alert) });
    }
  }
  return out;
}

/** One line per alert for the plan's text summary. */
export function journeyAlertLines(alerts: JourneyAlert[], total: number): string[] {
  const item = (a: JourneyAlert) => `${total > 1 ? `alternative${a.alternatives.length > 1 ? "s" : ""} ${a.alternatives.join(", ")} — ` : ""}${a.matches.join("; ")}: ${quoteAlert(a.text, a.description)}`;
  const access = alerts.filter((a) => a.kind === "accessibility");
  const now = alerts.filter((a) => a.kind !== "accessibility" && a.onTravelDate !== false);
  const other = alerts.filter((a) => a.kind !== "accessibility" && a.onTravelDate === false);
  const dates = (d: string[]) => (d.length > 3 ? `${d[0]} to ${d.at(-1)}` : d.join(", "));
  return [
    ...(now.length ? [`Alerts published for these journeys (warnings: the plan is not changed by them; check before travelling): ${now.map(item).join(" | ")}.`] : []),
    ...(other.length
      ? [`Alerts on these lines whose text gives other dates than this journey's (still listed, as their dates are only in the text; check before travelling): ${other.map((a) => `${item(a)} [dates in its text: ${dates(a.textDates!)}]`).join(" | ")}.`]
      : []),
    ...(access.length
      ? [`Station accessibility notices on these journeys (lifts, escalators, step-free access; the plan is not changed by them): ${access.map((a) => `${item(a)}${a.onTravelDate === false ? ` [dates in its text: ${dates(a.textDates!)}]` : ""}`).join(" | ")}.`]
      : []),
  ];
}
