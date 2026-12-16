/**
 * Sends due reminders to the webhook the server's operator configured. Runs inside a long-lived Vialo
 * process (stdio while the MCP client keeps it open, or the self-hosted HTTP server); nothing runs
 * while no process does, and occurrences found late are sent late (marked) or, past the grace period,
 * recorded as missed. Delivery is at-least-once: each POST carries an Idempotency-Key so a receiver can
 * drop the rare repeat after a crash between its 2xx and our bookkeeping.
 */
import { formatLocal } from "./schedule.js";
import type { Channel, Delivery, Reminder, ReminderStore } from "./store.js";
import type { AccountReminderSync } from "./sync.js";
import { sourceSentence } from "./text.js";

export interface WebhookConfig {
  url: string;
  /** Sent as `Authorization: Bearer <token>` when set. */
  token: string | null;
  /** json: a JSON object; text: the message as plain text with a Title header (ntfy-style receivers). */
  format: "json" | "text";
}

export interface DispatcherOptions {
  store: ReminderStore;
  webhook: WebhookConfig | null;
  graceSeconds: number;
  retentionSeconds: number;
  now?: () => number;
  fetch?: typeof fetch;
  intervalMs?: number;
  log?: (line: string) => void;
  /** A linked account to re-read on its own interval before each pass (none exists outside tests until an authorised provider does). */
  accountSync?: AccountReminderSync | null;
}

const SEND_TIMEOUT_MS = 10_000;

/** What the user sees when the reminder arrives. */
export function messageFor(r: Reminder, fireAt: number, late: boolean): { title: string; message: string } {
  return {
    title: r.title,
    message: `${late ? "(Sent late: Vialo was not running at the planned time.) " : ""}${r.title}${r.passName && !r.title.includes(r.passName) ? ` (${r.passName})` : ""}. Planned for ${formatLocal(fireAt, r.timezone)}. ${sourceSentence(r, "you")}`,
  };
}

export class ReminderDispatcher {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: DispatcherOptions) {
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
    this.fetch = opts.fetch ?? globalThis.fetch;
  }

  /** The channels this process actually sends on (the calendar is delivered by the user's calendar app). */
  get sendingChannels(): Channel[] {
    return this.opts.webhook ? ["webhook"] : [];
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.opts.intervalMs ?? 30_000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** One pass: record due occurrences, send what is due, forget old history. Never two passes at once. */
  tick(): Promise<void> {
    this.running ??= this.pass()
      .catch((e: unknown) => this.opts.log?.(`[transit-mcp] reminders: dispatch pass failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async pass(): Promise<void> {
    const { store, accountSync } = this.opts;
    if (accountSync?.due(this.now())) {
      // A failed read leaves the reminders as they were; it is logged, never fatal.
      await accountSync.run(this.now()).catch((e: unknown) => this.opts.log?.(`[transit-mcp] reminders: account refresh failed: ${e instanceof Error ? e.message : String(e)}`));
    }
    store.advance(this.now(), this.opts.graceSeconds, this.sendingChannels);
    if (this.opts.webhook) {
      for (const d of store.claimDue(this.now(), 20)) await this.send(d);
    }
    store.purge(this.now(), this.opts.retentionSeconds);
  }

  private async send(d: Delivery & { reminder: Reminder }): Promise<void> {
    const hook = this.opts.webhook!;
    const late = this.now() - d.fireAt > 300;
    const { title, message } = messageFor(d.reminder, d.fireAt, late);
    const headers: Record<string, string> = { "Idempotency-Key": `${d.reminderId}:${d.fireAt}` };
    if (hook.token) headers.Authorization = `Bearer ${hook.token}`;
    let body: string;
    if (hook.format === "text") {
      headers["Content-Type"] = "text/plain; charset=utf-8";
      // HTTP header values must be Latin-1; RFC 2047 keeps accents intact for receivers that decode it (ntfy does).
      headers.Title = /^[\x20-\x7e]*$/.test(title) ? title : `=?UTF-8?B?${Buffer.from(title).toString("base64")}?=`;
      body = message;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({
        type: "vialo.reminder",
        reminderId: d.reminderId,
        title,
        message,
        passName: d.reminder.passName,
        plannedFor: new Date(d.fireAt * 1000).toISOString(),
        timezone: d.reminder.timezone,
        late,
        dateSource: d.reminder.dateSource,
        expiryOf: d.reminder.subject?.kind ?? null,
        sourceField: d.reminder.source?.field ?? null,
        verifiedAt: d.reminder.source ? new Date(d.reminder.source.verifiedAt * 1000).toISOString() : null,
        fixture: d.reminder.source?.fixture ?? false,
      });
    }
    try {
      // No redirects: the operator configured this exact URL.
      const res = await this.fetch(hook.url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
      if (res.ok) {
        this.opts.store.markDelivered(d, this.now());
        return;
      }
      this.fail(d, `HTTP ${res.status}`);
    } catch (e) {
      this.fail(d, e instanceof Error ? e.message : String(e));
    }
  }

  private fail(d: Delivery, error: string): void {
    const status = this.opts.store.markAttemptFailed(d, error, this.now());
    this.opts.log?.(`[transit-mcp] reminders: webhook delivery ${status === "failed" ? "gave up" : "will retry"} (${error})`);
  }
}
