/**
 * Which configured operator owns a static entity. Shared by the journey planner and the stops
 * module so both attribute routes the same way.
 *
 *  1. If `store` is given and `id` is a route id whose agency_id is listed in an operator's
 *     `agencyIds`, that operator.
 *  2. Otherwise the operator with the LONGEST matching `staticIdPrefixes` entry, so a catch-all
 *     prefix ("") never shadows a specific one.
 */
import type { OperatorConfig } from "../config/types.js";
import type { StaticStore } from "../store/types.js";

export function operatorOf<O extends Pick<OperatorConfig, "staticIdPrefixes" | "agencyIds">>(
  region: { operators: O[] },
  id: string,
  store?: Pick<StaticStore, "getRoute"> | null,
): O | null {
  if (store && region.operators.some((o) => o.agencyIds?.length)) {
    const agencyId = store.getRoute(id)?.agencyId;
    if (agencyId !== undefined) {
      const byAgency = region.operators.find((o) => o.agencyIds?.includes(agencyId));
      if (byAgency) return byAgency;
    }
  }
  let best: O | null = null;
  let bestLen = -1;
  for (const o of region.operators) {
    for (const p of o.staticIdPrefixes) {
      if (id.startsWith(p) && p.length > bestLen) {
        best = o;
        bestLen = p.length;
      }
    }
  }
  return best;
}
