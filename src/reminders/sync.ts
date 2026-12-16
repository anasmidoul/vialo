/**
 * Keeps reminders in step with an account: from one snapshot (src/abonos/account.ts) it creates a
 * reminder for each dated support, title and fare profile the rules ask for, moves it when the date
 * changes (a recharge, a renewed profile), and cancels it when the date or the thing itself is gone.
 *
 * Rules it never breaks:
 * - It touches only reminders it made for this provider and account; the rider's own reminders are left alone.
 * - It never derives one date from another: a title's expiry is never taken from its support's.
 * - A title not yet used (pending initialization) has no expiry, so it gets no reminder.
 * - A reminder the rider cancelled is not created again (suppressed per subject and rule).
 */
import { AccountUnavailableError, validateSnapshot, type AccountProvider, type AccountSnapshot, type SourcedDate } from "../abonos/account.js";
import { describeSchedule, nextOccurrence, type Schedule } from "./schedule.js";
import type { Channel, ExpiryKind, ReminderStore } from "./store.js";
import { EXPIRY_LABEL } from "./text.js";

/** One kind of reminder to keep: e.g. every title, 3 days before it expires, at 09:00. */
export interface SyncRule {
  kind: ExpiryKind;
  daysBefore: number;
  time: string;
  channels: Channel[];
}

export const ruleKey = (r: SyncRule): string => `${r.daysBefore}d@${r.time}`;

export type SyncAction = "created" | "updated" | "unchanged" | "cancelled" | "skipped" | "suppressed";

export interface SyncOutcome {
  kind: ExpiryKind;
  label: string;
  rule: string;
  action: SyncAction;
  /** Why, for skipped and cancelled. */
  reason?: string;
  reminderId?: string;
  date?: string;
  previousDate?: string;
}

interface Target {
  kind: ExpiryKind;
  key: string;
  label: string;
  passName: string | null;
  date: SourcedDate | null;
  /** Why there is no date, when there is none. */
  noDate?: string;
}

/** Every dated thing in the snapshot a reminder could be about. Cancelled supports and spent or cancelled titles are absent: their reminders end. */
function targets(s: AccountSnapshot): Target[] {
  const base = `${s.provider}|${s.accountRef}`;
  const out: Target[] = [];
  const profiles = new Map<string, Target>();
  const addProfile = (p: AccountSnapshot["profiles"][number]) => {
    const key = `${base}|profile|${p.agencyId}|${p.code}`;
    if (!profiles.has(key)) profiles.set(key, { kind: "profile", key, label: p.name, passName: null, date: p.validUntil, ...(p.validUntil ? {} : { noDate: "the account gives this profile no end date" }) });
  };
  s.profiles.forEach(addProfile);
  for (const sup of s.supports) {
    if (sup.status === "cancelled") continue;
    sup.profiles.forEach(addProfile);
    out.push({ kind: "support", key: `${base}|support|${sup.id}`, label: sup.label, passName: null, date: sup.validUntil, ...(sup.validUntil ? {} : { noDate: "the account gives this support no expiry date" }) });
    for (const t of sup.titles) {
      if (t.state === "spent" || t.state === "cancelled") continue;
      const noDate =
        t.state === "pending-initialization"
          ? "not used yet: its validity starts at the first validation, so it has no expiry date yet"
          : t.validUntil
            ? undefined
            : "the account gives this title no expiry date";
      out.push({ kind: "title", key: `${base}|title|${sup.id}|${t.productCode}`, label: `${t.name} on ${sup.label}`, passName: t.name, date: t.state === "pending-initialization" ? null : t.validUntil, ...(noDate ? { noDate } : {}) });
    }
  }
  return [...out, ...profiles.values()];
}

const titleFor = (t: Target) => `${EXPIRY_LABEL[t.kind].charAt(0).toUpperCase()}${EXPIRY_LABEL[t.kind].slice(1)}: ${t.label}`;

/** Applies one validated snapshot to the store, all or nothing. Returns what happened to each subject and rule. */
export function syncAccountReminders(store: ReminderStore, snapshot: AccountSnapshot, rules: SyncRule[], timezone: string, now: number): SyncOutcome[] {
  return store.transaction(() => applySnapshot(store, snapshot, rules, timezone, now));
}

