import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RegionConfig } from "../../config/types.js";
import { explainFareQuote, explainRecommendation, recommendTitle, TRIPS_PER_MONTH_MAX, TRIPS_PER_MONTH_MIN, type FareEngine } from "../../fares/index.js";
import { FARES_V1_WARNING_PREFIX, type StoreMeta } from "../../store/ingest.js";
import { UserFacingError } from "../../core/types.js";
import { operatorsWithoutFares } from "../../journey/compare.js";
import { stopOperatorIds } from "../../stops/util.js";
import type { AppContext } from "../context.js";
import { guarded, ok } from "../respond.js";

const riderCategoriesParam = z
  .array(z.string().max(100))
  .max(50)
  .optional()
  .describe(
    "Rider categories the USER has explicitly confirmed (rider_category_id values from the region's fare data). OMIT this if you have not asked the user — " +
      "the answer will then include the question to ask. Pass [] if the user said none apply. Never infer eligibility from age guesses or context.",
  );

/** Where to buy titles, from the region's operator config (this server never sells tickets). */
export function purchaseInfo(region: RegionConfig): { note: string; channels: Array<{ label: string; url: string }> } {
  const channels = [...new Map(region.operators.flatMap((o) => (o.purchaseChannel ? [[o.purchaseChannel.url, o.purchaseChannel]] : []))).values()];
  return { note: "This server never sells tickets. Buy titles through the operators' official channels.", channels };
}

/**
 * If a static feed carried only GTFS-Fares v1 (fare_attributes.txt), say so: it explains why fares
 * are unknown. Read from the ingest warnings recorded in the store meta (stores that expose it).
 */
export function faresV1Note(ctx: AppContext): string | null {
  const meta = (ctx.get().store as { meta?: StoreMeta }).meta;
  const feeds = (meta?.feeds ?? []).filter((f) => (f.warnings ?? []).some((w) => w.startsWith(FARES_V1_WARNING_PREFIX)));
  return feeds.length
    ? `Feed ${feeds.map((f) => f.feedId).join(", ")} publishes fares as GTFS-Fares v1 (fare_attributes.txt), which is not supported: only GTFS-Fares v2 is evaluated, so those fares are unknown.`
    : null;
}

function requireFares(ctx: AppContext) {
  const s = ctx.get();
  if (!s.fares) {
    if (s.region.fareUnavailable) throw new UserFacingError(s.region.fareUnavailable.code, s.region.fareUnavailable.reason);
    const v1 = faresV1Note(ctx);
    throw new UserFacingError("no-fare-data", `Region '${s.region.id}' has no fare data configured.${v1 ? ` ${v1}` : ""}`);
  }
  return s;
}

/** Reject rider category ids the region does not define (a typo must not silently unlock nothing). */
function checkRiderCategories(engine: FareEngine, ids: string[] | undefined): void {
  const bad = engine.unknownRiderCategoryIds(ids ?? null);
  if (bad.length) {
    throw new UserFacingError(
      "unknown-rider-category",
      `Unknown rider category id(s): ${bad.join(", ")}. Valid ids: ${engine.riderCategories().map((c) => `${c.riderCategoryId} (${c.riderCategoryName})`).join(", ")}.`,
    );
  }
}

function checkRoute(ctx: AppContext, routeId: string | undefined): void {
  if (routeId === undefined) return;
  if (!ctx.get().store.getRoute(routeId)) {
    throw new UserFacingError("unknown-route", `Unknown route id '${routeId}'. Omit route_id if the route is not known.`);
  }
}

function stopLabel(ctx: AppContext, stopId: string): string {
  const st = ctx.get().store.getStop(stopId);
  if (!st) throw new UserFacingError("unknown-stop", `Unknown stop id '${stopId}'. Use resolve_stop to find the right id.`);
  return `${st.name} (${st.stopId})`;
}

