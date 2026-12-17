import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolContext } from "../context.js";
import { guarded, ok } from "../respond.js";
import type { RegionConfig } from "../../config/types.js";
import { operatorOf } from "../../regions/operator-of.js";
import { toLocal } from "../../core/time.js";
import { lapsesStartingBy, reportsTimetableGaps } from "../../store/gaps.js";
import type { StaticStore } from "../../store/types.js";

export function registerCoverageTools(server: McpServer, ctx: ToolContext): void {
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
      for (const n of region.coverageNotes ?? []) lines.push(`- ${n}`);
      const gaps = hasStore ? timetableGapLines(ctx.get().store, region, toLocal(Math.floor(ctx.now() / 1000), region.timezone).date) : null;
      if (gaps) lines.push(...gaps.lines);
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
        ...(gaps ? { timetableGaps: gaps.data } : {}),
      });
    }),
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const iso = (ymd: number) => `${String(ymd).slice(0, 4)}-${String(ymd).slice(4, 6)}-${String(ymd).slice(6, 8)}`;
const MAX_LISTED = 25;
// Renfe pads its names with spaces and a trailing dash ("Cercedilla      - ").
const tidy = (s: string | null) => s?.replace(/\s+/g, " ").replace(/[\s-]+$/, "") || null;
const label = (x: { shortName: string | null; longName: string | null; routeId: string }) => {
  const [short, long] = [tidy(x.shortName), tidy(x.longName)];
  return short ? `${short}${long ? ` ${long}` : ""}` : (long ?? x.routeId);
};
const listed = (xs: string[]) => xs.slice(0, MAX_LISTED).join(", ") + (xs.length > MAX_LISTED ? ` and ${xs.length - MAX_LISTED} more` : "");

/**
 * Timetable gaps of the feeds with reportTimetableGaps (store/gaps.ts), one line per operator and kind; null when the
 * store records none (other regions, older stores). Gaps in the published data, never stated as "no service".
 */
function timetableGapLines(store: StaticStore, region: RegionConfig, today: string): { lines: string[]; data: Record<string, unknown> } | null {
  if (!reportsTimetableGaps(region)) return null;
  const without = store.linesWithoutTrips?.() ?? [];
  const lapses = lapsesStartingBy(store.weekdayLapses?.() ?? [], today);
  if (without.length === 0 && lapses.length === 0) return null;
  const opName = (routeId: string) => operatorOf(region, routeId, store)?.name ?? routeId;
  const byOp = <T extends { routeId: string }>(xs: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of xs) m.set(opName(x.routeId), [...(m.get(opName(x.routeId)) ?? []), x]);
    return m;
  };
  const lines: string[] = [];
  for (const [op, xs] of byOp(without)) {
    lines.push(`- ${op}: ${xs.length} line(s) are published without any trips (${listed(xs.map(label))}): no departure can be listed or planned on them. This is a gap in the published data, not evidence that they do not run.`);
  }
  for (const [op, xs] of byOp(lapses)) {
    const items = xs.map((x) => `${label(x)} (${x.weekdays.map((w, i) => `${WEEKDAYS[w]} after ${iso(x.lastDates[i]!)}`).join(", ")})`);
    lines.push(`- ${op}: ${xs.length} line(s) have no published service on some weekdays after a date while other days continue: ${listed(items)}. Answers on those days say so; this is a gap in the published data, not evidence that there is no service.`);
  }
  return {
    lines,
    data: {
      linesWithoutTrips: without.map((x) => ({ operator: opName(x.routeId), line: x.shortName ?? x.routeId, name: tidy(x.longName), routeId: x.routeId })),
      weekdayLapses: lapses.map((x) => ({
        operator: opName(x.routeId),
        line: x.shortName ?? x.routeId,
        name: tidy(x.longName),
        routeId: x.routeId,
        weekdays: x.weekdays,
        lastDates: x.lastDates.map(iso),
        lineLastDate: iso(x.lineLastDate),
      })),
    },
  };
}
