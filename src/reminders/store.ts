/**
 * Reminders and their deliveries in one SQLite file, so they survive restarts. A delivery row is one
 * occurrence on one channel; its primary key (reminder, fire time, channel) is what stops the same
 * reminder from being sent twice, whatever the dispatcher does after a crash.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { nextOccurrence, type DateSource, type Schedule } from "./schedule.js";

export type Channel = "calendar" | "webhook";
/** Which date a reminder is about: a support's (card's) own expiry, a title's, or a fare profile's. They differ and are never derived from each other. */
export type ExpiryKind = "support" | "title" | "profile";
export type ReminderStatus = "active" | "completed";
export type DeliveryStatus = "pending" | "sending" | "delivered" | "failed" | "missed";

/** What a reminder is about. `key` is set only for reminders kept in step with an account (src/reminders/sync.ts). */
export interface ReminderSubject {
  kind: ExpiryKind;
  label: string;
  key: string | null;
}

/** Where an account-linked reminder's date came from. */
export interface ReminderSource {
  provider: string;
  /** Fictional data (tests, demos); never to be presented as a real account. */
  fixture: boolean;
  accountRef: string;
  /** The provider's field the date was read from, e.g. a title's end-of-validity field. */
  field: string;
  /** When the account was last read and this date confirmed (epoch s). */
  verifiedAt: number;
  /** The sync rule that made it, e.g. "3d@09:00". */
  rule: string;
}

export interface Reminder {
  id: string;
  title: string;
  passName: string | null;
  schedule: Schedule;
  timezone: string;
  dateSource: DateSource;
  channels: Channel[];
  status: ReminderStatus;
  createdAt: number;
  updatedAt: number;
  /** Occurrences up to this time (epoch s) have been handed to the dispatcher; later ones are still ahead. */
  cursor: number;
  calendarExportedAt: number | null;
  finishedAt: number | null;
  subject: ReminderSubject | null;
  source: ReminderSource | null;
}

export interface Delivery {
  reminderId: string;
  fireAt: number;
  channel: Channel;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: number;
  deliveredAt: number | null;
  lastError: string | null;
}

export interface NewReminder {
  title: string;
  passName: string | null;
  schedule: Schedule;
  timezone: string;
  dateSource: DateSource;
  channels: Channel[];
  subject?: ReminderSubject | null;
  source?: ReminderSource | null;
}

/** Waits before retry 1, 2, … (seconds); after the last one the delivery is "failed". */
export const RETRY_DELAYS_S = [60, 300, 1800, 7200, 21600];
/** A "sending" claim older than this belonged to a process that died mid-send: try again. */
export const STALE_CLAIM_S = 300;
export const MAX_ACTIVE_REMINDERS = 100;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  pass_name TEXT,
  schedule TEXT NOT NULL,
  timezone TEXT NOT NULL,
  date_source TEXT NOT NULL CHECK (date_source IN ('user-provided', 'verified-account')),
  channels TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'completed')),
  dedupe_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  cursor INTEGER NOT NULL,
  calendar_exported_at INTEGER,
  finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS deliveries (
  reminder_id TEXT NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
  fire_at INTEGER NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'delivered', 'failed', 'missed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  claimed_at INTEGER,
  delivered_at INTEGER,
  last_error TEXT,
  PRIMARY KEY (reminder_id, fire_at, channel)
);
CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS sync_suppressions (
  subject_key TEXT NOT NULL,
  rule TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (subject_key, rule)
);
`;

/** Columns added after the first version; added in place to an older file (ALTER TABLE ADD COLUMN keeps the rows). */
const ADDED_COLUMNS: Array<[string, string]> = [
  ["subject_kind", "TEXT CHECK (subject_kind IN ('support', 'title', 'profile'))"],
  ["subject_label", "TEXT"],
  ["subject_key", "TEXT"],
  ["source_provider", "TEXT"],
  ["source_fixture", "INTEGER"],
  ["source_account", "TEXT"],
  ["source_field", "TEXT"],
  ["verified_at", "INTEGER"],
  ["sync_rule", "TEXT"],
];

const INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS reminders_active_dedupe ON reminders(dedupe_key) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS reminders_synced ON reminders(subject_key, sync_rule) WHERE subject_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS reminders_account ON reminders(source_provider, source_account) WHERE subject_key IS NOT NULL;
`;

