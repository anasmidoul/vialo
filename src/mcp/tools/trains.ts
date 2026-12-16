import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TrainService } from "../../trains/service.js";
import type { AppContext } from "../context.js";
import { failure, guarded, ok } from "../respond.js";

/** train_status: registered only for regions with RegionConfig.trains (numbered trains). */
export function registerTrainTools(server: McpServer, ctx: AppContext): void {
  const trains = ctx.region.trains;
  if (!trains) return;
  const products = [...new Set(trains.operators.flatMap((o) => o.products.map((p) => p.product)))];
  server.registerTool(
    "train_status",
    {
      title: "Status of a numbered train, or the trains running now",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "With train_number: one train's day (stops, timetable, live delay, next station, position) as of this call. " +
        "Without it: trains running now that have live data, filterable by delay, product and nearness to a stop; or, with cancelled_only, the trains the live feeds report cancelled. " +
        "Labels: LIVE = published by the operator now (delay, reported position); LIVE ESTIMATE = timetable + live delay (station arrival estimates, " +
        "positions interpolated between stations); NO LIVE DATA = the feed has nothing for this train (timetable times, not known to be on time); " +
        "SCHEDULED = no live feed. A position is a 'Reported position' from the operator, never GPS. Timetable data only: no seats, prices or booking. " +
        "An ambiguous number returns candidates: ask the rider which one.",
      inputSchema: {
        train_number: z.string().min(1).max(12).regex(/^[A-Za-z0-9 ]+$/).optional().describe("Train number as printed on the ticket or board, e.g. 03063 or 3063"),
        date: z
          .string()
          .regex(/^\d{4}-?\d{2}-?\d{2}$/)
          .optional()
          .describe("Service day YYYY-MM-DD (default: today, or yesterday's run while it is still running)"),
        delayed_only: z.boolean().optional().describe("List mode: only trains at least 5 min late (or min_delay_minutes, if higher)"),
        min_delay_minutes: z.number().int().min(0).max(720).optional(),
        cancelled_only: z
          .boolean()
          .optional()
          .describe("List mode: the trains the live feeds report cancelled (whole train), instead of the running ones; combine with product, not with delay or near_stop_id filters"),
        product: z.string().min(1).max(40).optional().describe(`List mode: product, category (high-speed, long-distance, regional, commuter) or line; products: ${products.join(", ")}`),
        near_stop_id: z.string().min(1).max(200).optional().describe("List mode: only trains positioned within radius_km of this stop (stop id from resolve_stop)"),
        radius_km: z.number().min(1).max(200).optional().describe("With near_stop_id; default 25"),
        limit: z.number().int().min(1).max(100).optional().describe("List mode: trains to return (default 20)"),
        language: z.string().min(2).max(35).optional().describe("The rider's language code (en, es, ca): summary phrases and labels in that language"),
      },
    },
    guarded(
      async (a: {
        train_number?: string;
        date?: string;
        delayed_only?: boolean;
        min_delay_minutes?: number;
        cancelled_only?: boolean;
        product?: string;
        near_stop_id?: string;
        radius_km?: number;
        limit?: number;
        language?: string;
      }) => {
        const s = ctx.get();
        if (a.cancelled_only && (a.train_number || a.delayed_only || a.min_delay_minutes || a.near_stop_id)) {
          // A cancelled train has no delay and no position: those filters would silently return nothing.
          return failure("invalid-arguments", "cancelled_only lists cancelled trains: combine it only with product, limit and language (not train_number, delay or near_stop_id filters).");
        }
        let near;
        if (a.near_stop_id) {
          const stop = s.store.getStop(a.near_stop_id);
          if (!stop || !Number.isFinite(stop.lat)) return failure("unknown-stop", `Unknown stop id '${a.near_stop_id}'. Use resolve_stop first.`);
          near = { lat: stop.lat, lon: stop.lon, radiusKm: a.radius_km ?? 25, label: stop.name };
        }
        const svc = new TrainService(s.region, s.store, s.realtime, s.now);
        const r = await svc.status({
          ...(a.train_number ? { trainNumber: a.train_number } : {}),
          ...(a.date ? { date: a.date.replace(/-/g, "") } : {}),
          ...(a.delayed_only !== undefined ? { delayedOnly: a.delayed_only } : {}),
          ...(a.min_delay_minutes !== undefined ? { minDelayMinutes: a.min_delay_minutes } : {}),
          ...(a.cancelled_only ? { cancelledOnly: true } : {}),
          ...(a.product ? { product: a.product } : {}),
          ...(near ? { near } : {}),
          ...(a.limit ? { limit: a.limit } : {}),
          ...(a.language ? { language: a.language } : {}),
        });
        return ok(r.summary, { ...r, staticProvenance: s.store.provenance() });
      },
    ),
  );
}
