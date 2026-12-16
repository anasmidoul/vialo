/**
 * Brief text blocks. A stop answer's full structured result is long (every departure's fields, alert
 * texts, per-operator coverage and provenance: ~14k characters at a busy stop), and the text block is
 * what an agent reads. For these tools the text is the summary and one "Sources:" line with the credits
 * (no JSON); structuredContent always keeps every field, and `detail: "full"` puts them in the text as before.
 */
import type { TextView } from "./respond.js";

const sourcesLine: TextView = (s) => {
  const credits = Array.isArray(s.attribution) ? (s.attribution as Array<{ text?: unknown }>).map((c) => c.text).filter((t) => typeof t === "string") : [];
  return credits.length ? `Sources: ${credits.join(" ")}` : "";
};
const VIEWS: Record<string, TextView> = { stop_board: sourcesLine, resolve_stop: sourcesLine };

/** The text view for a call of `tool`, or undefined for the full JSON (other tools, or detail "full"). */
export function briefView(tool: string, args: unknown): TextView | undefined {
  const full = !!args && typeof args === "object" && (args as { detail?: unknown }).detail === "full";
  return full ? undefined : VIEWS[tool];
}