function applySnapshot(store: ReminderStore, snapshot: AccountSnapshot, rules: SyncRule[], timezone: string, now: number): SyncOutcome[] {
  const outcomes: SyncOutcome[] = [];
  const kept = new Set<string>();
  for (const t of targets(snapshot)) {
    for (const rule of rules.filter((r) => r.kind === t.kind)) {
      const rk = ruleKey(rule);
      const o = { kind: t.kind, label: t.label, rule: rk };
      const existing = store.findSynced(t.key, rk);
      if (store.isSuppressed(t.key, rk)) {
        outcomes.push({ ...o, action: "suppressed", reason: "the user cancelled this reminder" });
        continue;
      }
      if (!t.date) {
        // No date to remind about: an existing reminder must not keep firing on an old one.
        if (existing) store.delete(existing.id);
        outcomes.push({ ...o, action: existing ? "cancelled" : "skipped", reason: t.noDate! });
        continue;
      }
      const schedule: Schedule = { type: "before_date", date: t.date.date, daysBefore: rule.daysBefore, time: rule.time };
      const source = { provider: snapshot.provider, fixture: snapshot.fixture, accountRef: snapshot.accountRef, field: t.date.field, verifiedAt: snapshot.readAt, rule: rk };
      const fires = nextOccurrence(schedule, now, timezone) !== null;
      if (existing) {
        const previous = existing.schedule.type === "before_date" ? existing.schedule.date : undefined;
        if (JSON.stringify(existing.schedule) === JSON.stringify(schedule)) {
          kept.add(existing.id);
          store.setSource(existing.id, source, t.label, now);
          outcomes.push({ ...o, action: "unchanged", reminderId: existing.id, date: t.date.date });
        } else if (!fires) {
          store.delete(existing.id);
          outcomes.push({ ...o, action: "cancelled", reason: `the date changed to ${t.date.date}; ${describeSchedule(schedule)} is already past`, date: t.date.date, ...(previous ? { previousDate: previous } : {}) });
        } else {
          store.update(existing.id, { title: titleFor(t), passName: t.passName, schedule, channels: existing.channels }, now);
          store.setSource(existing.id, source, t.label, now);
          kept.add(existing.id);
          outcomes.push({ ...o, action: "updated", reminderId: existing.id, date: t.date.date, ...(previous ? { previousDate: previous } : {}) });
        }
        continue;
      }
      if (!fires) {
        outcomes.push({ ...o, action: "skipped", reason: `${describeSchedule(schedule)} is already past`, date: t.date.date });
        continue;
      }
      const { reminder } = store.create(
        { title: titleFor(t), passName: t.passName, schedule, timezone, dateSource: "verified-account", channels: rule.channels, subject: { kind: t.kind, label: t.label, key: t.key }, source },
        now,
      );
      kept.add(reminder.id);
      outcomes.push({ ...o, action: "created", reminderId: reminder.id, date: t.date.date });
    }
  }
  // What the account no longer has (a spent title, a cancelled support, a dropped rule): its reminders end.
  for (const r of store.listSynced(snapshot.provider, snapshot.accountRef)) {
    if (kept.has(r.id)) continue;
    store.delete(r.id);
    outcomes.push({ kind: r.subject!.kind, label: r.subject!.label, rule: r.source!.rule, action: "cancelled", reason: "no longer in the account (spent, cancelled or removed)", reminderId: r.id });
  }
  return outcomes;
}

/** Reads one linked account on a schedule and applies it; a failed read changes nothing. */
export class AccountReminderSync {
  lastRunAt: number | null = null;
  lastError: string | null = null;
  lastOutcomes: SyncOutcome[] = [];

  constructor(
    private readonly opts: {
      store: ReminderStore;
      provider: AccountProvider;
      accountRef: string;
      rules: SyncRule[];
      timezone: string;
      /** How often the account is read again (default 6 h). */
      intervalSeconds?: number;
    },
  ) {}

  due(now: number): boolean {
    return this.lastRunAt === null || now - this.lastRunAt >= (this.opts.intervalSeconds ?? 6 * 3600);
  }

  async run(now: number): Promise<SyncOutcome[]> {
    this.lastRunAt = now;
    const { provider, accountRef } = this.opts;
    try {
      const snapshot = validateSnapshot(await provider.read(accountRef, AbortSignal.timeout(20_000)), provider, accountRef);
      this.lastOutcomes = syncAccountReminders(this.opts.store, snapshot, this.opts.rules, this.opts.timezone, now);
      this.lastError = null;
      return this.lastOutcomes;
    } catch (e) {
      // Keep the reminders as they were: they still carry their last verified date and its time.
      this.lastError = e instanceof AccountUnavailableError ? e.message : `account read failed: ${e instanceof Error ? e.message : String(e)}`;
      throw e;
    }
  }
}
