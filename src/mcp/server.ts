import { existsSync, readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { creditsShown, feedsShown, withAttribution } from "./attribution.js";
import { briefView } from "./brief.js";
import { z } from "zod";
import type { ToolContext } from "./context.js";
import { RegionRouter, withNote } from "./router.js";
import { registerCardTools } from "./tools/cards.js";
import { registerCoverageTools } from "./tools/coverage.js";
import { registerDisruptionTools } from "./tools/disruption.js";
import { registerFareTools } from "./tools/fares.js";
import { registerJourneyTools } from "./tools/journey.js";
import { registerStopTools } from "./tools/stops.js";

export const SERVER_INSTRUCTIONS = `Vialo answers questions about public transport in its configured region:
fares, journeys, real-time disruptions and stop departures; and about transport cards of all Spain (transport_card: where to see and top up a card). Each answer starts with a summary; the JSON after it has the detail (stop_board and resolve_stop: a closing credits line instead, unless detail "full"; transport_card: the summary alone, no credits).
How to answer:
- Be brief, in the user's language: the answer first, no general explanation of operators or sources, no ids, no JSON, no repeated metadata. Departures: one short opening line ("Next buses at Centre Miquel Martí i Pol:"), then one line per departure as the summary gives them, line → destination · minutes · label ("L77 → Gavà Mar · 11 min · EN TIEMPO REAL"; for "when does it pass…" the clock time in place of the minutes), then at most one short sentence, only when useful (a line without live data, a stale feed, an alert, a cancellation). Give more departures only when asked or useful.
- Departure times are as of the call (the summary's "as of HH:MM"). When the user asks again, asks for an update, or time has passed since the last answer, call stop_board again and answer from the new result; never reuse or recompute an earlier answer. An earlier answer does not update by itself.
- "Next bus/train": the first departure in time order, with its label. "Next one in real time / live": call stop_board with prefer "live" and answer with its "Next live" line; mention an earlier timetable-only departure in a few words, never as the live answer; if it says there is no live prediction, say so first, then give the next timetable time with its label.
- Keep each time's label next to it: EN TIEMPO REAL (live prediction; English LIVE), ESTIMACIÓN EN VIVO (estimate from a live delay earlier on the route; LIVE ESTIMATE), SEGÚN HORARIO (timetable only; SCHEDULED), SIN DATOS EN TIEMPO REAL (no reliable live data: timetable time, not known to be on time; NO LIVE DATA). Never call a SEGÚN HORARIO or SIN DATOS time live, on time or confirmed (nor SCHEDULED, NO LIVE DATA, SEGONS HORARI or SENSE DADES). Pass stop_board language as the user's language code: English, Spanish and Catalan get the whole summary in that language; translate it yourself for any other language.
- Stops: use the stop ids tools return, unchanged. If resolve_stop answers ambiguous or not-found, ask the user which stop (offer the candidates); never pick, guess or substitute one. Lines: use stop_board's line parameter, which never takes another number (24 is not N24); it adds a line's lettered variants (R2: R2N, R2S) and says so.
- Pass on the warnings the summary gives (delays, cancellations, missed or endangered connections, fare restrictions, stale or unavailable feeds, alerts) in a few words; give a feed's age only when it matters.
- Do not recite coverage metadata unless asked (coverage_report has it).
- Credits: the publishers' terms require their credit lines with their data; end your reply with one short 'Sources:' line naming them: the text's closing credits line where it has one ("Sources:", "Fuentes:" or "Fonts:": the publishers of the data that answer shows), else the answer's 'attribution'.
- A long alert is quoted shortened and marked so ("full text available"): give its full text from structuredContent alerts (or service_alerts) when the user asks.
- Never assume a rider category (age, family status): ask the user, then pass rider_categories.
- Location is used once per request and only when the user has shared it; never ask the server to track a user.
- The server does not sell tickets, does not monitor journeys and cannot send notifications.`;

/** package.json sits two levels up from src/mcp (tsx) and three from dist/src/mcp (built / packed). */
export const PACKAGE_VERSION: string = (() => {
  for (const rel of ["../../package.json", "../../../package.json"]) {
    const url = new URL(rel, import.meta.url);
    if (!existsSync(url)) continue;
    const pkg = JSON.parse(readFileSync(url, "utf8")) as { name?: string; version?: string };
    if (pkg.name === "transit-mcp" && pkg.version) return pkg.version;
  }
  return "0.0.0-unknown";
})();

/** "Region A and Region B": the served regions' names without what each includes. */
const servedNames = (ctx: ToolContext) => (ctx.coverageName ?? ctx.region.name).replace(/ \([^)]*\)/g, "");

/** First in the instructions when one server covers several regions: a client may cut long instructions. */
const coverageInstructions = (router: RegionRouter): string =>
  `Transport cards (transport_card) cover all of Spain; stops, departures, journeys and fares cover only ${servedNames(router)}. For those the rest of Spain is not covered yet: for a place elsewhere say so, and never answer with a stop or street here that only shares its name.`;

