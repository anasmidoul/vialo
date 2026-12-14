/**
 * Source credits per answer. The publishers' terms (NOTICE, docs/data-licensing.md) ask that the
 * source be cited where their data is shown; an MCP server cannot see where that is, so every
 * answer lists credits:
 * - static: every feed of the timetable store the answer was computed with (store-wide: an answer
 *   may draw on stop names, lines or fares of any of them, with or without a provenance block);
 * - real-time: operators whose feed payload was fetched for the answer (fetchedAt set), even when
 *   the payload was then judged stale or unmatched.
 * Client-supplied input echoed back (check_journey_disruptions' report.original) is never read.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { RegionConfig, SourceAttribution } from "../config/types.js";

type Credit = Pick<SourceAttribution, "id" | "text" | "url">;

/** Keys whose value is the client's own input echoed back: not evidence of what the server used. */
const ECHOED_INPUT_KEYS = new Set(["original"]);

/** Static feed ids and real-time operator ids the structured answer draws on. */
export function sourcesUsed(data: unknown): { staticFeedIds: Set<string>; realtimeOperatorIds: Set<string> } {
  const staticFeedIds = new Set<string>();
  const realtimeOperatorIds = new Set<string>();
  const seen = new Set<object>();
  const walk = (v: unknown): void => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    const o = v as Record<string, unknown>;
    const sp = o.staticProvenance as { feeds?: Array<{ feedId?: unknown }> } | null | undefined;
    if (sp && Array.isArray(sp.feeds)) for (const f of sp.feeds) if (typeof f?.feedId === "string") staticFeedIds.add(f.feedId);
    if (typeof o.operatorId === "string" && typeof o.fetchedAt === "string") realtimeOperatorIds.add(o.operatorId);
    for (const [k, x] of Object.entries(o)) if (!ECHOED_INPUT_KEYS.has(k)) walk(x);
  };
  walk(data);
  return { staticFeedIds, realtimeOperatorIds };
}

/** Credits for an answer; `storeFeedIds` = feeds of the store the answer was computed with ([] if none). */
export function creditsFor(region: RegionConfig, data: unknown, storeFeedIds: readonly string[] = []): Credit[] {
  const used = sourcesUsed(data);
  for (const f of storeFeedIds) used.staticFeedIds.add(f);
  return (region.attribution ?? [])
    .filter((a) => a.staticFeedIds.some((f) => used.staticFeedIds.has(f)) || a.realtimeOperatorIds.some((o) => used.realtimeOperatorIds.has(o)))
    .map(({ id, text, url }) => ({ id, text, url }));
}

/** Adds `attribution` to the structured answer and keeps the text copy (summary + JSON) in step. */
export function withAttribution(region: RegionConfig, result: CallToolResult, storeFeedIds: readonly string[] = []): CallToolResult {
  const sc = result.structuredContent;
  if (!sc || typeof sc !== "object" || Array.isArray(sc)) return result;
  try {
    const structured: Record<string, unknown> = { ...sc, attribution: creditsFor(region, sc, storeFeedIds) };
    const summary = typeof structured.summary === "string" ? structured.summary : "";
    const content = result.content.map((c, i) => (i === 0 && c.type === "text" ? { ...c, text: `${summary}\n\n${JSON.stringify(structured, null, 2)}` } : c));
    return { ...result, structuredContent: structured, content };
  } catch (e) {
    // Crediting must never turn an answer into an error; the answer goes out without the field.
    console.error("[transit-mcp] attribution failed:", (e as Error)?.message ?? e);
    return result;
  }
}
