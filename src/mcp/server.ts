import { existsSync, readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { withAttribution } from "./attribution.js";
import type { AppContext } from "./context.js";
import { registerCoverageTools } from "./tools/coverage.js";
import { registerDisruptionTools } from "./tools/disruption.js";
import { registerFareTools } from "./tools/fares.js";
import { registerJourneyTools } from "./tools/journey.js";
import { registerStopTools } from "./tools/stops.js";

export const SERVER_INSTRUCTIONS = `Vialo answers questions about public transport in its configured region:
fares (GTFS-Fares v2), journeys, real-time disruptions and live stops.
Rules for agents using it:
- Relay coverage labels faithfully: 'live' values are predictions from an operator feed; 'scheduled-only' values are timetable times, NOT live; 'no-data' means nothing is known.
- Always mention the source and freshness of real-time data when relaying it.
- Each answer's 'attribution' lists the data publishers' credit lines; show them wherever the answer's data is shown.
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

export function createServer(ctx: AppContext): McpServer {
  const server = new McpServer({ name: "transit-mcp", version: PACKAGE_VERSION }, { instructions: SERVER_INSTRUCTIONS });
  leaseEveryTool(server, ctx);
  registerFareTools(server, ctx);
  registerStopTools(server, ctx);
  registerJourneyTools(server, ctx);
  registerDisruptionTools(server, ctx);
  registerCoverageTools(server, ctx);
  return server;
}

/**
 * Run every tool handler inside ctx.runLeased(), so a store refresh (daily re-ingest) can never
 * close the static store underneath an in-flight call, whatever the tool awaits. The request's
 * cancellation signal is passed along so a cancelled call releases its lease (see runLeased for the
 * lease cap). Each answer also gets its source credits (attribution.ts). Done once here instead of
 * in each tool file.
 */
/** Feeds of the store leased for this call; [] when none has been ingested. */
function storeFeedIds(ctx: AppContext): string[] {
  try {
    return ctx.get().store.provenance().feeds.map((f) => f.feedId);
  } catch {
    return [];
  }
}

function leaseEveryTool(server: McpServer, ctx: AppContext): void {
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (...a: unknown[]) => {
    const handler = a[a.length - 1];
    if (typeof handler === "function") {
      a[a.length - 1] = (...args: unknown[]) => {
        // The SDK passes RequestHandlerExtra (with the request's AbortSignal) as the last argument.
        const extra = args[args.length - 1] as { signal?: unknown } | undefined;
        const signal = extra && extra.signal instanceof AbortSignal ? extra.signal : undefined;
        return ctx.runLeased(async () => {
          const result = (await (handler as (...x: unknown[]) => unknown)(...args)) as CallToolResult;
          return withAttribution(ctx.region, result, storeFeedIds(ctx));
        }, { signal });
      };
    }
    return register(...a);
  };
}
