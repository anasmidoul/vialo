/**
 * Reminders are off unless the operator names a database file (TRANSIT_MCP_REMINDERS_DB). They are one
 * person's data, so they run only where the server has one owner: a local stdio process, or a
 * long-running HTTP server behind its bearer token. A stateless deployment (Vercel) has no lasting disk
 * and no process to send from, so it never gets them, whatever its environment says.
 *
 * Env: TRANSIT_MCP_REMINDERS_DB (SQLite file; enables reminders),
 *      TRANSIT_MCP_REMINDERS_WEBHOOK_URL (https://…, or http://localhost…; enables the webhook channel),
 *      TRANSIT_MCP_REMINDERS_WEBHOOK_TOKEN (optional bearer token sent to it),
 *      TRANSIT_MCP_REMINDERS_WEBHOOK_FORMAT (json, the default, or text for ntfy-style receivers),
 *      TRANSIT_MCP_REMINDERS_GRACE_HOURS (default 24: how late a reminder may still be sent),
 *      TRANSIT_MCP_REMINDERS_RETENTION_DAYS (default 30: how long finished reminders and delivery history are kept).
 */
import { dirname, join, resolve } from "node:path";
import { ConfigError } from "../remote/config.js";
import { ReminderDispatcher, type WebhookConfig } from "./dispatcher.js";
import { ReminderStore } from "./store.js";

export interface RemindersRuntime {
  store: ReminderStore;
  dispatcher: ReminderDispatcher;
  webhookConfigured: boolean;
  timezone: string;
  /** Where calendar files are written for the user to open (stdio only: on a remote server the path means nothing to them). */
  calendarDir: string | null;
  now: () => number;
}

export type ServerMode = "stdio" | "http" | "http-stateless";

function webhookFromEnv(env: NodeJS.ProcessEnv): WebhookConfig | null {
  const raw = env.TRANSIT_MCP_REMINDERS_WEBHOOK_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("TRANSIT_MCP_REMINDERS_WEBHOOK_URL is not a URL");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new ConfigError("TRANSIT_MCP_REMINDERS_WEBHOOK_URL must use https (plain http only for localhost)");
  }
  if (url.username || url.password) throw new ConfigError("TRANSIT_MCP_REMINDERS_WEBHOOK_URL must not carry credentials; use TRANSIT_MCP_REMINDERS_WEBHOOK_TOKEN");
  const format = env.TRANSIT_MCP_REMINDERS_WEBHOOK_FORMAT?.trim() || "json";
  if (format !== "json" && format !== "text") throw new ConfigError('TRANSIT_MCP_REMINDERS_WEBHOOK_FORMAT must be "json" or "text"');
  return { url: url.toString(), token: env.TRANSIT_MCP_REMINDERS_WEBHOOK_TOKEN?.trim() || null, format };
}

function hours(env: NodeJS.ProcessEnv, name: string, def: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new ConfigError(`${name} must be an integer from 0 to ${max}`);
  return n;
}

/**
 * The reminders runtime for this process, or null when reminders are off here; `note` says why for the
 * startup log. Throws ConfigError on a bad setting.
 */
export function remindersFromEnv(
  env: NodeJS.ProcessEnv,
  opts: { mode: ServerMode; timezone: string; authToken?: string | null; now?: () => number; fetch?: typeof fetch },
): { runtime: RemindersRuntime | null; note: string | null } {
  const file = env.TRANSIT_MCP_REMINDERS_DB?.trim();
  if (!file) return { runtime: null, note: null };
  if (opts.mode === "http-stateless") return { runtime: null, note: "reminders are off: a stateless deployment has no lasting storage or process to send them from" };
  if (opts.mode === "http" && !opts.authToken) {
    return { runtime: null, note: "reminders are off: over HTTP they need TRANSIT_MCP_HTTP_AUTH_TOKEN, so that only their owner can read and change them" };
  }
  const webhook = webhookFromEnv(env);
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const path = resolve(file);
  const store = new ReminderStore(path);
  const dispatcher = new ReminderDispatcher({
    store,
    webhook,
    graceSeconds: hours(env, "TRANSIT_MCP_REMINDERS_GRACE_HOURS", 24, 24 * 30) * 3600,
    retentionSeconds: hours(env, "TRANSIT_MCP_REMINDERS_RETENTION_DAYS", 30, 3650) * 86_400,
    now,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    log: (line) => console.error(line),
  });
  return {
    runtime: { store, dispatcher, webhookConfigured: !!webhook, timezone: opts.timezone, calendarDir: opts.mode === "stdio" ? join(dirname(path), "calendar") : null, now },
    note: `reminders on (${path}; channels: calendar${webhook ? ", webhook" : ""})`,
  };
}
