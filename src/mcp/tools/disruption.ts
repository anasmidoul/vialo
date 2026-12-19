import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { checkJourney, type CheckInput } from "../../disruption/check.js";
import { isCalendarDate, serviceDayStartEpoch } from "../../core/time.js";
import type { Itinerary, Place } from "../../journey/types.js";
import { expiredTimetables } from "../../store/index.js";
import type { StaticStore } from "../../store/types.js";
import type { AppContext } from "../context.js";
import { failure, guarded, ok } from "../respond.js";
import { consentParam } from "./stops.js";
import { candidateList, placeShape, resolvePlaces, riderCategoriesParam, whenOf } from "./journey.js";

// Untrusted input from the client: the fields the check reads are typed here (other fields pass through);
// itineraryProblem then checks dates and times; ids are validated against the store downstream.
const int = z.number().int();
const walkEnd = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("stop"), stopId: z.string().min(1).max(200) }).passthrough(),
  z.object({ kind: z.literal("coord"), lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).passthrough(),
]);
const transitLeg = z
  .object({
    mode: z.literal("transit"),
    tripId: z.string().min(1).max(200),
    routeId: z.string().min(1).max(200),
    operatorId: z.string().max(200).nullable(),
    fromStopId: z.string().min(1).max(200),
    toStopId: z.string().min(1).max(200),
    fromStopSequence: int,
    toStopSequence: int,
    serviceDate: z.string().max(20),
    scheduledDepartureSeconds: int,
    scheduledArrivalSeconds: int,
    realtimeDepartureSeconds: int.nullable(),
    realtimeArrivalSeconds: int.nullable(),
    departureEpoch: int,
    arrivalEpoch: int,
  })
  .passthrough();
const walkLeg = z
  .object({ mode: z.literal("walk"), from: walkEnd, to: walkEnd, durationSeconds: int.min(0), departureSeconds: int, arrivalSeconds: int, departureEpoch: int, arrivalEpoch: int })
  .passthrough();
const itinerarySchema = z
  .object({ legs: z.array(z.discriminatedUnion("mode", [transitLeg, walkLeg])).min(1).max(20), departureEpoch: int, arrivalEpoch: int })
  .passthrough();

// shortcut: a sanity cap on GTFS service seconds (the real store's latest stop time is ~93.5 h); raise it if a feed exceeds 7 days.
const MAX_SERVICE_SECONDS = 7 * 86400;

/**
 * Why a client-supplied itinerary's dates and times cannot be trusted, or null. Each transit leg's
 * serviceDate must be a real calendar date, its scheduled times must be the timetable's for that trip
 * and stops, and its epochs must follow from that date and its service seconds, as plan_journey builds
 * them, so an impossible or edited date or time cannot slip in through the itinerary. A departure
 * moves only with a live prediction (exact); an arrival without one may be held back by a delay at
 * the previous stop, so it is bounded, not exact.
 */
export function itineraryProblem(it: z.infer<typeof itinerarySchema>, tz: string, store: StaticStore): string | null {
  for (const [i, l] of it.legs.entries()) {
    if (l.mode === "walk") {
      if (l.arrivalEpoch - l.departureEpoch !== l.durationSeconds || l.arrivalSeconds - l.departureSeconds !== l.durationSeconds) {
        return `leg ${i} (walk): its departure and arrival times do not match its duration`;
      }
      continue;
    }
    if (!isCalendarDate(l.serviceDate)) return `leg ${i}: serviceDate '${l.serviceDate}' is not a real calendar date (YYYYMMDD)`;
    const secs = [l.scheduledDepartureSeconds, l.scheduledArrivalSeconds, l.realtimeDepartureSeconds, l.realtimeArrivalSeconds];
    if (secs.some((x) => x !== null && (x < 0 || x > MAX_SERVICE_SECONDS))) return `leg ${i}: a service time is outside 0–${MAX_SERVICE_SECONDS} s`;
    if (l.scheduledArrivalSeconds < l.scheduledDepartureSeconds) return `leg ${i}: scheduled arrival is before scheduled departure`;
    const rows = store.tripStopTimes(l.tripId);
    if (rows.length === 0) return `leg ${i}: trip '${l.tripId}' is not in the timetable`;
    const board = rows.find((r) => r.stopSequence === l.fromStopSequence);
    const alight = rows.find((r) => r.stopSequence === l.toStopSequence);
    if (board?.stopId !== l.fromStopId || alight?.stopId !== l.toStopId) return `leg ${i}: trip '${l.tripId}' does not call at ${l.fromStopId} and ${l.toStopId} at those stop sequences`;
    if (board.departureSeconds !== l.scheduledDepartureSeconds || alight.arrivalSeconds !== l.scheduledArrivalSeconds) {
      return `leg ${i}: its scheduled times are not the timetable's for trip '${l.tripId}'`;
    }
    const start = serviceDayStartEpoch(l.serviceDate, tz);
    const dep = start + (l.realtimeDepartureSeconds ?? l.scheduledDepartureSeconds);
    const arrOk =
      l.realtimeArrivalSeconds !== null
        ? l.arrivalEpoch === start + l.realtimeArrivalSeconds
        : l.arrivalEpoch >= Math.max(dep, start + l.scheduledArrivalSeconds) && l.arrivalEpoch < start + l.scheduledArrivalSeconds + 86400;
    if (l.departureEpoch !== dep || !arrOk) return `leg ${i}: its departure/arrival times do not match its serviceDate ${l.serviceDate} and service times`;
  }
  if (it.departureEpoch !== it.legs[0]!.departureEpoch || it.arrivalEpoch !== it.legs[it.legs.length - 1]!.arrivalEpoch) {
    return "the itinerary's departure/arrival times do not match its first and last legs";
  }
  return null;
}

