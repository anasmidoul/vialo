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
export type ReminderStatus = "active" | "completed";
export type DeliveryStatus = "pending" | "sending" | "delivered" | "failed" | "missed";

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
CREATE UNIQUE INDEX IF NOT EXISTS reminders_active_dedupe ON reminders(dedupe_key) WHERE status = 'active';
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
  }

  close(): void {
    this.db.close();
  }

  activeCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE status = 'active'").get() as { n: number }).n;
  }

  /** Creates the reminder, or returns the active one with the same title and schedule (duplicate: true). */
  create(input: NewReminder, now: number): { reminder: Reminder; duplicate: boolean } {
    const key = dedupeKey(input.title, input.schedule);
    const existing = this.db.prepare("SELECT * FROM reminders WHERE dedupe_key = ? AND status = 'active'").get(key) as ReminderRow | undefined;
    if (existing) return { reminder: toReminder(existing), duplicate: true };
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO reminders (id, title, pass_name, schedule, timezone, date_source, channels, status, dedupe_key, created_at, updated_at, cursor)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      )
      .run(id, input.title, input.passName, JSON.stringify(input.schedule), input.timezone, input.dateSource, JSON.stringify(input.channels), key, now, now, now);
    return { reminder: this.get(id)!, duplicate: false };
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
    const key = dedupeKey(next.title, next.schedule);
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
