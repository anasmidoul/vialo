/**
 * Public types of the fare engine. Region-agnostic: product, network and area ids are data.
 *
 * Honesty rules encoded here:
 *  - a fare that is not derivable from the GTFS-Fares v2 tables is `null` with a `reason`;
 *  - rider-category products are never applied unless the category was declared
 *    (`riderCategoryIds: null` means "not asked yet", `[]` means "declared none").
 */
import type { ProductSemantics } from "../config/types.js";
import type { MoneyAmount } from "./money.js";

export interface FareLegInput {
  fromStopId: string;
  toStopId: string;
  /** null = route not known (network-specific rules are then matched as an explicit assumption). */
  routeId: string | null;
  /** Unix seconds of departure from fromStopId; null if unknown. */
  departureEpoch: number | null;
  /** Unix seconds of arrival at toStopId; null if unknown. */
  arrivalEpoch: number | null;
}

export interface LegOptionsOpts {
  /** null = not asked yet (category products withheld); [] = declared none. */
  riderCategoryIds: string[] | null;
}

export interface ProductOption {
  fareProductId: string;
  name: string | null;
  riderCategoryId: string | null;
  /**
   * Every rider category that must be declared for this option to apply: the feed's category plus
   * ProductSemantics.requiresAllRiderCategories. [] for general products.
   */
  requiredRiderCategoryIds: string[];
  /** Cheapest price across fare media (integer cents). */
  amountCents: number;
  currency: string;
  fareMediaIds: Array<string | null>;
  /** True if the same product has different prices on different media. */
  priceVariesByMedium: boolean;
  legGroupId: string | null;
  rulePriority: number;
  /** Zone count of the leg group (via config legGroupZonesPattern), null if not derivable. */
  zoneCount: number | null;
  /** The matching rule names a network and the leg's route was unknown, so it was assumed. */
  networkAssumed: boolean;
  /** network_id of the matching rule (null = any network). */
  networkId: string | null;
  semantics: ProductSemantics | null;
}

export interface MatchedLegGroup {
  legGroupId: string | null;
  networkId: string | null;
  fromAreaId: string | null;
  toAreaId: string | null;
  rulePriority: number;
  zoneCount: number | null;
}

export interface LegMatch {
  legGroups: MatchedLegGroup[];
  /** Options applicable to this rider (general + declared categories). */
  options: ProductOption[];
  /** Category products NOT applied because the category was not declared. */
  withheldOptions: ProductOption[];
  /** Rules that matched but lost the rule_priority competition (for transparency). */
  suppressedByPriority: Array<{ legGroupId: string | null; fareProductId: string; rulePriority: number }>;
  /** Products whose rules matched the areas but require a network the leg's route is not in. */
  droppedForNetwork: Array<{ fareProductId: string; name: string; networkId: string }>;
  /**
   * Max zone count among surviving zone-patterned leg groups, ignoring rules between universal
   * (system-wide) areas; null if none. For a joined leg: the max over all origin × destination pairs.
   */
  zoneCount: number | null;
  notes: string[];
  /**
   * Products the areas matched but that are not valid to enter or exit a station the leg boards or
   * alights at (FareRegionConfig.stationTitleRestrictions); removed from options/withheldOptions.
   */
  notValidAtStations?: Array<{
    fareProductId: string;
    name: string | null;
    riderCategoryId: string | null;
    /** true = a rider-category product that was withheld anyway (eligibility not declared). */
    withheld: boolean;
    stations: string[];
    /** What the rider needs instead (from the region config). */
    requirement: string;
  }>;
}

export interface RawLegInfo {
  index: number;
  input: FareLegInput;
  fromAreaIds: string[];
  toAreaIds: string[];
  /** Networks of the route; null if the route is unknown. */
  networkIds: string[] | null;
}

export interface EffectiveFareLeg {
  index: number;
  /** Indexes of the raw legs merged into this effective fare leg (fare_leg_join_rules). */
  legIndexes: number[];
  fromStopId: string;
  toStopId: string;
  fromAreaIds: string[];
  toAreaIds: string[];
  networkIds: string[] | null;
  departureEpoch: number | null;
  arrivalEpoch: number | null;
  status: "matched" | "unknown";
  /** Why the fare of this leg is unknown (status "unknown"). */
  reason: string | null;
  match: LegMatch | null;
}

export type TransferVerdict = "same-journey" | "new-fare-needed" | "window-not-verified";

export interface TransferEvaluation {
  /** "join": between raw legs (fare_leg_join_rules + window); "transfer": between effective legs. */
  kind: "join" | "transfer";
  fromLegIndex: number;
  toLegIndex: number;
  fromLegGroupId: string | null;
  toLegGroupId: string | null;
  rule: {
    durationLimit: number | null;
    durationLimitType: number | null;
    transferCount: number | null;
    fareTransferType: number;
    fareProductId: string | null;
  } | null;
  /** Seconds measured per duration_limit_type from the FIRST leg of the transfer sequence. */
  elapsedSeconds: number | null;
  /** Transfers in the current sequence including this one. */
  transfersInSequence: number;
  verdict: TransferVerdict;
  detail: string;
}

export interface JourneyTitleCost {
  /** Title label (fare_product_name, or the id if unnamed). */
  title: string;
  riderCategoryId: string | null;
  kind: ProductSemantics["kind"] | null;
  productIds: string[];
  status: "priced" | "covered-by-pass" | "not-valid" | "unknown";
  /** Marginal cost of THIS journey (0 for passes); null when not derivable. */
  cost: MoneyAmount | null;
  /** The price relies on a network assumption (route not given). */
  networkAssumed: boolean;
  description: string;
  reason: string | null;
}

export interface FareQuote {
  status: "complete" | "partial" | "unknown";
  rawLegs: RawLegInfo[];
  effectiveLegs: EffectiveFareLeg[];
  transfers: TransferEvaluation[];
  titles: JourneyTitleCost[];
  eligibility: {
    riderCategoryIds: string[] | null;
    asked: boolean;
    /** Categories whose products matched this journey but were not applied. */
    withheldCategoryIds: string[];
  };
  notes: string[];
  outOfScope: string[];
}
