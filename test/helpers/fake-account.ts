/**
 * A FICTIONAL account provider for tests. Every snapshot says `fixture: true`; the serials, codes and
 * dates are invented and belong to no real card or person. The shape (a card support with its own expiry,
 * time-based and trip-based titles, a title not used yet, a fare profile with its own end date) follows
 * what a transport-card account holds, so the sync can be tested on realistic cases without one.
 */
import type { AccountProfile, AccountProvider, AccountSnapshot, AccountSupport, AccountTitle } from "../../src/abonos/account.js";

export const FAKE_PROVIDER = "fake-account";
export const FAKE_ACCOUNT = "fictional-rider-1";

/** Field names as the fake provider reports them (invented, not a real API's). */
export const FIELD = {
  support: "support.validUntil",
  title: "title.latestRecharge.validUntil",
  profile: "profile.validUntil",
} as const;

const d = (date: string, field: string) => ({ date, field });

export const fakeTitle = (over: Partial<AccountTitle> & Pick<AccountTitle, "productCode" | "name">): AccountTitle => ({
  state: "in-use",
  validFrom: null,
  validUntil: null,
  remainingTrips: null,
  ...over,
});

export const largeFamily = (until: string | null): AccountProfile => ({
  agencyId: "FAKE-AGENCY",
  code: "FN-GENERAL",
  name: "Large-family discount (fictional)",
  validFrom: d("2025-03-01", "profile.validFrom"),
  validUntil: until ? d(until, FIELD.profile) : null,
});

/** One card with a monthly pass in use, a 10-trip title, a youth pass not used yet, and a profile. */
export function baseSupports(): AccountSupport[] {
  return [
    {
      id: "FICTIONAL-SUPPORT-0001",
      label: "card ending 0001",
      kind: "card",
      status: "active",
      validUntil: d("2031-06-30", FIELD.support),
      titles: [
        fakeTitle({ productCode: "FAKE-USUAL-1Z", name: "T-usual", validFrom: d("2026-12-31", "title.latestRecharge.validFrom"), validUntil: d("2027-01-30", FIELD.title) }),
        // Trip-based: trips left, no end date. Its expiry must not be taken from the card's.
        fakeTitle({ productCode: "FAKE-CASUAL-1Z", name: "T-casual", remainingTrips: 4 }),
        // Loaded, never validated: its validity starts at the first use, so there is no expiry yet.
        fakeTitle({ productCode: "FAKE-JOVE-1Z", name: "T-jove", state: "pending-initialization" }),
      ],
      profiles: [largeFamily("2027-02-28")],
    },
  ];
}

export class FakeAccountProvider implements AccountProvider {
  readonly id = FAKE_PROVIDER;
  readonly fixture = true;
  supports: AccountSupport[] = baseSupports();
  profiles: AccountProfile[] = [];
  /** Set to make the next read fail (expired consent, upstream down). */
  failWith: Error | null = null;
  /** Edits the next snapshot after it is built, to send something a real provider should not. */
  tamper: ((s: AccountSnapshot) => void) | null = null;
  reads = 0;

  constructor(private readonly clock: () => number) {}

  title(code: string): AccountTitle {
    const t = this.supports.flatMap((s) => s.titles).find((x) => x.productCode === code);
    if (!t) throw new Error(`no fake title ${code}`);
    return t;
  }

  async read(accountRef: string): Promise<AccountSnapshot> {
    this.reads++;
    if (this.failWith) throw this.failWith;
    const s: AccountSnapshot = structuredClone({ provider: this.id, fixture: true, accountRef, readAt: this.clock(), supports: this.supports, profiles: this.profiles });
    this.tamper?.(s);
    return s;
  }
}