export function registerFareTools(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "fare_quote",
    {
      title: "Fare for a journey between two stops",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Computes the integrated fare (GTFS-Fares v2) between two stops: zones crossed, and the cost of this journey on each valid title " +
        "(single tickets, multi-trip cards, passes, ...). Prices come only from the official fare tables; if a stop has no fare area the fare is reported as unknown, never estimated. " +
        "Does not sell tickets.",
      inputSchema: {
        from_stop_id: z.string().min(1).max(200).describe("Origin stop id (use resolve_stop first)"),
        to_stop_id: z.string().min(1).max(200).describe("Destination stop id"),
        route_id: z.string().max(200).optional().describe("Route used, if known (affects network-specific titles)"),
        rider_categories: riderCategoriesParam,
      },
    },
    guarded(async (a: { from_stop_id: string; to_stop_id: string; route_id?: string; rider_categories?: string[] }) => {
      const s = requireFares(ctx);
      const from = stopLabel(ctx, a.from_stop_id);
      const to = stopLabel(ctx, a.to_stop_id);
      checkRoute(ctx, a.route_id);
      // Both stops served only by operators without fare data (another network's fare system): say so, as a region without fares.
      const ops = new Set([a.from_stop_id, a.to_stop_id].flatMap((id) => [...stopOperatorIds(s.region, s.store, s.store.getStop(id)!)]));
      const without = ops.size ? operatorsWithoutFares(s.region.operators.map((o) => o.id).filter((id) => ops.has(id)), s.region.fareUnavailableByOperator) : null;
      if (without) throw new UserFacingError(without.code, without.reason);
      checkRiderCategories(s.fares!, a.rider_categories);
      const quote = s.fares!.fareBetweenStops(a.from_stop_id, a.to_stop_id, a.route_id ?? null, {
        riderCategoryIds: a.rider_categories ?? null,
      });
      const v1 = quote.status === "complete" ? null : faresV1Note(ctx);
      if (v1) {
        quote.notes.push(v1);
        for (const e of quote.effectiveLegs) if (e.status === "unknown" && e.reason) e.reason = `${e.reason} ${v1}`;
      }
      const summary = `Fare from ${from} to ${to}: ${explainFareQuote(quote)}`;
      return ok(summary, {
        quote,
        riderCategories: s.fares!.riderCategories(),
        purchase: purchaseInfo(s.region),
        staticProvenance: s.store.provenance(),
      });
    }),
  );

  server.registerTool(
    "recommend_fare_title",
    {
      title: "Cheapest fare title for a travel pattern",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Recommends the cheapest suitable travel title for a monthly travel pattern (journeys per month and zones, or a representative origin/destination), " +
        "with monthly cost, savings versus alternatives and break-even reasoning. Discounted rider-category titles (as defined by the region's fare data) are only applied " +
        "when the user has confirmed eligibility; otherwise the answer includes the eligibility question to ask.",
      inputSchema: {
        trips_per_month: z
          .number()
          .int()
          .min(TRIPS_PER_MONTH_MIN)
          .max(TRIPS_PER_MONTH_MAX)
          .describe("Journeys per month (each one-way trip counts)"),
        zones: z.number().int().min(1).optional().describe("Zones crossed (alternative to from/to stops); validated against the region's zone counts"),
        from_stop_id: z.string().max(200).optional(),
        to_stop_id: z.string().max(200).optional(),
        travel_days_per_month: z.number().int().min(1).max(31).optional().describe("Days per month with travel (enables day passes)"),
        rider_categories: riderCategoriesParam,
      },
    },
    guarded(
      async (a: {
        trips_per_month: number;
        zones?: number;
        from_stop_id?: string;
        to_stop_id?: string;
        travel_days_per_month?: number;
        rider_categories?: string[];
      }) => {
        const s = requireFares(ctx);
        if (a.zones !== undefined && (a.from_stop_id || a.to_stop_id)) {
          throw new UserFacingError("bad-input", "Give either `zones` or `from_stop_id` + `to_stop_id`, not both: they can disagree.");
        }
        if (a.zones === undefined && !(a.from_stop_id && a.to_stop_id)) {
          throw new UserFacingError("missing-zones", "Give either `zones` or both `from_stop_id` and `to_stop_id`.");
        }
        if (a.from_stop_id) stopLabel(ctx, a.from_stop_id);
        if (a.to_stop_id) stopLabel(ctx, a.to_stop_id);
        checkRiderCategories(s.fares!, a.rider_categories);
        if (a.zones !== undefined && !(a.from_stop_id && a.to_stop_id)) {
          const known = s.fares!.knownZoneCounts();
          if (!known.includes(a.zones)) {
            throw new UserFacingError(
              "unknown-zone-count",
              known.length
                ? `No fares for ${a.zones} zones in this region; known zone counts: ${known.join(", ")}.`
                : "This region's fares are not organised by zone count; give from_stop_id and to_stop_id instead.",
            );
          }
        }
        const rec = recommendTitle(s.fares!, {
          tripsPerMonth: a.trips_per_month,
          ...(a.zones !== undefined ? { zones: a.zones } : {}),
          ...(a.from_stop_id ? { fromStopId: a.from_stop_id } : {}),
          ...(a.to_stop_id ? { toStopId: a.to_stop_id } : {}),
          ...(a.travel_days_per_month !== undefined ? { travelDaysPerMonth: a.travel_days_per_month } : {}),
          riderCategoryIds: a.rider_categories ?? null,
        });
        const v1 = rec.status === "ok" ? null : faresV1Note(ctx);
        if (v1) {
          rec.reason = `${rec.reason ?? "Fare unknown."} ${v1}`;
          rec.notes.push(v1);
          rec.explanation = explainRecommendation(rec);
        }
        return ok(rec.explanation, {
          recommendation: rec,
          purchase: purchaseInfo(s.region),
          staticProvenance: s.store.provenance(),
        });
      },
    ),
  );
}
