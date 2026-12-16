/**
 * How alert text is quoted in human-readable answers (check_journey_disruption, stop_board, service_alerts):
 * the header, plus the description only when it adds something, whitespace-collapsed, and shortened past a
 * limit with a visible marker. The full text always stays in the structured result.
 */
import type { LocalizedText, RtAlert } from "./types.js";

/** Longest alert description quoted in the disruption report text; the full description stays in alerts[].description. */
export const ALERT_DESCRIPTION_MAX_CHARS = 600;
/** Longest quote of one alert (header — description) in a stop board or alerts summary, which quote up to 2 per operator. */
export const ALERT_QUOTE_MAX_CHARS = 400;

export const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** The description when it adds something to the header: a repeat is dropped, one that starts with the header keeps only the rest. */
export function descriptionExtra(header: string, description: string | null): string | null {
  const h = collapse(header).toLowerCase().replace(/[.:;!\s]+$/, "");
  const d = description ? collapse(description) : "";
  let extra = d && !h.includes(d.toLowerCase().replace(/[.:;!\s]+$/, "")) ? description : null;
  if (extra && d.toLowerCase().startsWith(h)) extra = d.slice(h.length).replace(/^[\s.:;,–—-]+/, "") || null;
  return extra;
}

/**
 * First non-empty header in the preferred languages (default: the record's own order), and the description
 * in the same language when it adds something (see descriptionExtra). An empty header falls back to the description.
 */
export function alertText(
  alert: Pick<RtAlert, "header" | "description">,
  languages?: string[],
): { text: string; language: string | null; description: string | null } {
  const pick = (t: LocalizedText, prefer: string[]) => {
    for (const l of [...prefer, ...Object.keys(t)]) if (t[l]?.trim()) return { text: t[l]!.trim(), language: l || null };
    return null;
  };
  const head = pick(alert.header, languages ?? []);
  if (!head) {
    const d = pick(alert.description, languages ?? []);
    return d ? { ...d, description: null } : { text: "", language: null, description: null };
  }
  const desc = pick(alert.description, [...(head.language ? [head.language] : []), ...(languages ?? [])]);
  return { ...head, description: descriptionExtra(head.text, desc?.text ?? null) };
}

/** Past `max`, cut at a word (or at `max` when no word ends late enough). */
function cut(text: string, max: number): string | null {
  if (text.length <= max) return null;
  const c = text.slice(0, max);
  const sp = c.lastIndexOf(" ");
  return c.slice(0, sp > max * 0.8 ? sp : max);
}

/** The description as quoted in the disruption report: whitespace collapsed; past the limit cut at a word, with a visible marker. */
export function quoteDescription(description: string, max = ALERT_DESCRIPTION_MAX_CHARS): string {
  const d = collapse(description);
  const c = cut(d, max);
  return c === null ? d : `${c}… [description shortened here: ${d.length} characters in full, see alerts[].description]`;
}

/** One alert in a stop board or alerts summary: `"header — description"`, shortened past the limit with a marker outside the quotes (`marker` replaces the default one). */
export function quoteAlert(header: string | null, description: string | null, max = ALERT_QUOTE_MAX_CHARS, marker?: string): string {
  const h = header ? collapse(header) : "";
  const extra = h ? descriptionExtra(h, description) : description;
  const text = [h, extra ? collapse(extra) : ""].filter(Boolean).join(" — ");
  const c = cut(text, max);
  if (c === null) return `"${text}"`;
  return `"${c}…" ${marker ?? `[shortened here: ${text.length} characters in full in the alert's header and description fields]`}`;
}
