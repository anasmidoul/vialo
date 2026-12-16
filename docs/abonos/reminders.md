# Abonos reminders

Reminders such as "notify me 3 days before my T-usual expires", created and managed in a conversation. This is the first piece of Abonos that runs. It needs nothing from ATM or TMB, because the dates come from the user.

The same reminders can also be kept in step with a linked account: created from its verified dates, moved when a recharge changes them, ended when they disappear. That part is built and tested against **fictional data only**: no real account can be linked today ([Account-linked reminders](#account-linked-reminders)).

**Status: built, off by default, not deployed.** The public server (mcp.vialoo.es on Vercel) does not offer these tools and cannot: see [Where reminders run](#where-reminders-run).

## What the user can do

| Say | Tool | Fields it fills |
|---|---|---|
| "Avísame 3 días antes de que caduque mi T-usual, el 18 de enero" | `reminder_create` | `type: before_date`, `date: 2027-01-18`, `days_before: 3`, `expiry_of: title` |
| "Mi tarjeta caduca el 30 de junio de 2031, avísame un mes antes" | `reminder_create` | `type: before_date`, `days_before: 30`, `expiry_of: support` |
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

## Dates: whose they are, and which expiry

Each reminder stores `dateSource`:

- **`"user-provided"`**: the date came from the user. Every answer, calendar event and notification says it was not checked against their transport-card account. The server instructions tell the assistant to ask for the date and never to guess or compute one. This is every reminder a tool creates.
- **`"verified-account"`**: the date was read from a linked account by an account provider. Only server code sets it (the account sync below), never a tool argument.

Three expiry dates are kept apart everywhere (`expiry_of` on `reminder_create`, `expiryOf` and `subject.kind` in answers and webhooks, the wording of every text):

| Kind | Means | Example of the wording |
|---|---|---|
| `support` | The card or phone support itself expires | "Support (card) expiry date provided by the user; …" |
| `title` | A ticket or pass on the support (a T-usual, a T-casual) stops being valid | "Title expiry date …" |
| `profile` | A fare profile (e.g. a large-family discount) ends | "Fare profile expiry date …" |

None is ever derived from another: a card that is valid until 2031 says nothing about when the pass on it ends.

Card, account and document numbers are not needed. A title or pass name containing a run of 12 or more digits is refused.

## Account-linked reminders

[`src/reminders/sync.ts`](../../src/reminders/sync.ts) keeps reminders in step with one account read through the read-only `AccountProvider` port ([architecture §3](architecture.md#3-the-provider-ports)).

**What works today:** all of it, against the fictional `FakeAccountProvider` in the tests. **What does not:** linking a real account. No real provider exists, nothing in the server constructs one, and no environment variable turns it on. A real provider needs authorised read-only access from the account's operator; for TMB that is a Vialo client and scope that TMB does not offer ([TMB Tickets route](../research/tmb-tickets-route.md)).

How it works:

- **Rules** say which reminders to keep, e.g. every title 3 days before it expires at 09:00, every support 30 days before, every profile 14 days before. A rule's key (`3d@09:00`) and the subject's key (provider, account, and support id, title code or profile code) identify one reminder.
- **Each read** (`AccountReminderSync.run`, every 6 hours by default, called by the dispatcher when one is configured) is validated, then applied:

| The account says | The reminder |
|---|---|
| A new dated support, title or profile | Created, `verified-account` |
| The same date | Unchanged; its verification time and source field are refreshed |
| A new date (a recharge, a renewed profile) | Moved to the new date. One already sent comes back to life for the new date |
| A new date whose reminder time is already past | Cancelled, not sent late |
| No date any more | Cancelled |
| The title spent or cancelled, the support cancelled, or gone | Cancelled |
| A title pending initialization (loaded, never used) | None. Its validity starts at the first validation, so it has no expiry yet; one is created once the account gives a date |
| A trip-based title with trips left and no end date | None; the support's date is not used in its place |

- **Each reminder records** the provider, the account, the exact field the date came from (`source.field`), when the account was last read (`source.verifiedAt`), the rule, and whether the data is fictional (`source.fixture`).
- **Fictional data says so.** Texts read "Title expiry date from FICTIONAL test data (provider "fake-account"), not a real account". A real provider's would read "read from your account (provider …, field …), last verified …".
- **A failed or untrustworthy read changes nothing.** The reminders keep their last verified date, and the sync records the error. A snapshot is rejected when it is for another provider or account, when its fixture flag is wrong, when a title pending initialization has an expiry date, or when a date or a trip count is malformed.
- **The user stays in charge.** `reminder_update` refuses to change the date, title or pass name of a linked reminder (`account-linked`), because the account owns the date; its channels can be changed. `reminder_cancel` deletes it and records that, so the next read does not create it again.
- The user's own reminders are never touched by the sync, even for the same pass and date.
- **All or nothing.** Each read is applied in one database transaction: if saving any reminder fails, none of that read's changes are kept.

### Dates and time zones

What the code does, tested with fictional data:

- A provider hands over each date as a plain calendar day, `YYYY-MM-DD`, meaning **the last day the support, title or profile is valid**, in the region's time zone (Europe/Madrid). Anything else (a date-time, an offset, an impossible day) is rejected before any reminder changes.
- "3 days before" counts calendar days back from that last valid day, and fires at the rule's wall-clock time (09:00) in Europe/Madrid. It stays 09:00 across DST changes; a time inside the spring-forward gap moves to the nearest real instant.
- `verifiedAt` is the provider's read time in epoch seconds, shown in Europe/Madrid.
- The moment is fixed in Madrid time: a webhook fires at 09:00 Madrid wherever the rider is, and a calendar app shows that same moment in the device's own zone.

What cannot be settled until real, authorised account responses can be tested:

| Open question | Why it matters | What the code assumes until then |
|---|---|---|
| The format of TMB's date fields (`endValidate`, `endValidateDate`, `endValidity`): a date, a date-time with an offset, a UTC date-time, epoch milliseconds | A real provider must turn each into the last valid local day | Nothing: the conversion belongs in the real provider, which does not exist |
| Whether a date-time means the end of the last day (e.g. 23:59:59 local) or the start of the next one (local midnight, written as 23:00 or 22:00 UTC) | Reading it the wrong way moves the reminder by one day | TMB's frontend treats a title as spent once `endValidateDate` plus one day has passed, so the field is taken as the last valid day. Unconfirmed on real data |
| Whether those values are in UTC or local time | Local midnight in Madrid is 22:00 or 23:00 UTC of the day before, so cutting the date out of a UTC string gives the wrong day | Must be converted in Europe/Madrid, never by cutting a UTC string |
| How trip-based titles, titles with several recharges, and profiles without an end appear | Which date, if any, is the title's | Latest recharge by `reloadDate`; no date means no reminder |
| When a newly validated title gets its end date in the account | A title pending initialization gets its reminder only once a read shows the date | The next read after first use (up to 6 hours later) |

Other timing limits:

- **Up to 6 hours late.** A recharge is seen at the next read (every 6 hours by default). A reminder due in that window can still go out on the old date. Its text says when the account was last verified.
- **A failed read is retried at the next interval**, not sooner. Until then the reminders keep their last verified date and time.
- **The provider's clock is trusted for `verifiedAt`.** It is checked to be a whole number of seconds, not compared with the server's clock.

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
- Format `json` (the default) sends `{type: "vialo.reminder", reminderId, title, message, passName, plannedFor, timezone, late, dateSource, expiryOf, sourceField, verifiedAt, fixture}`.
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
- **Minimal data.** Title, optional pass name, schedule, channels and delivery history. An account-linked reminder adds the account reference, a support label such as "card ending 0001", the title or profile name, the source field and the read time. Never full card numbers, personal details or credentials. The webhook message carries only the title, pass name, time and where the date came from.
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
| `src/abonos/account.ts` | The read-only `AccountProvider` port, the snapshot model and its validation |
| `src/reminders/sync.ts` | Account-linked reminders: create, move, cancel from a snapshot |
| `src/reminders/text.ts` | How a date's kind and source are worded, the same in every channel |
| `src/reminders/store.ts` | SQLite store (better-sqlite3, already a dependency): reminders, deliveries, dedupe, retries, retention |
| `src/reminders/dispatcher.ts` | The 30-second dispatch loop and the webhook sender |
| `src/reminders/ics.ts` | The calendar file |
| `src/reminders/config.ts` | Environment, and the rules for where reminders may run |
| `src/mcp/tools/reminders.ts` | The five tools |
| `test/reminders/` | Schedules, calendar, store, dispatcher, tools through MCP, configuration, account sync |
| `test/helpers/fake-account.ts` | The fictional account provider (`fixture: true`) |

No new dependency, service or infrastructure.

## Limits

- **Webhook deliveries need a running process.** On a laptop, a reminder planned while the laptop sleeps is sent late on wake (within the grace period) or recorded as missed. For reminders that must arrive, use the calendar channel, or a self-hosted server that is always on.
- **A delivered webhook is not a read notification.** Vialo knows the receiver accepted it, not that the person saw it.
- **Calendar import is invisible to Vialo.** A changed reminder must be exported again, and a cancelled one deleted in the calendar app by the user.
- **Dates are only as good as the user's.** If the user gives the wrong expiry date, the reminder fires at the wrong time. Vialo cannot check it until an official read-only connection exists, and none does.
- **The account sync runs only inside a running process**, like webhooks, and there is one linked account per sync. Linking real accounts would also need per-user storage of their authorisation, encrypted at rest, and a way to revoke it. None of that is built, because there is nothing to link to yet.
- **No natural-language parsing on the server.** The assistant fills the fields; the server validates them and states the computed time back, so a misunderstanding is visible.
- **Not covered:** "every two weeks", end dates for repeats, quiet hours, several webhooks, per-reminder time zones. Each is a small addition if wanted.
