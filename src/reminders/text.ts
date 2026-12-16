/**
 * How a reminder's date is named and sourced, worded the same in tool answers, webhook messages and
 * calendar events. Support, title and profile expiry are always named apart, and fictional data says so.
 */
import { formatLocal } from "./schedule.js";
import type { ExpiryKind, Reminder } from "./store.js";

export const EXPIRY_LABEL: Record<ExpiryKind, string> = {
  support: "support (card) expiry",
  title: "title expiry",
  profile: "fare profile expiry",
};

/** "title expiry date" / "date": what the reminder's date is. */
export function dateName(r: Reminder): string {
  return r.subject ? `${EXPIRY_LABEL[r.subject.kind]} date` : "date";
}

/**
 * Where the date came from, in one clause. `who` is "you" for the rider (webhook, calendar) and
 * "the user" for the assistant (tool answers).
 */
export function sourceClause(r: Reminder, who: "you" | "the user"): string {
  const name = dateName(r);
  const your = who === "you" ? "your" : "their";
  if (!r.source) return `${name} provided by ${who}; not checked against ${your} transport-card account`;
  const read = formatLocal(r.source.verifiedAt, r.timezone);
  if (r.source.fixture) return `${name} from FICTIONAL test data (provider "${r.source.provider}"), not a real account; read ${read}`;
  return `${name} read from ${your} account (provider "${r.source.provider}", field ${r.source.field}), last verified ${read}`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const sourceSentence = (r: Reminder, who: "you" | "the user") => `${capital(sourceClause(r, who))}.`;