interface ReminderRow {
  id: string;
  title: string;
  pass_name: string | null;
  schedule: string;
  timezone: string;
  date_source: DateSource;
  channels: string;
  status: ReminderStatus;
  created_at: number;
  updated_at: number;
  cursor: number;
  calendar_exported_at: number | null;
  finished_at: number | null;
  subject_kind: ExpiryKind | null;
  subject_label: string | null;
  subject_key: string | null;
  source_provider: string | null;
  source_fixture: number | null;
  source_account: string | null;
  source_field: string | null;
  verified_at: number | null;
  sync_rule: string | null;
}

interface DeliveryRow {
  reminder_id: string;
  fire_at: number;
  channel: Channel;
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: number;
  delivered_at: number | null;
  last_error: string | null;
}

const toReminder = (r: ReminderRow): Reminder => ({
  id: r.id,
  title: r.title,
  passName: r.pass_name,
  schedule: JSON.parse(r.schedule) as Schedule,
  timezone: r.timezone,
  dateSource: r.date_source,
  channels: JSON.parse(r.channels) as Channel[],
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  cursor: r.cursor,
  calendarExportedAt: r.calendar_exported_at,
  finishedAt: r.finished_at,
  subject: r.subject_kind ? { kind: r.subject_kind, label: r.subject_label ?? "", key: r.subject_key } : null,
  source:
    r.source_provider && r.source_field && r.verified_at !== null
      ? { provider: r.source_provider, fixture: r.source_fixture === 1, accountRef: r.source_account ?? "", field: r.source_field, verifiedAt: r.verified_at, rule: r.sync_rule ?? "" }
      : null,
});

const toDelivery = (d: DeliveryRow): Delivery => ({
  reminderId: d.reminder_id,
  fireAt: d.fire_at,
  channel: d.channel,
  status: d.status,
  attempts: d.attempts,
  nextAttemptAt: d.next_attempt_at,
  deliveredAt: d.delivered_at,
  lastError: d.last_error,
});

/** Same title (case and spacing aside) and same schedule: the same reminder. */
function dedupeKey(title: string, schedule: Schedule): string {
  return createHash("sha256").update(`${title.trim().toLowerCase().replace(/\s+/g, " ")}\n${JSON.stringify(schedule)}`).digest("hex");
}