/** A place that is not resolved may be a city elsewhere whose name only streets here have: the answer says what is covered. */
function withCoverage(ctx: ToolContext, tool: string, r: CallToolResult): CallToolResult {
  const s = (r.structuredContent ?? {}) as { status?: string; error?: { code: string } };
  const open = tool === "resolve_stop" ? s.status === "ambiguous" || s.status === "not-found" : ["place-ambiguous", "region-ambiguous"].includes(s.error?.code ?? "");
  return open ? withNote(r, `Stops and timetables here cover only ${servedNames(ctx)}: if the rider means a city elsewhere, say it is not covered yet.`) : r;
}

/** Added to the instructions when one server covers several regions (RegionRouter). */
export function regionsInstructions(router: RegionRouter): string {
  const names = router.contexts.map((c) => `${c.region.name} (${c.region.id})`).join(", ");
  return (
    `- Regions: this server covers ${names}. Work out which one the rider means from what they say (a city, town, operator, line or fare title) or from earlier in the conversation, and pass region with a place name or a fare question; do not ask when that tells you. ` +
    "A stop id or a location selects its region by itself. Give a stop's own name in query, not the city (\"Sol\" with region, not \"Sol, Madrid\"). When nothing tells you, leave region out: resolve_stop searches every region, a journey goes where its place names are, and when several regions match the answer asks: ask the rider then. " +
    "Journeys between regions are not available yet: say so instead of combining answers."
  );
}

export function createServer(ctx: ToolContext): McpServer {
  const instructions = ctx instanceof RegionRouter ? `${coverageInstructions(ctx)}\n${SERVER_INSTRUCTIONS}\n${regionsInstructions(ctx)}` : SERVER_INSTRUCTIONS;
  const server = new McpServer({ name: "transit-mcp", version: PACKAGE_VERSION }, { instructions });
  registerCardTools(server); // before leaseEveryTool: it needs no store, region or timetable credits
  leaseEveryTool(server, ctx);
  registerFareTools(server, ctx);
  registerStopTools(server, ctx);
  registerJourneyTools(server, ctx);
  registerDisruptionTools(server, ctx);
  registerCoverageTools(server, ctx);
  return server;
}

/**
 * Run the handler of every tool registered after it inside ctx.runLeased(), so a store refresh
 * (daily re-ingest) can never close the static store underneath an in-flight call, whatever the
 * tool awaits. The request's cancellation signal is passed along so a cancelled call releases its
 * lease (see runLeased for the lease cap). Each answer also gets its source credits
 * (attribution.ts). Done once here instead of in each tool file.
 */
/** Feeds of the store leased for this call; [] when none has been ingested. */
function storeFeedIds(ctx: ToolContext): string[] {
  try {
    return ctx.get().store.provenance().feeds.map((f) => f.feedId);
  } catch {
    return [];
  }
}

/** Credits for a brief text: the datasets behind the stops and lines it shows; null when none is identified. */
function textCredits(ctx: ToolContext, structured: Record<string, unknown>) {
  try {
    const feeds = feedsShown(ctx.get().store, structured);
    return feeds.size ? creditsShown(ctx.region, structured, feeds) : null;
  } catch {
    return null;
  }
}

function leaseEveryTool(server: McpServer, ctx: ToolContext): void {
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (...a: unknown[]) => {
    const handler = a[a.length - 1];
    const router = ctx instanceof RegionRouter ? ctx : null;
    const config = a[1] as { inputSchema?: Record<string, unknown> } | undefined;
    // Several regions: every tool but transport_card takes an optional region (one-region servers keep their schemas unchanged).
    if (router && config?.inputSchema) {
      // operator_id (resolve_stop) was described from the default region alone: list every region's, refuse others.
      const opIds = [...new Set(router.contexts.flatMap((c) => c.region.operators.map((o) => o.id)))] as [string, ...string[]];
      const byRegion = router.contexts.map((c) => `${c.region.id}: ${c.region.operators.map((o) => `'${o.id}'`).join(", ")}`).join("; ");
      config.inputSchema = {
        ...config.inputSchema,
        ...("operator_id" in config.inputSchema
          ? { operator_id: z.enum(opIds).optional().describe(`Operator id, by region: ${byRegion}`) }
          : {}),
        region: z.enum(router.regionIds as [string, ...string[]]).optional().describe("Region the rider means, from the city, town, operator or line they name or earlier in the conversation; omit when a stop id or location is given (it selects the region)"),
      };
    }
    if (typeof handler === "function") {
      a[a.length - 1] = async (...args: unknown[]) => {
        // The SDK passes RequestHandlerExtra (with the request's AbortSignal) as the last argument.
        const extra = args[args.length - 1] as { signal?: unknown } | undefined;
        const signal = extra && extra.signal instanceof AbortSignal ? extra.signal : undefined;
        const call = () =>
          ctx.runLeased(async () => {
            const result = (await (handler as (...x: unknown[]) => unknown)(...args)) as CallToolResult;
            return withAttribution(ctx.region, result, storeFeedIds(ctx), briefView(String(a[0]), args[0], (s) => textCredits(ctx, s)));
          }, { signal });
        return withCoverage(ctx, String(a[0]), await (router ? router.dispatch(String(a[0]), args[0], call) : call()));
      };
    }
    return register(...a);
  };
}