export function registerDisruptionTools(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "check_journey_disruptions",
    {
      title: "Check a journey for disruptions now and suggest a fare-aware alternative",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "On-demand check (no monitoring): applies current operator real-time data and alerts to a journey — either an itinerary previously returned by plan_journey " +
        "(pass plan.alternatives[i].itinerary unchanged) or origin/destination/time, planned exactly as plan_journey plans it with live data — reports per-leg live status, endangered or missed connections, relevant alerts, " +
        "and when affected recomputes the journey and compares the best alternative on time AND fare. Legs without live data are reported as unverified, never as fine. " +
        "Coordinates inside a supplied itinerary are only reused with location_consent=true; otherwise the journey's first/last stops are used.",
      inputSchema: {
        itinerary: itinerarySchema.optional(),
        ...placeShape("from"),
        ...placeShape("to"),
        location_consent: consentParam.optional(),
        date: z.string().max(20).optional().describe("YYYY-MM-DD, a real calendar date (default today); only with from/to, not with an itinerary"),
        time: z.string().max(20).optional().describe("Departure time HH:MM, minutes 00–59 (default now); only with from/to, not with an itinerary"),
        rider_categories: riderCategoriesParam,
      },
    },
    guarded(async (a: Record<string, unknown>) => {
      const s = ctx.get();
      let input: CheckInput;
      if (a.itinerary) {
        // An itinerary carries its own dates and times; date/time beside it would otherwise be silently ignored.
        if (a.date !== undefined || a.time !== undefined) {
          return failure("bad-input", "date and time apply only to from/to; an itinerary carries its own dates and times. Send one or the other.");
        }
        const problem = itineraryProblem(a.itinerary as z.infer<typeof itinerarySchema>, ctx.region.timezone, s.store);
        if (problem) return failure("bad-itinerary", `The itinerary is not valid: ${problem}. Pass plan_journey's plan.alternatives[i].itinerary unchanged.`);
        input = { itinerary: a.itinerary as unknown as Itinerary };
      } else {
        // Validate date/time before anything else: invalid input is rejected, never normalized.
        const when = whenOf(ctx, a.date as string | undefined, a.time as string | undefined);
        const consent = a.location_consent as boolean | undefined;
        const { from, to } = resolvePlaces(ctx, a, consent);
        if ("candidates" in from || "candidates" in to) {
          const listed = (side: string, r: typeof from) => ("candidates" in r && r.candidates ? ` The ${side}: ${r.candidates.message}${candidateList(r.candidates)}` : "");
          return failure("place-ambiguous", `Origin or destination is ambiguous; resolve it with resolve_stop or plan_journey first.${listed("origin", from)}${listed("destination", to)} Ask the user which one they mean.`, {
            from: "candidates" in from ? from.candidates : null,
            to: "candidates" in to ? to.candidates : null,
          });
        }
        input = { from: (from as { place: Place }).place, to: (to as { place: Place }).place, date: when.date, departSeconds: when.seconds };
      }
      const report = await checkJourney(input, {
        store: s.store,
        region: s.region,
        fareEngine: s.fares,
        realtime: s.realtime,
        riderCategoryIds: (a.rider_categories as string[] | undefined) ?? null,
        now: ctx.now,
        expiredTimetables: (d) => expiredTimetables(s.store, s.region, d),
        locationConsent: a.location_consent === true,
      });
      return ok(`Status: ${report.status}${report.experimental ? " (experimental: cross-operator journey)" : ""}.\n${report.explanation}`, {
        report,
        experimental: report.experimental,
      });
    }),
  );
}
