/**
 * The dates a notice's own Spanish text gives for it. Renfe publishes every notice open-ended from the day it is posted
 * (an active period with a start and no end) and writes its dates only in the text: "durante los días 19 y 20 de
 * diciembre", "del 15 al 21 de diciembre", "el lunes 21 de diciembre desde las 17:00h".
 *
 * Conservative by construction, because a wrong reading would move a real disruption out of the journeys it affects:
 * dates are returned only when every Spanish month named in the text (but in a place name such as "Doce de Octubre") is part
 * of a date read here, no day is left over beside them ("los días 19 al 23 de diciembre" is not read as the 23rd alone), no
 * wording says the notice runs on past them ("a partir de", "desde el", "hasta el", "en vigor", "nuevos horarios"…) or leaves
 * a date out ("salvo el"), no numeric date ("21-12-26") is present, a named weekday agrees with its date, and the dates
 * span at most 366 days. Otherwise null: the notice stays open-ended, as published. A year missing from the text is the
 * first one that puts the date no more than 60 days before the notice's start.
 */
import { addDays, weekdayIndex } from "../core/time.js";

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const WEEKDAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
const M = MONTHS.join("|");
const W = `${WEEKDAYS.join("|")}|miercoles|sabado`;
const OPEN = /\ba partir\b|\bdesde (?:el|la|hoy|ahora|este|esta|mañana)\b|\bhasta (?:el|nuevo|que|finales|fin|la próxima)\b|\ben vigor\b|\bnuevos? horarios?\b|\bindefinid|\bpróxim[oa]s?\b|\bcada\b|\btodos los\b|\bmientras\b|\bexcept|\bsalvo\b|\bexcepci[oó]n\b/i;
const NUMERIC = /\b\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?\b/;
const RANGE = new RegExp(`\\bdel\\s+(?:(?:${W})\\s+)?(\\d{1,2})(?:\\s+de\\s+(${M}))?(?:\\s+de\\s+(\\d{4}))?\\s+al\\s+(?:(?:${W})\\s+)?(\\d{1,2})\\s+de\\s+(${M})(?:\\s+de\\s+(\\d{4}))?`, "gi");
const LIST = new RegExp(`(?:\\b(${W})\\s+)?(\\d{1,2}(?:\\s*(?:,|y)\\s*\\d{1,2})*)\\s+de\\s+(${M})(?:\\s+de\\s+(\\d{4}))?`, "gi");
// What is left when a range or list is only partly read: a day outside the dates read ("los días 19 al §", "el sábado 19 y
// el §"; not an hour, "el tren de las 17", nor a line), or a read date that is one end of a span ("entre los días §", "a §").
const UNREAD = new RegExp(`(?<!\\p{L})(?:(?:el|al|del|días?|${W})\\s+\\d{1,2}(?!\\d|:|\\s*h(?:oras?)?\\b)|(?:al?|del|desde|hasta|entre(?:\\s+(?:el|los|días?))*)\\s+§)`, "iu");
const MONTH_WORD = new RegExp(`\\b(?:${M})\\b`, "gi");
// A place named after a date ("Doce de Octubre", "Dos de Mayo"): capitalised word, "de", capitalised month. Renfe writes
// dates with digits and a lowercase month, so such a name is not counted as a date the text gives.
const DATE_NAME = new RegExp(`\\b\\p{Lu}\\p{L}+ de (?:${MONTHS.map((m) => m[0]!.toUpperCase() + m.slice(1)).join("|")})\\b`, "gu");

const ymd = (y: number, m: number, d: number) => `${y}${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}`;
const valid = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/** Dates (YYYYMMDD, sorted) the text gives for a notice that starts on `startDate` (YYYYMMDD), or null when unsure. */
export function alertTextDates(text: string, startDate: string): string[] | null {
  const t = text.replace(/\s+/g, " ");
  if (OPEN.test(t) || NUMERIC.test(t)) return null;
  const earliest = Number(addDays(startDate, -60));
  const year = (m: number, d: number, given?: string) => {
    if (given) return Number(given);
    const y0 = Number(startDate.slice(0, 4));
    return [y0 - 1, y0, y0 + 1].find((y) => Number(ymd(y, m, d)) >= earliest)!;
  };
  const dates = new Set<string>();
  let months = 0;
  let bad = false;
  const add = (y: number, m: number, d: number) => (valid(y, m, d) ? dates.add(ymd(y, m, d)) : (bad = true));
  const rest = t.replace(RANGE, (_all, d1: string, m1: string | undefined, y1: string | undefined, d2: string, m2: string, y2: string | undefined) => {
    const mb = MONTHS.indexOf(m2.toLowerCase()) + 1;
    const ma = m1 ? MONTHS.indexOf(m1.toLowerCase()) + 1 : mb;
    months += m1 ? 2 : 1;
    const yb = year(mb, Number(d2), y2);
    const ya = y1 ? Number(y1) : ma > mb ? yb - 1 : yb;
    const from = ymd(ya, ma, Number(d1));
    const to = ymd(yb, mb, Number(d2));
    if (!valid(ya, ma, Number(d1)) || !valid(yb, mb, Number(d2)) || from > to) bad = true;
    else for (let d = from, n = 0; d <= to && n <= 366; d = addDays(d, 1), n++) dates.add(d);
    return " ";
  });
  const unread = rest.replace(LIST, (_all, wd: string | undefined, days: string, mo: string, y: string | undefined) => {
    const m = MONTHS.indexOf(mo.toLowerCase()) + 1;
    months += 1;
    const ds = days.split(/\s*(?:,|y)\s*/).map(Number);
    for (const d of ds) add(year(m, d, y), m, d);
    // "el lunes 21 de diciembre": a weekday that disagrees with its date means the year (or the text) is not what we think.
    const d0 = ds[0]!;
    const y0 = year(m, d0, y);
    if (wd && ds.length === 1 && valid(y0, m, d0) && weekdayIndex(ymd(y0, m, d0)) !== WEEKDAYS.indexOf(wd.toLowerCase().replace("miercoles", "miércoles").replace("sabado", "sábado"))) bad = true;
    return "§";
  });
  if (bad || !dates.size || UNREAD.test(unread) || months !== (t.replace(DATE_NAME, " ").match(MONTH_WORD) ?? []).length) return null;
  const out = [...dates].sort();
  if (Number(addDays(out[0]!, 366)) < Number(out.at(-1))) return null;
  return out;
}
