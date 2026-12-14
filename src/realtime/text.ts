/**
 * Decoding of publisher-escaped text. Feed text is DATA: it is decoded to plain text exactly once
 * (so "&amp;lt;" becomes "&lt;", never "<"), never interpreted as markup, and never executed.
 * Unknown entities are left untouched rather than guessed.
 */

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—",
  hellip: "…", middot: "·", laquo: "«", raquo: "»", euro: "\u20ac", deg: "°",
  iexcl: "¡", iquest: "¿", ordf: "ª", ordm: "º", bull: "•",
  agrave: "à", aacute: "á", acirc: "â", auml: "ä", Agrave: "À", Aacute: "Á", Acirc: "Â", Auml: "Ä",
  egrave: "è", eacute: "é", ecirc: "ê", euml: "ë", Egrave: "È", Eacute: "É", Ecirc: "Ê", Euml: "Ë",
  igrave: "ì", iacute: "í", icirc: "î", iuml: "ï", Igrave: "Ì", Iacute: "Í", Icirc: "Î", Iuml: "Ï",
  ograve: "ò", oacute: "ó", ocirc: "ô", ouml: "ö", Ograve: "Ò", Oacute: "Ó", Ocirc: "Ô", Ouml: "Ö",
  ugrave: "ù", uacute: "ú", ucirc: "û", uuml: "ü", Ugrave: "Ù", Uacute: "Ú", Ucirc: "Û", Uuml: "Ü",
  ccedil: "ç", Ccedil: "Ç", ntilde: "ñ", Ntilde: "Ñ",
};

/**
 * Characters feed text must not carry: C0 controls other than tab and line breaks, DEL, C1 controls,
 * the bidirectional formatting controls that can reorder what a reader sees (e.g. U+202E), and
 * invisible characters that can hide text from a reader: zero-width and other format characters,
 * interlinear annotation marks and Unicode tag characters (U+E0000–U+E007F). Stripping the zero-width
 * joiner splits a joined emoji into its parts; nothing readable is lost.
 */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu;

/** Drop UNSAFE characters from feed text that is not HTML-encoded. */
export const stripUnsafe = (text: string): string => text.replace(UNSAFE, "");

/** Apply stripUnsafe to every value of a translated-string map. */
export function stripUnsafeTranslations(t: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, stripUnsafe(v)]));
}

/** Keep only the translations that are http(s) URLs: a host may render an alert's URL as a link. */
export function httpUrlsOnly(t: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(t).filter(([, v]) => {
      try {
        return ["http:", "https:"].includes(new URL(v.trim()).protocol);
      } catch {
        return false;
      }
    }),
  );
}

/**
 * Decode HTML character references (named, decimal, hex) in one pass, and drop unsafe characters
 * (UNSAFE) whether they arrive raw or as a reference (a reference to one is left as written).
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(UNSAFE, "").replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,15});/g, (m, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      // Only Unicode scalar values (no surrogates); no NUL, CR or unsafe character.
      if (!Number.isFinite(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || code === 0 || code === 0x0d) return m;
      const ch = String.fromCodePoint(code);
      return ch.replace(UNSAFE, "") === ch ? ch : m;
    }
    // Own keys only: "&constructor;" must not resolve to Object.prototype.constructor.
    return Object.hasOwn(NAMED, ref) ? NAMED[ref]! : m;
  });
}

/** Apply decodeHtmlEntities to every value of a translated-string map. */
export function decodeTranslations(t: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, decodeHtmlEntities(v)]));
}
