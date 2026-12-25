import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UserFacingError } from "../../core/types.js";
import { alertsForStop, alertsNear, linesAtStop, nearby, resolveStop, stopBoard } from "../../stops/index.js";
import type { StopsDeps } from "../../stops/types.js";
import type { ToolContext } from "../context.js";
import { guarded, ok } from "../respond.js";

export const consentParam = z
  .boolean()
  .describe(
    "true ONLY if the user explicitly shared this location for this request. The location is used once and never stored. " +
      "If the user has not shared it, do not guess one: ask for a place name or stop instead.",
  );

export function stopsDeps(ctx: ToolContext): StopsDeps {
  const s = ctx.get();
  return { store: s.store, realtime: s.realtime, region: s.region, coverageName: ctx.coverageName };
}

const nowSec = (ctx: ToolContext) => Math.floor(ctx.now() / 1000);
/** Stop results carry their own summary; return them as-is (they are plain JSON). */
const asResult = (r: { summary: string }) => ok(r.summary, r as unknown as Record<string, unknown>);

export function registerStopTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "resolve_stop",
    {
      title: "Find a stop by id, code or name",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Resolves a stop id (as returned by other tools, or an operator's own id such as 000276), a user-facing stop code or a name. " +
        "One physical stop served by several operators is one candidate listing each operator's stop id and lines. " +
        "Stop codes repeat across operators and towns: an ambiguous code returns candidates and never a silent guess, and a query that is not an id or code " +
        "(e.g. n000276) returns not-found with suggestions: ask the user which one; pass operator_id to disambiguate.",
      inputSchema: {
        query: z.string().min(1).max(120),
        operator_id: z.string().max(100).optional().describe(`Operator id, one of: ${ctx.region.operators.map((o) => `'${o.id}'`).join(", ")}`),
        detail: z
          .enum(["brief", "full"])
          .optional()
          .describe('brief (default): the summary, stop ids and credits as text. full: also every field as JSON (it is always in structuredContent)'),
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
        "Next departures at a stop from every operator serving it, in time order, as of this call: call it again when the rider asks again or wants updated arrivals (never reuse an earlier result). " +
        "The summary gives one line per departure (line → destination · minutes (clock time) · label): " +
        "EN TIEMPO REAL (operator's live prediction), ESTIMACIÓN EN VIVO (estimated from a live delay reported earlier on the route), " +
        "SEGÚN HORARIO (timetable; no live source here) or SIN DATOS EN TIEMPO REAL (live source in use, nothing reliable for this departure); " +
        "pass language to get the summary in English (LIVE, LIVE ESTIMATE, SCHEDULED, NO LIVE DATA), Spanish or Catalan (EN TEMPS REAL, ESTIMACIÓ EN DIRECTE, SEGONS HORARI, SENSE DADES EN TEMPS REAL). " +
        "Alerts are quoted briefly (long ones shortened, marked so); their full text is in structuredContent alerts. " +
        "When the rider asks for the next one in real time / live, pass prefer \"live\": the next live prediction leads and earlier timetable-only departures are named after it. " +
        "Every row's detail (status, reason, delay, feed age) is in structuredContent, or in the text with detail \"full\"; `line` filters one line (and its lettered variants), `towards` keeps trips that stop later at a place.",
      inputSchema: {
        stop_id: z.string().min(1).max(200),
        window_minutes: z.number().int().min(5).max(240).optional(),
        limit: z.number().int().min(1).max(50).optional().describe("Departures to return (each operator here keeps at least its next one); the summary shows 3 unless set"),
        line: z.string().min(1).max(20).optional().describe("Only this line and its lettered variants (C4 also matches C4a, C4b); never another number (24 is not N24 or 240)"),
        towards: z.string().min(1).max(120).optional().describe("Only trips that stop later at this place: a stop id, or part of a stop name (e.g. 'Cornellà')"),
        prefer: z
          .enum(["next", "live"])
          .optional()
          .describe('next (default): departures in time order. live: the rider asked for the next one "in real time": the summary leads with the next live prediction, or says first that there is none'),
        language: z
          .string()
          .min(2)
          .max(20)
          .optional()
          .describe("The rider's language code (e.g. en, es, ca): the summary's phrases and status labels in English, Spanish or Catalan; any other language, or none: English phrases with the Spanish labels. structuredContent keeps the default values"),
        detail: z
          .enum(["brief", "full"])
          .optional()
          .describe('brief (default): the summary, stop ids and credits as text. full: also every field as JSON (it is always in structuredContent)'),
      },
    },
    guarded(async (a: { stop_id: string; window_minutes?: number; limit?: number; line?: string; towards?: string; prefer?: "next" | "live"; language?: string }) =>
      asResult(
        await stopBoard(stopsDeps(ctx), {
          stopId: a.stop_id,
          now: nowSec(ctx),
          ...(a.window_minutes ? { windowMinutes: a.window_minutes } : {}),
          ...(a.limit ? { limit: a.limit } : {}),
          ...(a.line ? { line: a.line } : {}),
          ...(a.towards ? { towards: a.towards } : {}),
          ...(a.prefer ? { prefer: a.prefer } : {}),
          ...(a.language ? { language: a.language } : {}),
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
