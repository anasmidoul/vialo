/**
 * Natural-language explanations of fare quotes and recommendations. Pure functions over the
 * structured results; every number shown comes from the result (rounded half-up to cents).
 */
import type { RankedTitle, Recommendation } from "./recommend.js";
import type { FareQuote } from "./types.js";

function tags(t: RankedTitle): string {
  const out: string[] = [];
  if (t.multipersonal) out.push("multipersonal title, priced for one rider");
  if (t.networkAssumed) out.push("assumes an integrated-network route");
  return out.length ? ` [${out.join("; ")}]` : "";
}

export function explainRecommendation(r: Recommendation): string {
  const lines: string[] = [];
  const b = r.basis;
  const where =
    b.derivedFrom === "od"
      ? `${b.fromStopId} → ${b.toStopId}${b.zones !== null ? ` (${b.zones} zone${b.zones === 1 ? "" : "s"})` : ""}`
      : `${b.zones} zone${b.zones === 1 ? "" : "s"}`;
  if (r.status !== "ok" || !r.recommended) {
    lines.push(`No recommendation for ${b.tripsPerMonth} journeys/month over ${where}: ${r.reason ?? "fare unknown"}.`);
  } else {
    const rec = r.recommended;
    lines.push(
      `For ${b.tripsPerMonth} journeys a month over ${where}, the cheapest suitable title is ${rec.title} (${rec.fareProductId}) at ${rec.monthlyCost.display}/month (${rec.method}; price ${rec.price.display})${tags(rec)}.`,
    );
    for (const a of r.alternatives.slice(0, 4)) {
      lines.push(
        `- ${a.title} (${a.fareProductId}): ${a.monthlyCost.display}/month${tags(a)} — ${rec.title} saves ${a.savingVsThisTitle?.display ?? "?"}.`,
      );
    }
    for (const be of r.breakEven.slice(0, 3)) lines.push(`Break-even: ${be.statement}`);
  }
  if (b.riderCategoryIds === null) {
    lines.push("Discounted titles were not considered because eligibility has not been asked.");
    if (r.eligibilityQuestion) lines.push(`Question for the rider: ${r.eligibilityQuestion.question}`);
    for (const c of r.conditionalOptions) lines.push(`- ${c.statement}`);
  } else if (b.riderCategoryIds.length > 0) {
    lines.push(`Declared rider categories applied: ${b.riderCategoryIds.join(", ")}.`);
    for (const c of r.conditionalOptions) lines.push(`- ${c.statement}`);
  }
  for (const n of r.notes) lines.push(`Note: ${n}`);
  if (r.outOfScope.length) lines.push(`Not covered: ${r.outOfScope.join("; ")}.`);
  return lines.join("\n");
}

export function explainFareQuote(q: FareQuote): string {
  const lines: string[] = [];
  for (const e of q.effectiveLegs) {
    const legs = e.legIndexes.length > 1 ? `legs ${e.legIndexes.join("+")} (joined)` : `leg ${e.legIndexes[0]}`;
    if (e.status === "unknown") {
      lines.push(`Fare leg ${e.index} (${legs}, ${e.fromStopId} → ${e.toStopId}): fare unknown — ${e.reason}`);
      continue;
    }
    const z = e.match?.zoneCount;
    lines.push(`Fare leg ${e.index} (${legs}, ${e.fromStopId} → ${e.toStopId})${z ? `: ${z} zone${z === 1 ? "" : "s"}` : ""}.`);
  }
  for (const t of q.transfers) lines.push(`Transfer: ${t.detail}`);
  for (const t of q.titles) lines.push(`- ${t.description}${t.reason ? ` (${t.reason})` : ""}`);
  for (const n of q.notes) lines.push(`Note: ${n}`);
  if (q.outOfScope.length) lines.push(`Not covered: ${q.outOfScope.join("; ")}.`);
  return lines.join("\n");
}
