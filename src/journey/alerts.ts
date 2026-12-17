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
 * for every journey on that line until it ends: its text says when the disruption happens.
 */
import type { RtAlert, RtSnapshot } from "../realtime/types.js";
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
            }
          }
        }
        if (hit) alternatives.push(i + 1);
      });
      if (!alternatives.length) continue;
      const t = alertText(alert, languages);
      // Operators publish one notice under several entity ids: listed once.
      const dup = out.find((x) => x.operatorId === snap.operatorId && x.text === t.text && x.description === t.description && t.text !== "");
      if (dup) {
        dup.alternatives = [...new Set([...dup.alternatives, ...alternatives])].sort((a, b) => a - b);
        dup.matches = [...new Set([...dup.matches, ...matches])];
        continue;
      }
      out.push({ operatorId: snap.operatorId, feedId: snap.feedId, entityId: alert.entityId, effect: alert.effect, ...t, alternatives, matches: [...matches], activePeriods: alert.activePeriods });
    }
  }
  return out;
}

/** One line per alert for the plan's text summary. */
export function journeyAlertLines(alerts: JourneyAlert[], total: number): string[] {
  if (!alerts.length) return [];
  return [
    `Alerts published for these journeys (warnings: the plan is not changed by them; check before travelling): ${alerts
      .map((a) => `${total > 1 ? `alternative${a.alternatives.length > 1 ? "s" : ""} ${a.alternatives.join(", ")} — ` : ""}${a.matches.join("; ")}: ${quoteAlert(a.text, a.description)}`)
      .join(" | ")}.`,
  ];
}
