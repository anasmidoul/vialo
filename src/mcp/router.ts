/**
 * Several regions in one process (TRANSIT_MCP_REGIONS, docs/multi-region.md). Each region keeps its own
 * AppContext: its own store, real-time service and fare engine. The router picks, per tool call, the region
 * the call is about and runs the unchanged tool handler with that region's context:
 *
 *   1. an explicit `region` argument (a stop id or point of another served region contradicts it: error);
 *   2. the stop ids it names (the region whose store has the stop; ids are disjoint across regions, checked
 *      at build by src/store/region-ids.ts);
 *   3. the points it names (the region whose bbox contains the point);
 *   4. an operator id that only one region has;
 *   5. a journey's place names (from_query/to_query): the region where every name is found, exact names first.
 *
 * A call naming two regions gets an honest error (no cross-region answers yet). A call naming none goes to
 * the default region (the first one listed), except resolve_stop, which asks every region: one region with
 * matches, or with the only exact match, answers exactly as on its own; otherwise one answer lists each
 * region's candidates (or, when nothing matches, their suggestions).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { RegionConfig } from "../config/types.js";
import type { AppContext, LeaseOptions, Services, ToolContext } from "./context.js";
import { UserFacingError } from "../core/types.js";
import { resolveStop } from "../stops/index.js";
import { boardPhrases } from "../stops/phrases.js";
import { listCandidates } from "../stops/resolve.js";
import type { StopCandidate } from "../stops/types.js";
import { compileVocabulary, normalizeName } from "../store/text.js";
import { failure, textOf } from "./respond.js";
import { stopsDeps } from "./tools/stops.js";

/** Tools that ask every region when the call names none: a place name can exist in several regions. */
const FAN_OUT_TOOLS = new Set(["resolve_stop"]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;

/** Stop ids anywhere in the arguments (stop_id, from_stop_id, itinerary legs' fromStopId…). */
export function stopIdsIn(args: unknown, out: string[] = []): string[] {
  if (Array.isArray(args)) for (const v of args) stopIdsIn(v, out);
  else if (isObj(args)) {
    for (const [k, v] of Object.entries(args)) {
      if (typeof v === "string" && /stop_?id$/i.test(k)) out.push(v);
      else if (isObj(v)) stopIdsIn(v, out);
    }
  }
  return out;
}

/** Points anywhere in the arguments: {lat, lon} objects and <side>_lat/<side>_lon pairs. */
export function pointsIn(args: unknown, out: Array<{ lat: number; lon: number }> = []): Array<{ lat: number; lon: number }> {
  if (Array.isArray(args)) for (const v of args) pointsIn(v, out);
  else if (isObj(args)) {
    if (typeof args.lat === "number" && typeof args.lon === "number") out.push({ lat: args.lat, lon: args.lon });
    for (const [k, v] of Object.entries(args)) {
      const side = /^(.+)_lat$/.exec(k)?.[1];
      const lon = side ? args[`${side}_lon`] : undefined;
      if (typeof v === "number" && typeof lon === "number") out.push({ lat: v, lon });
      else if (isObj(v)) pointsIn(v, out);
    }
  }
  return out;
}

const inBbox = ([minLon, minLat, maxLon, maxLat]: RegionConfig["bbox"], p: { lat: number; lon: number }) =>
  p.lon >= minLon && p.lon <= maxLon && p.lat >= minLat && p.lat <= maxLat;

export class RegionRouter implements ToolContext {
  private readonly scope = new AsyncLocalStorage<AppContext>();
  readonly now = (): number => this.current().now();
  /** Every served region, for "outside the area this server covers" messages. */
  readonly coverageName: string;

  /** contexts[0] is the default region: it answers calls that name no region, as a one-region server would. */
  constructor(readonly contexts: readonly AppContext[]) {
    const ids = contexts.map((c) => c.region.id);
    if (ids.length < 2) throw new Error("RegionRouter needs at least two regions");
    if (new Set(ids).size !== ids.length) throw new Error(`Region listed twice: ${ids.join(", ")}`);
    this.coverageName = contexts.map((c) => c.region.name).join(" and ");
  }

  get regionIds(): string[] {
    return this.contexts.map((c) => c.region.id);
  }

  /** The region of the call running in this async scope; the default region outside a call. */
  private current(): AppContext {
    return this.scope.getStore() ?? this.contexts[0]!;
  }

  get region(): RegionConfig {
    return this.current().region;
  }
  hasStore(): boolean {
    return this.current().hasStore();
  }
  get(): Services {
    return this.current().get();
  }
  runLeased<T>(fn: () => Promise<T> | T, opts?: LeaseOptions): Promise<T> {
    return this.current().runLeased(fn, opts);
  }
  use<T>(fn: (s: Services) => Promise<T> | T): Promise<T> {
    return this.current().use(fn);
  }

  /** Run fn with `ctx` as the current region (every get()/region inside it, after awaits too). */
  within<T>(ctx: AppContext, fn: () => T): T {
    return this.scope.run(ctx, fn);
  }

  /** Whether region `c` has the stop; false when it has no store (no-static-data). Other store errors surface. */
  private hasStop(c: AppContext, stopId: string): boolean {
    try {
      return !!c.get().store.getStop(stopId);
    } catch (e) {
      if (e instanceof UserFacingError) return false;
      throw e;
    }
  }

  private ownerOfStop(stopId: string): AppContext | null {
    // Default region first: a store is opened only when the regions before it do not have the stop.
    return this.contexts.find((c) => this.hasStop(c, stopId)) ?? null;
  }

  /** The region a call names, an error answer when it names several (or contradicts its region), or null when it names none. */
  select(args: unknown): { ctx: AppContext } | { error: CallToolResult } | null {
    const a = isObj(args) ? args : {};
    // `region` is an enum of the served regions (server.ts): an unknown id is refused before this runs.
    const explicit = typeof a.region === "string" ? this.contexts.find((c) => c.region.id === a.region) : undefined;
    if (explicit) {
      const mismatch = (what: string, by: string, owner: AppContext) =>
        failure(
          "region-mismatch",
          `${what} is in ${owner.region.name} (region '${owner.region.id}'), not in ${explicit.region.name}. Omit region (the ${by} selects its region) or pass region '${owner.region.id}'.`,
        );
      for (const id of stopIdsIn(a)) {
        if (this.hasStop(explicit, id)) continue;
        const owner = this.ownerOfStop(id);
        if (owner) return { error: mismatch(`Stop ${id}`, "stop id", owner) };
      }
      for (const p of pointsIn(a)) {
        const owner = inBbox(explicit.region.bbox, p) ? undefined : this.contexts.find((c) => inBbox(c.region.bbox, p));
        if (owner) return { error: mismatch("The location", "location", owner) };
      }
      return { ctx: explicit };
    }
    const owners = new Set<AppContext>();
    for (const id of stopIdsIn(a)) {
      const o = this.ownerOfStop(id);
      if (o) owners.add(o);
    }
    for (const p of pointsIn(a)) {
      const o = this.contexts.find((c) => inBbox(c.region.bbox, p));
      if (o) owners.add(o);
    }
    if (typeof a.operator_id === "string") {
      const os = this.contexts.filter((c) => c.region.operators.some((o) => o.id === a.operator_id));
      if (os.length === 1) owners.add(os[0]!);
    }
    if (owners.size === 0) return null;
    if (owners.size === 1) return { ctx: [...owners][0]! };
    return { error: severalRegions([...owners]) };
  }

  /**
   * A journey given by place names only (from_query/to_query): the region where the names are, by the lookup the
   * journey resolver itself does (resolveStop; never a planner run). Exact matches are preferred, as in resolve_stop.
   * Null when no name is found anywhere (the default region answers, as on its own).
   */
  selectByNames(args: unknown): { ctx: AppContext } | { error: CallToolResult } | null {
    const a = isObj(args) ? args : {};
    const queries = Object.entries(a).flatMap(([k, v]) => (/_query$/.test(k) && typeof v === "string" && v.trim() ? [v] : []));
    const found = new Map<string, AppContext[]>();
    let best: AppContext[] | null = null;
    let any: AppContext[] | null = null;
    for (const q of queries) {
      const hits = this.contexts.flatMap((ctx) => {
        const r = this.lookup(ctx, q);
        return r && r.status !== "not-found" ? [{ ctx, exact: hasExactMatch(ctx.region, q, r.candidates) }] : [];
      });
      if (hits.length === 0) continue; // found nowhere: no evidence for any region
      const all = hits.map((h) => h.ctx);
      const exact = hits.filter((h) => h.exact).map((h) => h.ctx);
      found.set(q, all);
      best = (best ?? all).filter((c) => (exact.length ? exact : all).includes(c));
      any = (any ?? all).filter((c) => all.includes(c));
    }
    if (!best || !any) return null;
    // Exact names pick the region unless that splits the journey; then any region where every name matches.
    const pick = best.length ? best : any;
    if (pick.length === 1) return { ctx: pick[0]! };
    if (pick.length === 0) return { error: severalRegions(this.contexts.filter((c) => [...found.values()].some((rs) => rs.includes(c)))) };
    const names = pick.map((c) => c.region.name).join(" and ");
    return {
      error: failure(
        "region-ambiguous",
        `Stops named ${queries.map((q) => `'${q}'`).join(" and ")} exist in ${names}; not picking a region. Ask the rider which region they mean, then call again with region (${pick.map((c) => `'${c.region.id}'`).join(" or ")}).`,
      ),
    };
  }

  /** resolve_stop's own lookup in one region; null when that region has no store. */
  private lookup(ctx: AppContext, query: string): ReturnType<typeof resolveStop> | null {
    try {
      return resolveStop(stopsDeps(ctx), { query });
    } catch (e) {
      if (e instanceof UserFacingError) return null;
      throw e;
    }
  }

  /** Answer one tool call: `call` runs the (wrapped) tool handler against the current region. */
  async dispatch(tool: string, args: unknown, call: () => Promise<CallToolResult>): Promise<CallToolResult> {
    const sel = this.select(args);
    if (sel && "error" in sel) return sel.error;
    if (sel) return this.within(sel.ctx, call);
    if (FAN_OUT_TOOLS.has(tool)) return this.fanOut(args, call);
    const byName = this.selectByNames(args);
    if (byName && "error" in byName) return byName.error;
    const ctx = byName?.ctx ?? this.contexts[0]!;
    const r = await this.within(ctx, call);
    if (tool !== "coverage_report") return r;
    const others = this.contexts.filter((c) => c !== ctx);
    return withNote(r, `This server also covers ${others.map((c) => `${c.region.name} (region '${c.region.id}')`).join(" and ")}: call coverage_report with region for ${others.length > 1 ? "their coverage" : "its coverage"}.`);
  }

  /** resolve_stop with only a name: ask every region (see the file header). */
  private async fanOut(args: unknown, call: () => Promise<CallToolResult>): Promise<CallToolResult> {
    const results: Answer[] = [];
    for (const ctx of this.contexts) results.push({ ctx, r: await this.within(ctx, call) });
    const ok = results.filter(({ r }) => !r.isError);
    const found = ok.filter(({ r }) => sc(r).status !== "not-found");
    const full = isObj(args) && args.detail === "full";
    let answer: CallToolResult;
    if (found.length > 0) {
      const query = isObj(args) && typeof args.query === "string" ? args.query : "";
      const exact = found.filter(({ ctx, r }) => hasExactMatch(ctx.region, query, sc(r).candidates));
      // An exact match in one region beats partial matches elsewhere ("Sagrada Família"); exact in several stays ambiguous.
      const best = exact.length > 0 ? exact : found;
      answer = best.length === 1 ? best[0]!.r : mergeRegions(best, "ambiguous", full);
    } else {
      // Nothing found: one region's suggestions as on its own, several regions' merged, else the default region's answer.
      const suggesting = ok.filter(({ r }) => Array.isArray(sc(r).suggestions) && (sc(r).suggestions as unknown[]).length > 0);
      answer = suggesting.length > 1 ? mergeRegions(suggesting, "not-found", full) : (suggesting[0] ?? ok[0] ?? results[0]!).r;
    }
    const notes = results.filter(({ r }) => r.isError && r !== answer).map(({ ctx, r }) => `${ctx.region.name} could not be searched: ${String(sc(r).summary ?? "error")}`);
    return notes.length ? withNote(answer, notes.join("\n")) : answer;
  }
}

type Answer = { ctx: AppContext; r: CallToolResult };
const sc = (r: CallToolResult) => (r.structuredContent ?? {}) as Obj;

function severalRegions(regions: AppContext[]): CallToolResult {
  const names = regions.map((c) => c.region.name).join(" and ");
  return failure(
    "several-regions",
    `This request names places in ${names}. Vialo does not combine regions in one answer yet: journeys between regions need national rail, which is not available yet. Ask about one region at a time.`,
  );
}

/**
 * Whether a region's resolve_stop candidates include one that IS the query: matched by stop id or code (the query
 * equals it), or named exactly the query after the region's own stop-name normalization (accents, case,
 * punctuation, spacing and the region's vocabulary folds, as its name search uses).
 */
function hasExactMatch(region: RegionConfig, query: string, candidates: unknown): boolean {
  const vocab = compileVocabulary(region.stopNameVocabulary);
  const q = normalizeName(query, vocab);
  return Array.isArray(candidates) && candidates.some((c: Obj) => c.matchedBy !== "name" || (q !== "" && normalizeName(String(c.name), vocab) === q));
}

/** The answer with a line added to its summary (and to the text, right after the summary). */
function withNote(r: CallToolResult, note: string): CallToolResult {
  const old = typeof sc(r).summary === "string" ? (sc(r).summary as string) : "";
  const summary = old ? `${old}\n${note}` : note;
  const content = r.content.map((c, i) => (i === 0 && c.type === "text" ? { ...c, text: c.text.startsWith(old) ? summary + c.text.slice(old.length) : `${note}\n${c.text}` } : c));
  return { ...r, structuredContent: { ...sc(r), summary }, content };
}

/**
 * One answer listing each region's candidates (status "ambiguous") or suggestions ("not-found"), never a pick: each
 * region's part is a candidate list, even when that region alone would have resolved. One attribution (the union)
 * and one Sources line (the credits the regions' own texts showed).
 */
function mergeRegions(found: Answer[], status: "ambiguous" | "not-found", full: boolean): CallToolResult {
  const names = found.map(({ ctx }) => ctx.region.name).join(" and ");
  const summary =
    status === "ambiguous"
      ? `Matches in ${names}; not picking one: ask the rider which place they mean.`
      : `No stop matches in any region; suggestions from ${names}, not assumed: confirm with the rider before using one.`;
  const key = status === "ambiguous" ? "candidates" : "suggestions";
  const listOf = (r: CallToolResult) => (Array.isArray(sc(r)[key]) ? (sc(r)[key] as StopCandidate[]) : []);
  const tagged = found.flatMap(({ ctx, r }) => listOf(r).map((c) => ({ ...c, region: ctx.region.id })));
  const credits = found.flatMap(({ r }) => (Array.isArray(sc(r).attribution) ? (sc(r).attribution as Array<{ id: string; text: string }>) : []));
  const attribution = [...new Map(credits.map((a) => [a.id, a])).values()];
  const structured: Obj = {
    summary,
    status,
    message: summary,
    candidates: status === "ambiguous" ? tagged : [],
    suggestions: status === "not-found" ? tagged : [],
    regions: found.map(({ ctx, r }) => ({ region: ctx.region.id, name: ctx.region.name, ...sc(r) })),
    attribution,
  };
  if (full) return { content: [{ type: "text", text: textOf(structured) }], structuredContent: structured };
  const parts = found.map(({ ctx, r }) => {
    const cs = listOf(r);
    return `${ctx.region.name}: ${listCandidates(cs)}${cs.length > 5 ? `; … ${cs.length} listed in all` : ""}.`;
  });
  // Brief texts end with the credits of what they show: keep those, once each.
  const tails = found.map(({ r }) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n").slice(String(sc(r).summary ?? "").length));
  const shown = attribution.filter((a) => tails.some((t) => t.includes(a.text)));
  const sources = shown.length ? `${boardPhrases(undefined).sources}: ${shown.map((a) => a.text).join(" ")}` : "";
  return { content: [{ type: "text", text: [summary, ...parts, sources].filter(Boolean).join("\n\n") }], structuredContent: structured };
}
