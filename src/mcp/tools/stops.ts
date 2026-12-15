import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UserFacingError } from "../../core/types.js";
import { alertsForStop, alertsNear, linesAtStop, nearby, resolveStop, stopBoard } from "../../stops/index.js";
import type { StopsDeps } from "../../stops/types.js";
import type { AppContext } from "../context.js";
import { guarded, ok } from "../respond.js";

export const consentParam = z
  .boolean()
  .describe(
    "true ONLY if the user explicitly shared this location for this request. The location is used once and never stored. " +
      "If the user has not shared it, do not guess one: ask for a place name or stop instead.",
  );

export function stopsDeps(ctx: AppContext): StopsDeps {
  const s = ctx.get();
  return { store: s.store, realtime: s.realtime, region: s.region };
}

const nowSec = (ctx: AppContext) => Math.floor(ctx.now() / 1000);
/** Stop results carry their own summary; return them as-is (they are plain JSON). */
const asResult = (r: { summary: string }) => ok(r.summary, r as unknown as Record<string, unknown>);

export function registerStopTools(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "resolve_stop",
    {
      title: "Find a stop by id, code or name",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Resolves a stop id (as returned by other tools), a user-facing stop code or a name. " +
        "Stop codes repeat across operators: an ambiguous code returns candidates (with operator and lines) and never a silent guess; pass operator_id to disambiguate.",
      inputSchema: {
        query: z.string().min(1).max(120),
        operator_id: z.string().max(100).optional().describe(`Operator id, one of: ${ctx.region.operators.map((o) => `'${o.id}'`).join(", ")}`),
      },
    },
    guarded(async (a: { query: string; operator_id?: string }) =>
      asResult(resolveStop(stopsDeps(ctx), { query: a.query, ...(a.operator_id ? { operatorId: a.operator_id } : {}) })),
    ),
  );

  server.registerTool(
    "lines_at_stop",
    {
      title: "Lines serving a stop",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Lists the lines (routes) serving a stop or station, with mode, operator and destinations.",
      inputSchema: { stop_id: z.string().min(1).max(200) },
    },
    guarded(async (a: { stop_id: string }) => asResult(linesAtStop(stopsDeps(ctx), { stopId: a.stop_id, now: nowSec(ctx) }))),
  );

  server.registerTool(
    "stop_board",
    {
      title: "Next departures at a stop (live where available)",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Upcoming departures at a stop: each row is labelled live (operator prediction), live-propagated (estimate from a delay reported upstream), " +
        "canceled, or scheduled-only (timetable — NOT live) with the reason; plus destinations, delays, alerts, per-operator coverage and feed freshness.",
      inputSchema: {
        stop_id: z.string().min(1).max(200),
        window_minutes: z.number().int().min(5).max(240).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    guarded(async (a: { stop_id: string; window_minutes?: number; limit?: number }) =>
      asResult(
        await stopBoard(stopsDeps(ctx), {
          stopId: a.stop_id,
          now: nowSec(ctx),
          ...(a.window_minutes ? { windowMinutes: a.window_minutes } : {}),
          ...(a.limit ? { limit: a.limit } : {}),
        }),
      ),
    ),
  );

  server.registerTool(
    "nearby",
    {
      title: "Public transport near a location",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Stops and lines closest to a one-shot, user-shared location, with walking distance and the next departures (live/scheduled labelled). " +
        "Requires location_consent=true; the location is not stored.",
      inputSchema: {
        lat: z.number(),
        lon: z.number(),
        location_consent: consentParam,
        radius_m: z.number().int().min(50).max(2000).optional(),
        limit: z.number().int().min(1).max(20).optional().describe("Default 10"),
      },
    },
    guarded(async (a: { lat: number; lon: number; location_consent: boolean; radius_m?: number; limit?: number }) =>
      asResult(
        await nearby(stopsDeps(ctx), {
          lat: a.lat,
          lon: a.lon,
          consent: a.location_consent,
          now: nowSec(ctx),
          ...(a.radius_m ? { radiusM: a.radius_m } : {}),
          ...(a.limit ? { limit: a.limit } : {}),
        }),
      ),
    ),
  );

  server.registerTool(
    "service_alerts",
    {
      title: "Service alerts at a stop or near a location",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Active operator service alerts affecting a stop (stop_id) or the area around a user-shared location (lat/lon + location_consent). " +
        "Operators without an alert feed are listed as no-data with the reason.",
      inputSchema: {
        stop_id: z.string().max(200).optional(),
        lat: z.number().optional(),
        lon: z.number().optional(),
        location_consent: consentParam.optional(),
        radius_m: z.number().int().min(50).max(2000).optional().describe("Default 800"),
      },
    },
    guarded(async (a: { stop_id?: string; lat?: number; lon?: number; location_consent?: boolean; radius_m?: number }) => {
      if (a.stop_id && (a.lat !== undefined || a.lon !== undefined)) {
        throw new UserFacingError("bad-input", "Give either stop_id or lat/lon (with location_consent), not both.");
      }
      if (a.stop_id) return asResult(await alertsForStop(stopsDeps(ctx), { stopId: a.stop_id, now: nowSec(ctx) }));
      return asResult(
        await alertsNear(stopsDeps(ctx), {
          lat: a.lat ?? Number.NaN,
          lon: a.lon ?? Number.NaN,
          consent: a.location_consent ?? false,
          now: nowSec(ctx),
          ...(a.radius_m ? { radiusM: a.radius_m } : {}),
        }),
      );
    }),
  );
}
