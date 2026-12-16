import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppContext } from "../context.js";
import { guarded, ok } from "../respond.js";

export function registerCoverageTools(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "coverage_report",
    {
      title: "What this server can and cannot tell you",
      annotations: { readOnlyHint: true, openWorldHint: false },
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
      // One line per operator (each headline starts with its name); the measurement detail stays in operators[].summary.
      // Setup guidance for server operators lives here, not in rider-facing answers.
      const lines = operators.map((o) => {
        // Only where a key is what stands between the server and live data (not an unverified source).
        const needsKey = "capabilities" in o && Object.values(o.capabilities).includes("requires-credentials");
        const missingFeeds = needsKey ? o.feeds.filter((f) => f.credentials === "missing") : [];
        // Alternative credential sets (auth "login") read "A and B (or C and D)"; other kinds need every variable.
        const sets = [...new Set(missingFeeds.flatMap((f) => (f.credentialSets ?? [f.credentialEnvVars]).map((s) => s.join(" and "))))];
        return `- ${"headline" in o ? o.headline : o.summary}${sets.length ? ` Server setup: set ${sets[0]}${sets.length > 1 ? ` (or ${sets.slice(1).join(", or ")})` : ""} in the server environment.` : ""}`;
      });
      lines.push("- Any other operator in the timetable (e.g. intercity buses): static timetables only, no live data source.");
      for (const f of staticProvenance?.skippedFeeds ?? []) {
        lines.push(`- Timetable '${f.feedId}' NOT loaded (${f.reason === "expired" ? `expired: calendar ends ${f.lastServiceDate}` : "no usable source, e.g. a missing credential"}): nothing from it is answered.`);
      }
      for (const n of region.coverageNotes ?? []) lines.push(`- ${n}`);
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
        "\nA trip or departure without a live update has no live information: it is not known to be on time. Measured rates and verification notes per operator: operators[].summary." +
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
