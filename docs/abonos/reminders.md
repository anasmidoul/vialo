# Abonos reminders

Reminders such as "notify me 3 days before my T-usual expires", created and managed in a conversation. This is the first piece of Abonos that runs. It needs nothing from ATM or TMB, because the dates come from the user.

**Status: built, off by default, not deployed.** The public server (mcp.vialoo.es on Vercel) does not offer these tools and cannot: see [Where reminders run](#where-reminders-run).

## What the user can do

| Say | Tool | Fields it fills |
|---|---|---|
| "Avísame 3 días antes de que caduque mi T-usual, el 18 de enero" | `reminder_create` | `type: before_date`, `date: 2027-01-18`, `days_before: 3` |
| "Recuérdame el 2 de febrero a las 8 que recargue la T-casual" | `reminder_create` | `type: once`, `date`, `time: 08:00` |
| "Cada día 28, recuérdame comprar la T-usual del mes" | `reminder_create` | `type: recurring`, `repeat: monthly`, `day_of_month: 28` |
| "¿Qué recordatorios tengo?" | `reminder_list` | |
| "Cámbialo a la víspera, a las 20:00" | `reminder_update` | `days_before: 1`, `time: 20:00` |
| "Quita ese recordatorio" | `reminder_cancel` | |
| "Ponlo en mi calendario" | `reminder_calendar` | |

The assistant turns the user's words into these fields. The server checks them, computes the next time, and replies with it ("next Fri 15 Jan 2027, 09:00 (Europe/Madrid)"), so the user can catch a wrong date before it matters.

- Times are wall-clock times in the region's time zone (Europe/Madrid). 09:00 stays 09:00 across DST changes.
- A monthly reminder on day 29, 30 or 31 fires on the last day of shorter months.
- A time already past is refused, and the assistant is told to offer a later one. "3 days before" an expiry two days away is past, for example.
- The same title and schedule again returns the existing reminder (`duplicate: true`), not a second one.
- At most 100 active reminders.

## Dates: user-provided, never verified

Vialo cannot read T-mobilitat accounts (see [the read-only connection research](../research/t-mobilitat-read-only-connection.md)). So every date is the user's own:

- Each reminder stores `dateSource`. Every reminder today is `"user-provided"`, and every answer, calendar event and notification says the date was not checked against the user's account.
- `"verified-account"` is reserved for dates read through an official connection. Only server code could set it, never a tool argument, and no such connection exists.
- The server instructions tell the assistant to ask for the expiry date and never to guess or compute one.
- Card, account and document numbers are not needed. A title or pass name containing a run of 12 or more digits is refused.

## Delivery channels

MCP cannot reach a user after a conversation ends. A server answers requests; it has no way to start a conversation or push a message to a chat client. Every reminder therefore needs a channel outside MCP.

| Channel | Works today? | What delivers it | What Vialo can confirm |
|---|---|---|---|
| **Calendar file** (`reminder_calendar`) | Yes, with every server mode, no infrastructure | The user's calendar app (Google, Apple, Outlook…), from an `.ics` file with an alarm | Only that the file was generated (`calendarExportedAt`). Never that it was imported or that the alarm went off |
| **Webhook** | Yes, where a Vialo process keeps running (below) and the operator set a URL | Vialo POSTs to the URL when due; the receiver shows it (e.g. ntfy, Home Assistant, a chat webhook) | That the receiver answered 2xx (`status: delivered`, `deliveredAt`). Not that the person saw it |
| Email | No | Needs an SMTP account or an email provider, plus a verified address per user | |
| Web push | No | Needs a website with a service worker, VAPID keys, stored push subscriptions, and a server that sends | |
| Mobile push | No | Needs a Vialo app (APNs / FCM) | |
| MCP notification | No | Not possible: no session exists after the conversation | |

The tools never say "sent" or "delivered" for anything else:

- A new reminder reads "nothing sent yet".
- A calendar reminder reads "not in any calendar yet" until the file is exported, then "Vialo cannot confirm it was added".
- A webhook delivery reads "accepted by the receiver" only after a 2xx response.

### The calendar file

- A one-off reminder is written as an exact UTC instant.
- A repeating one is written in floating local time with an `RRULE`. Calendar apps read it in the device's own zone, so it follows DST.
- Every event has a `VALARM` at its start, and its UID is the reminder id. Re-importing after `reminder_update` updates the event in most calendar apps.
- On a local (stdio) server the file is also saved next to the database, in `calendar/`, so the user can open it. Over HTTP it is returned in `structuredContent.ics` only.

### The webhook

- The server's operator configures the URL with `TRANSIT_MCP_REMINDERS_WEBHOOK_URL`, never a tool argument. The assistant cannot be talked into sending data to an arbitrary address.
- The URL must use https; plain http is accepted only for localhost. Credentials inside the URL are refused, and redirects are not followed.
- Every POST carries `Idempotency-Key: <reminder id>:<planned time>`, plus `Authorization: Bearer …` when `TRANSIT_MCP_REMINDERS_WEBHOOK_TOKEN` is set.
- Format `json` (the default) sends `{type: "vialo.reminder", reminderId, title, message, passName, plannedFor, timezone, late, dateSource}`.
- Format `text` sends the message as a plain-text body with a `Title` header. That is what [ntfy](https://ntfy.sh) expects: point the URL at `https://ntfy.sh/<a long random topic>` (or your own ntfy server) and install its app to get phone notifications.
  - ntfy.sh topics are public to anyone who knows the name. Use a long random topic or self-host.
  - The message holds only the reminder's title, pass name and planned time.

Delivery rules:

| Case | What happens |
|---|---|
| A due occurrence | One delivery row per occurrence and channel. Its key (reminder, time, channel) makes a second send impossible |
| Receiver fails (HTTP error, timeout, refused connection) | Retried after 1 min, 5 min, 30 min, 2 h and 6 h, then `failed` with the last error. `reminder_list` shows it |
| Process died mid-send | The claim is released after 5 minutes and the delivery is tried again. This is the only case where a receiver can get the same reminder twice; the idempotency key lets it drop the repeat |
| Vialo was not running at the planned time, found late within the grace period (24 h by default) | Sent, marked `late: true` ("Sent late: Vialo was not running at the planned time") |
| Found later than the grace period | Recorded as `missed`, not sent |

## Where reminders run

Reminders are one person's data. They also need storage that lasts and a process that is running when a reminder comes due. So:

| Server mode | Reminders | Why |
|---|---|---|
| Local stdio (Claude Desktop, Claude Code…) | **Yes**, when `TRANSIT_MCP_REMINDERS_DB` is set | One user, a file on their disk. Webhook deliveries go out while the client keeps the server running. The calendar channel works even when it is not running |
| Self-hosted HTTP (`transit-mcp-http`, Docker), stateful | **Yes**, only with `TRANSIT_MCP_HTTP_AUTH_TOKEN` set | The token makes it one owner's server. Without it, anyone reaching the server could read or change the reminders, so they stay off and the startup log says why |
| Vercel (stateless), production today | **Never** | No lasting disk and no process between requests. The setting is ignored with a log line, and the 10 public tools are unchanged |

Multi-user reminders on the public server would need user accounts (MCP OAuth) and a hosted database, plus a scheduler and an email or push service for delivery. That is new infrastructure and new personal data; it is not built.

## Privacy and consent

- **Off by default.** Nothing is stored unless the operator names a database file.
- **Consent.** A reminder exists only because the user asked for it. It goes out only on the channels it lists, which the user chooses (default: the webhook when configured, else the calendar).
- **Minimal data.** Title, optional pass name, schedule, channels and delivery history. No account data, card numbers or credentials. The webhook message carries only the title, pass name and time.
- **Deletion.** `reminder_cancel` deletes the reminder and its delivery history. A copy in the user's calendar app must be deleted there, and the tool says so.
- **Retention.** Finished reminders and settled deliveries are deleted after 30 days (`TRANSIT_MCP_REMINDERS_RETENTION_DAYS`).
- **Logs.** Only delivery errors are logged, without reminder text.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `TRANSIT_MCP_REMINDERS_DB` | unset (off) | SQLite file for reminders; setting it turns them on (stdio, or HTTP with a bearer token) |
| `TRANSIT_MCP_REMINDERS_WEBHOOK_URL` | unset | https URL, or http on localhost, that receives due reminders |
| `TRANSIT_MCP_REMINDERS_WEBHOOK_TOKEN` | unset | Sent as `Authorization: Bearer …` |
| `TRANSIT_MCP_REMINDERS_WEBHOOK_FORMAT` | `json` | `json` or `text` (ntfy-style) |
| `TRANSIT_MCP_REMINDERS_GRACE_HOURS` | 24 | How late a reminder may still be sent |
| `TRANSIT_MCP_REMINDERS_RETENTION_DAYS` | 30 | How long finished reminders and delivery history are kept |

Example (Claude Code, local, phone notifications via ntfy):

```sh
claude mcp add vialo \
  -e TRANSIT_MCP_DATA_DIR="$PWD/data" \
  -e TRANSIT_MCP_REMINDERS_DB="$HOME/.vialo/reminders.db" \
  -e TRANSIT_MCP_REMINDERS_WEBHOOK_URL="https://ntfy.sh/<long-random-topic>" \
  -e TRANSIT_MCP_REMINDERS_WEBHOOK_FORMAT=text \
  -- node "$PWD/dist/src/index.js"
```

## Code

| Path | What |
|---|---|
| `src/reminders/schedule.ts` | Schedules, next occurrence, DST-safe local times |
| `src/reminders/store.ts` | SQLite store (better-sqlite3, already a dependency): reminders, deliveries, dedupe, retries, retention |
| `src/reminders/dispatcher.ts` | The 30-second dispatch loop and the webhook sender |
| `src/reminders/ics.ts` | The calendar file |
| `src/reminders/config.ts` | Environment, and the rules for where reminders may run |
| `src/mcp/tools/reminders.ts` | The five tools |
| `test/reminders/` | Schedules, calendar, store, dispatcher, tools through MCP, configuration |

No new dependency, service or infrastructure.

## Limits

- **Webhook deliveries need a running process.** On a laptop, a reminder planned while the laptop sleeps is sent late on wake (within the grace period) or recorded as missed. For reminders that must arrive, use the calendar channel, or a self-hosted server that is always on.
- **A delivered webhook is not a read notification.** Vialo knows the receiver accepted it, not that the person saw it.
- **Calendar import is invisible to Vialo.** A changed reminder must be exported again, and a cancelled one deleted in the calendar app by the user.
- **Dates are only as good as the user's.** If the user gives the wrong expiry date, the reminder fires at the wrong time. Vialo cannot check it until an official read-only connection exists, and none does.
- **No natural-language parsing on the server.** The assistant fills the fields; the server validates them and states the computed time back, so a misunderstanding is visible.
- **Not covered:** "every two weeks", end dates for repeats, quiet hours, several webhooks, per-reminder time zones. Each is a small addition if wanted.