export class ReminderStore {
  private readonly db: Database.Database;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
    const have = new Set((this.db.prepare("PRAGMA table_info(reminders)").all() as Array<{ name: string }>).map((c) => c.name));
    for (const [name, type] of ADDED_COLUMNS) if (!have.has(name)) this.db.exec(`ALTER TABLE reminders ADD COLUMN ${name} ${type}`);
    this.db.exec(INDEXES);
  }

  /** Runs fn atomically: if it throws, none of its writes are kept. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  close(): void {
    this.db.close();
  }

  activeCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE status = 'active'").get() as { n: number }).n;
  }

  /** Creates the reminder, or returns the active one with the same title and schedule (duplicate: true). */
  create(input: NewReminder, now: number): { reminder: Reminder; duplicate: boolean } {
    const subject = input.subject ?? null;
    const source = input.source ?? null;
    // Linked to an account (subject key) exactly when the date was verified there (source): nothing else can pose as either.
    if ((source === null) !== (input.dateSource === "user-provided") || (source !== null) !== !!subject?.key) {
      throw new Error("an account-verified reminder needs a source and a subject key, and a user-provided one has neither");
    }
    // Account-linked reminders are identified by what they are about, so a renamed title does not duplicate them.
    const key = subject?.key && source ? `sync\n${subject.key}\n${source.rule}` : dedupeKey(input.title, input.schedule);
    const existing = this.db.prepare("SELECT * FROM reminders WHERE dedupe_key = ? AND status = 'active'").get(key) as ReminderRow | undefined;
    if (existing) return { reminder: toReminder(existing), duplicate: true };
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO reminders (id, title, pass_name, schedule, timezone, date_source, channels, status, dedupe_key, created_at, updated_at, cursor,
           subject_kind, subject_label, subject_key, source_provider, source_fixture, source_account, source_field, verified_at, sync_rule)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, input.title, input.passName, JSON.stringify(input.schedule), input.timezone, input.dateSource, JSON.stringify(input.channels), key, now, now, now,
        subject?.kind ?? null, subject?.label ?? null, subject?.key ?? null,
        source?.provider ?? null, source ? +source.fixture : null, source?.accountRef ?? null, source?.field ?? null, source?.verifiedAt ?? null, source?.rule ?? null,
      );
    return { reminder: this.get(id)!, duplicate: false };
  }

  /** The account-linked reminder for this subject and rule, whatever its status. */
  findSynced(subjectKey: string, rule: string): Reminder | null {
    const r = this.db.prepare("SELECT * FROM reminders WHERE subject_key = ? AND sync_rule = ?").get(subjectKey, rule) as ReminderRow | undefined;
    return r ? toReminder(r) : null;
  }

  /** Every account-linked reminder of one account, whatever its status. */
  listSynced(provider: string, accountRef: string): Reminder[] {
    return (this.db.prepare("SELECT * FROM reminders WHERE subject_key IS NOT NULL AND source_provider = ? AND source_account = ?").all(provider, accountRef) as ReminderRow[]).map(toReminder);
  }

  /** Records a fresh read of the same date (and the field it came from). */
  setSource(id: string, source: ReminderSource, label: string, now: number): void {
    this.db
      .prepare("UPDATE reminders SET source_field = ?, verified_at = ?, source_fixture = ?, subject_label = ?, updated_at = ? WHERE id = ?")
      .run(source.field, source.verifiedAt, +source.fixture, label, now, id);
  }

  /** The rider cancelled an account-linked reminder: refreshing the account must not bring it back. */
  suppress(subjectKey: string, rule: string, now: number): void {
    this.db.prepare("INSERT OR IGNORE INTO sync_suppressions (subject_key, rule, created_at) VALUES (?, ?, ?)").run(subjectKey, rule, now);
  }

  isSuppressed(subjectKey: string, rule: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sync_suppressions WHERE subject_key = ? AND rule = ?").get(subjectKey, rule);
  }

  get(id: string): Reminder | null {
    const r = this.db.prepare("SELECT * FROM reminders WHERE id = ?").get(id) as ReminderRow | undefined;
    return r ? toReminder(r) : null;
  }

  list(includeFinished: boolean): Reminder[] {
    const rows = this.db.prepare(`SELECT * FROM reminders ${includeFinished ? "" : "WHERE status = 'active'"} ORDER BY created_at`).all() as ReminderRow[];
    return rows.map(toReminder);
  }

  /**
   * Replaces the editable fields. A new schedule starts counting from now (past occurrences of it are
   * not sent) and drops deliveries of the old schedule that were not sent yet.
   */
  update(id: string, next: Pick<Reminder, "title" | "passName" | "schedule" | "channels">, now: number): Reminder | "duplicate" | null {
    const current = this.get(id);
    if (!current) return null;
    const key = current.subject?.key && current.source ? `sync\n${current.subject.key}\n${current.source.rule}` : dedupeKey(next.title, next.schedule);
    const clash = this.db.prepare("SELECT id FROM reminders WHERE dedupe_key = ? AND status = 'active' AND id <> ?").get(key, id);
    if (clash) return "duplicate";
    const scheduleChanged = JSON.stringify(current.schedule) !== JSON.stringify(next.schedule);
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE reminders SET title = ?, pass_name = ?, schedule = ?, channels = ?, dedupe_key = ?, updated_at = ?,
             cursor = CASE WHEN ? THEN ? ELSE cursor END,
             status = CASE WHEN ? THEN 'active' ELSE status END,
             finished_at = CASE WHEN ? THEN NULL ELSE finished_at END,
             calendar_exported_at = CASE WHEN ? THEN NULL ELSE calendar_exported_at END
           WHERE id = ?`,
        )
        .run(next.title, next.passName, JSON.stringify(next.schedule), JSON.stringify(next.channels), key, now, +scheduleChanged, now, +scheduleChanged, +scheduleChanged, +scheduleChanged, id);
      if (scheduleChanged) this.db.prepare("DELETE FROM deliveries WHERE reminder_id = ? AND status = 'pending'").run(id);
    })();
    return this.get(id);
  }

  /** Deletes the reminder and its delivery history. */
  delete(id: string): boolean {
    return this.db.prepare("DELETE FROM reminders WHERE id = ?").run(id).changes > 0;
  }

  markCalendarExported(ids: string[], now: number): void {
    const stmt = this.db.prepare("UPDATE reminders SET calendar_exported_at = ? WHERE id = ?");
    this.db.transaction(() => ids.forEach((id) => stmt.run(now, id)))();
  }

  /**
   * Turns every occurrence that has come due into a delivery row for each sending channel ("missed"
   * when it is older than the grace period: the server was not running then), moves each cursor
   * forward, and marks reminders that will never fire again as completed. Returns the rows created.
   */
  advance(now: number, graceSeconds: number, sendingChannels: Channel[]): number {
    let created = 0;
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO deliveries (reminder_id, fire_at, channel, status, next_attempt_at) VALUES (?, ?, ?, ?, ?)",
    );
    const save = this.db.prepare("UPDATE reminders SET cursor = ?, status = ?, finished_at = ? WHERE id = ?");
    this.db.transaction(() => {
      for (const r of this.list(false)) {
        let cursor = r.cursor;
        for (let i = 0; i < 50; i++) {
          const at = nextOccurrence(r.schedule, cursor, r.timezone);
          if (at === null || at > now) break;
          for (const ch of r.channels.filter((c) => sendingChannels.includes(c))) {
            created += insert.run(r.id, at, ch, now - at > graceSeconds ? "missed" : "pending", now).changes;
          }
          cursor = at;
        }
        const done = nextOccurrence(r.schedule, cursor, r.timezone) === null;
        if (cursor !== r.cursor || done) save.run(cursor, done ? "completed" : "active", done ? now : null, r.id);
      }
    })();
    return created;
  }

  /** Claims up to `limit` due deliveries for sending (status "sending"); stale claims are released first. */
  claimDue(now: number, limit: number): Array<Delivery & { reminder: Reminder }> {
    return this.db.transaction(() => {
      this.db.prepare("UPDATE deliveries SET status = 'pending', claimed_at = NULL WHERE status = 'sending' AND claimed_at < ?").run(now - STALE_CLAIM_S);
      const rows = this.db
        .prepare("SELECT * FROM deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY fire_at LIMIT ?")
        .all(now, limit) as DeliveryRow[];
      const claim = this.db.prepare("UPDATE deliveries SET status = 'sending', claimed_at = ? WHERE reminder_id = ? AND fire_at = ? AND channel = ? AND status = 'pending'");
      return rows
        .filter((d) => claim.run(now, d.reminder_id, d.fire_at, d.channel).changes === 1)
        .map((d) => ({ ...toDelivery({ ...d, status: "sending" }), reminder: this.get(d.reminder_id)! }));
    })();
  }

  /** The receiver accepted it. */
  markDelivered(d: Pick<Delivery, "reminderId" | "fireAt" | "channel">, now: number): void {
    this.db
      .prepare("UPDATE deliveries SET status = 'delivered', delivered_at = ?, attempts = attempts + 1, last_error = NULL, claimed_at = NULL WHERE reminder_id = ? AND fire_at = ? AND channel = ?")
      .run(now, d.reminderId, d.fireAt, d.channel);
  }

  /** The attempt failed: schedule the next retry, or give up after the last one. */
  markAttemptFailed(d: Pick<Delivery, "reminderId" | "fireAt" | "channel" | "attempts">, error: string, now: number): DeliveryStatus {
    const attempts = d.attempts + 1;
    const delay = RETRY_DELAYS_S[attempts - 1];
    const status: DeliveryStatus = delay === undefined ? "failed" : "pending";
    this.db
      .prepare("UPDATE deliveries SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, claimed_at = NULL WHERE reminder_id = ? AND fire_at = ? AND channel = ?")
      .run(status, attempts, now + (delay ?? 0), error.slice(0, 300), d.reminderId, d.fireAt, d.channel);
    return status;
  }

  deliveries(reminderId: string): Delivery[] {
    return (this.db.prepare("SELECT * FROM deliveries WHERE reminder_id = ? ORDER BY fire_at DESC, channel").all(reminderId) as DeliveryRow[]).map(toDelivery);
  }

  /** Forgets completed reminders and settled deliveries older than the retention period. */
  purge(now: number, retentionSeconds: number): void {
    const before = now - retentionSeconds;
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM reminders WHERE status = 'completed' AND finished_at < ?").run(before);
      this.db.prepare("DELETE FROM deliveries WHERE status IN ('delivered', 'failed', 'missed') AND fire_at < ?").run(before);
    })();
  }
}
