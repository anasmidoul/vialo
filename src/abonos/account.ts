/**
 * Vialo Abonos: the read-only account port. A provider turns one linked account into a snapshot of its
 * supports, the titles on them and the fare profiles, each date with the provider's field it came from.
 *
 * No provider for a real account exists: reading one needs an authorisation mechanism the account's
 * operator offers to third parties, and none does (docs/research/tmb-tickets-route.md). Until then the only
 * implementation is the fictional one in the tests, whose snapshots say `fixture: true`. The port has no
 * write method on purpose: buying, recharging, blocking and changing are not part of it.
 */
import { compactDate } from "../reminders/schedule.js";

/** A date read from an account: YYYY-MM-DD in the region's time zone, the last (or first) valid day, and the provider's field. */
export interface SourcedDate {
  date: string;
  field: string;
}

/**
 * A title's state as the account reports it. A title "pending-initialization" has been loaded but not
 * used: a time-based title's validity starts at its first validation, so it has no expiry date yet.
 */
export type TitleState = "in-use" | "available" | "pending-initialization" | "spent" | "cancelled" | "unknown";

export interface AccountTitle {
  productCode: string;
  name: string;
  state: TitleState;
  validFrom: SourcedDate | null;
  validUntil: SourcedDate | null;
  remainingTrips: number | null;
}

export interface AccountProfile {
  agencyId: string;
  code: string;
  name: string;
  validFrom: SourcedDate | null;
  validUntil: SourcedDate | null;
}

export type SupportStatus = "active" | "blocked" | "cancelled" | "not-activated" | "unknown";

export interface AccountSupport {
  /** The provider's opaque support id. */
  id: string;
  /** How to name it to the rider, e.g. "card ending 0001"; never a full card number. */
  label: string;
  kind: "card" | "mobile";
  status: SupportStatus;
  /** The support's own expiry, distinct from its titles' and profiles'. */
  validUntil: SourcedDate | null;
  titles: AccountTitle[];
  profiles: AccountProfile[];
}

export interface AccountSnapshot {
  provider: string;
  /** True when the data is fictional (tests, demos): never to be presented as a real account. */
  fixture: boolean;
  accountRef: string;
  /** When the provider read the account (epoch seconds). */
  readAt: number;
  supports: AccountSupport[];
  /** Customer-level fare profiles (also listed per support where the account links them). */
  profiles: AccountProfile[];
}

export interface AccountProvider {
  readonly id: string;
  readonly fixture: boolean;
  /** Reads the account; throws AccountUnavailableError when it cannot (expired consent, upstream down). */
  read(accountRef: string, signal?: AbortSignal): Promise<AccountSnapshot>;
}

export class AccountUnavailableError extends Error {
  override name = "AccountUnavailableError";
}

const TITLE_STATES: TitleState[] = ["in-use", "available", "pending-initialization", "spent", "cancelled", "unknown"];
const SUPPORT_STATUSES: SupportStatus[] = ["active", "blocked", "cancelled", "not-activated", "unknown"];

/** Checks a provider's snapshot before anything is built on it; throws AccountUnavailableError naming the first problem. */
export function validateSnapshot(s: AccountSnapshot, provider: AccountProvider, accountRef: string): AccountSnapshot {
  const bad = (what: string): never => {
    throw new AccountUnavailableError(`account snapshot rejected: ${what}`);
  };
  const date = (d: SourcedDate | null, where: string) => {
    if (d !== null && (!compactDate(d.date) || !d.field)) bad(`${where} is not a dated field`);
  };
  if (s.provider !== provider.id || s.fixture !== provider.fixture || s.accountRef !== accountRef) bad("provider, fixture flag or account does not match");
  if (!Number.isInteger(s.readAt)) bad("readAt");
  const profile = (p: AccountProfile, where: string) => {
    if (!p.agencyId || !p.code || !p.name) bad(`${where}: profile without agency, code or name`);
    date(p.validFrom, `${where} profile ${p.code} validFrom`);
    date(p.validUntil, `${where} profile ${p.code} validUntil`);
  };
  s.profiles.forEach((p) => profile(p, "account"));
  for (const sup of s.supports) {
    if (!sup.id || !sup.label || !SUPPORT_STATUSES.includes(sup.status)) bad(`support ${sup.id || "?"}`);
    date(sup.validUntil, `support ${sup.id} validUntil`);
    sup.profiles.forEach((p) => profile(p, `support ${sup.id}`));
    for (const t of sup.titles) {
      if (!t.productCode || !t.name || !TITLE_STATES.includes(t.state)) bad(`title on support ${sup.id}`);
      date(t.validFrom, `title ${t.productCode} validFrom`);
      date(t.validUntil, `title ${t.productCode} validUntil`);
      // A title not yet used has no expiry; a provider that sends one anyway is not trusted.
      if (t.state === "pending-initialization" && t.validUntil !== null) bad(`title ${t.productCode} is pending initialization but has an expiry date`);
      if (t.remainingTrips !== null && !(Number.isInteger(t.remainingTrips) && t.remainingTrips >= 0)) bad(`title ${t.productCode} remainingTrips`);
    }
  }
  return s;
}
