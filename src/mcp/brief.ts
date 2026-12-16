/**
 * Brief text blocks. A stop answer's full structured result is long (every departure's fields, alert
 * texts, per-operator coverage and provenance: ~14k characters at a busy stop), and the text block is
 * what an agent reads. For these tools the text is the summary and one "Sources:" line (no JSON) with the
 * credits of the datasets the answer shows (`shown`; structuredContent.attribution keeps the store-wide
 * list); structuredContent always keeps every field, and `detail: "full"` puts them in the text as before.
 */
import { boardPhrases } from "../stops/phrases.js";
import type { TextView } from "./respond.js";

type Credits = Array<{ text?: unknown }>;
const BRIEF_TOOLS = new Set(["stop_board", "resolve_stop"]);

/** The text view for a call of `tool`, or undefined for the full JSON (other tools, or detail "full"). */
export function briefView(tool: string, args: unknown, shown?: (structured: Record<string, unknown>) => Credits | null): TextView | undefined {
  const a = (args && typeof args === "object" ? args : {}) as { detail?: unknown; language?: unknown };
  if (a.detail === "full" || !BRIEF_TOOLS.has(tool)) return undefined;
  const label = boardPhrases(typeof a.language === "string" ? a.language : undefined).sources;
  return (s) => {
    // Nothing identified (e.g. an unknown stop): every credit of the answer, as in structuredContent.
    const credits = shown?.(s) ?? (Array.isArray(s.attribution) ? (s.attribution as Credits) : []);
    const texts = credits.map((c) => c.text).filter((t) => typeof t === "string");
    return texts.length ? `${label}: ${texts.join(" ")}` : "";
  };
}
