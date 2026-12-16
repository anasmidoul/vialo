/**
 * Several regions in one process (TRANSIT_MCP_REGIONS, docs/multi-region.md). Each region keeps its own
 * AppContext: its own store, real-time service and fare engine. The router picks, per tool call, the region
 * the call is about and runs the unchanged tool handler with that region's context:
 *
 *   1. an explicit `region` argument;
 *   2. the stop ids it names (the region whose store has the stop; ids are disjoint across regions, checked
 *      at build by src/store/region-ids.ts);
 *   3. the points it names (the region whose bbox contains the point);
 *   4. an operator id that only one region has.
 *
 * A call naming two regions gets an honest error (no cross-region answers yet). A call naming none goes to
 * the default region (the first one listed), except resolve_stop, which asks every region: one region with
 * matches, or with the only exact match, answers exactly as on its own; otherwise one "ambiguous" answer lists
 * each region's.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { RegionConfig } from "../config/types.js";
import type { AppContext, LeaseOptions, Services, ToolContext } from "./context.js";
import { failure } from "./respond.js";
import { compileVocabulary, normalizeName } from "../store/text.js";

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

  private ownerOfStop(stopId: string): AppContext | null {
    // Default region first: a store is opened only when the regions before it do not have the stop.
    for (const c of this.contexts) {
      try {
        if (c.get().store.getStop(stopId)) return c;
      } catch {
        // no store ingested for this region: it owns nothing
      }
    }
    return null;
  }

  /** The region a call names, an error answer when it names several or an unknown one, or null when it names none. */
  select(args: unknown): { ctx: AppContext } | { error: CallToolResult } | null {
    const a = isObj(args) ? args : {};
    if (typeof a.region === "string") {
      const ctx = this.contexts.find((c) => c.region.id === a.region);
      return ctx ? { ctx } : { error: failure("unknown-region", `Unknown region '${a.region}'. This server covers: ${this.regionIds.join(", ")}.`) };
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
    const names = [...owners].map((c) => c.region.name).join(" and ");
    return {
      error: failure(
        "several-regions",
        `This request names places in ${names}. Vialo does not combine regions in one answer yet: journeys between regions need national rail, which is not available yet. Ask about one region at a time.`,
      ),
    };
  }

  /** Answer one tool call: `call` runs the (wrapped) tool handler against the current region. */
  async dispatch(tool: string, args: unknown, call: () => Promise<CallToolResult>): Promise<CallToolResult> {
    const sel = this.select(args);
    if (sel && "error" in sel) return sel.error;
    if (sel) return this.within(sel.ctx, call);
    if (!FAN_OUT_TOOLS.has(tool)) return this.within(this.contexts[0]!, call);
    const results: Array<{ ctx: AppContext; r: CallToolResult }> = [];
    for (const ctx of this.contexts) results.push({ ctx, r: await this.within(ctx, call) });
    const found = results.filter(({ r }) => !r.isError && (r.structuredContent as Obj | undefined)?.status !== "not-found");
    if (found.length === 0) return results[0]!.r; // the default region's answer, as on its own
    const query = typeof (args as Obj | undefined)?.query === "string" ? ((args as Obj).query as string) : "";
    const exact = found.filter(({ ctx, r }) => hasExactMatch(ctx.region, query, r));
    // An exact match in one region beats partial matches elsewhere ("Sagrada Família"); exact in several stays ambiguous.
    const best = exact.length > 0 ? exact : found;
    return best.length === 1 ? best[0]!.r : mergeRegions(best);
  }
}

/**
 * Whether a region's resolve_stop answer lists a candidate that IS the query: one matched by stop id or code
 * (the query equals it), or whose name equals the query after the region's own stop-name normalization
 * (accents, case, punctuation, spacing and the region's vocabulary folds, as its name search uses).
 */
function hasExactMatch(region: RegionConfig, query: string, r: CallToolResult): boolean {
  const vocab = compileVocabulary(region.stopNameVocabulary);
  const q = normalizeName(query, vocab);
  const cands = (r.structuredContent as Obj | undefined)?.candidates;
  return Array.isArray(cands) && cands.some((c: Obj) => c.matchedBy !== "name" || (q !== "" && normalizeName(String(c.name), vocab) === q));
}

/** One "ambiguous" answer listing each region's own answer (its candidates, summary and credits). */
function mergeRegions(found: Array<{ ctx: AppContext; r: CallToolResult }>): CallToolResult {
  const names = found.map(({ ctx }) => ctx.region.name);
  const summary = `Matches in ${names.join(" and ")}; not picking one: ask the rider which place they mean.`;
  const textOf = (r: CallToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  const sc = (r: CallToolResult) => (r.structuredContent ?? {}) as Obj;
  return {
    content: [{ type: "text", text: [summary, ...found.map(({ ctx, r }) => `${ctx.region.name}:\n${textOf(r)}`)].join("\n\n") }],
    structuredContent: {
      summary,
      status: "ambiguous",
      message: summary,
      candidates: found.flatMap(({ ctx, r }) => (Array.isArray(sc(r).candidates) ? (sc(r).candidates as Obj[]) : []).map((c) => ({ ...c, region: ctx.region.id }))),
      suggestions: [],
      regions: found.map(({ ctx, r }) => ({ region: ctx.region.id, name: ctx.region.name, ...sc(r) })),
    },
  };
}
