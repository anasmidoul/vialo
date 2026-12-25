/**
 * When a live update may be carried forward to later stops: one rule for stop_board and the journey
 * planner (plan_journey, check_journey_disruptions).
 */
import { serviceTimeToEpoch } from "../core/time.js";
import type { StaticStore } from "../store/types.js";
import type { RtStopTimeUpdate } from "./types.js";

/**
 * How long after its predicted time at the stop it names an update may still be carried forward to later stops.
 * Renfe names a train's next stop: in three snapshots (2026-12-11 and 12-16) 24 of 383 timed updates named a stop
 * up to 2 min past and none 2–5 min past, so a few minutes past is normal (dwell, 15–60 s refresh, feeds accepted
 * up to 3 min old). Past 5 min the update no longer says where the train is: Renfe kept "delay 0 at stop 2" for
 * Rodalies trains 6–21 min after that stop's time (5149X28514R2, 5149X78544R2), while no Madrid Cercanías update
 * (1,479 on 2026-12-16) named a stop more than 5 min past. Applied only to trip updates without a timestamp of
 * their own (Renfe and AMB send none): a timestamped one already passed the per-trip age check.
 */
export const CARRIED_UPDATE_MAX_AGE_SECONDS = 5 * 60;

/** Predicted time (epoch s) of an update at the stop it names: as published, else that stop's timetable time plus the delay. */
export function predictedAt(store: StaticStore, timezone: string, tripId: string, serviceDate: string, u: RtStopTimeUpdate): number | null {
  const t = u.departureTime ?? u.arrivalTime;
  if (t !== null) return t;
  const delay = u.departureDelay ?? u.arrivalDelay;
  if (delay === null) return null;
  const st = store.tripStopTimes(tripId).find((s) => s.stopSequence === u.stopSequence);
  const secs = u.departureDelay !== null ? st?.departureSeconds : st?.arrivalSeconds;
  return secs === undefined ? null : serviceTimeToEpoch(serviceDate, secs, timezone) + delay;
}

/**
 * Seconds since the predicted time of an update that is too old to carry forward, else 0. Unknown times
 * (null) never make an update outdated, and a trip update with its own timestamp is judged by that instead.
 */
export function outdatedFor(now: number, predicted: number | null, tripTimestamp: number | null): number {
  if (tripTimestamp !== null || predicted === null) return 0;
  return now - predicted > CARRIED_UPDATE_MAX_AGE_SECONDS ? now - predicted : 0;
}
