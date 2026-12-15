import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppContext } from "../context.js";
import { guarded, ok } from "../respond.js";

export function registerCoverageTools(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "coverage_report",
    {
      title: "What this server can and cannot tell you",
      description:
        "Per-operator real-time coverage (live / scheduled-only / no-data), measured entity-resolution rates, credentials status, " +
        "static feed versions and known gaps. Call this before making strong real-time claims.",
      inputSchema: {},
    },
    guarded(async () => {
      const region = ctx.region;
      const operators = region.operators.map((o) => {
        try {
          return ctx.get().realtime.operatorStatus(o.id);
        } catch {
          return { operatorId: o.id, name: o.name, summary: `${o.name}: ${o.noRealtimeReason ?? "real-time status unknown"}` };
        }
      });
      const hasStore = ctx.hasStore();
      const staticProvenance = hasStore ? ctx.get().store.provenance() : null;
      // Each summary already starts with the operator's name.
      const lines = operators.map((o) => `- ${o.summary}`);
      lines.push("- Any other operator in the timetable (e.g. intercity buses): static timetables only, no live data source.");
      const outOfScope = region.fares?.outOfScope ?? [];
      const modes = operators.map((o) => ("mode" in o ? o.mode : "online"));
      // OFFLINE only when nothing is fetched at all; operators switched off one by one say so in their own line.
      const modeLine = modes.every((m) => m === "offline")
        ? "Real-time mode: OFFLINE — nothing live is fetched; all answers are scheduled-only.\n"
        : modes.includes("replay")
          ? "Real-time mode: REPLAY — 'live' data comes from recorded snapshots, not current feeds.\n"
          : "";
      const baseline = region.realtimeCoverageBaseline;
      const baselineLine = baseline?.measuredAt
        ? `Measured coverage baseline: ${baseline.measuredAt.slice(0, 10)} (${Math.max(0, Math.floor((ctx.now() - Date.parse(baseline.measuredAt)) / 86_400_000))} day(s) ago), store ${baseline.storeVersion ?? "?"}.\n`
        : "Measured coverage baseline: none for this region.\n";
      const summary =
        `Coverage for ${region.name}.\n` +
        modeLine +
        baselineLine +
        (hasStore ? `Static data: store ${staticProvenance!.storeVersion}, ingested ${staticProvenance!.ingestedAt}.\n` : "Static data: NOT INGESTED — run `npm run ingest`.\n") +
        lines.join("\n") +
        (outOfScope.length > 0 ? `\nFares out of scope: ${outOfScope.join("; ")}` : "") +
        "\nThis server answers on demand only; it does not monitor journeys or send notifications.";
      return ok(summary, {
        region: { id: region.id, name: region.name, timezone: region.timezone },
        staticProvenance,
        operators,
        fareScope: region.fares ? { notes: region.fares.notes, outOfScope: region.fares.outOfScope } : null,
      });
    }),
  );
}
