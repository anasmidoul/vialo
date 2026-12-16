/**
 * Reminder tools (Vialo Abonos): create, list, update and cancel reminders such as "3 days before my
 * T-usual expires", and export them to a calendar. Registered only when the server has a reminders
 * runtime (src/reminders/config.ts). Every answer says which channel will deliver and what is confirmed:
 * a webhook delivery is "delivered" only once the receiver answered 2xx; a calendar file is "exported",
 * never "delivered", because Vialo cannot see the user's calendar.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { RemindersRuntime } from "../../reminders/config.js";
import { remindersToIcs } from "../../reminders/ics.js";
import { describeSchedule, formatLocal, nextOccurrence, scheduleError, type Repeat, type Schedule } from "../../reminders/schedule.js";
import { MAX_ACTIVE_REMINDERS, type Channel, type ExpiryKind, type Reminder } from "../../reminders/store.js";
import { EXPIRY_LABEL, sourceSentence } from "../../reminders/text.js";
import { failure, guarded, ok } from "../respond.js";

export const REMINDERS_INSTRUCTION =
  "- Reminders are on for this server (reminder_create, reminder_list, reminder_update, reminder_cancel, reminder_calendar). Turn the user's words into the tool's fields (\"3 days before my T-usual expires on 18 January\" → type before_date, date 2027-01-18, days_before 3). Say which date it is (expiry_of): a support's (card's) own expiry, a title's expiry and a fare profile's expiry are different dates; never use one for another. Unless a reminder says it was read from an account, its date is the user's: ask for it when they have not given it, never guess or compute an expiry date, and say it is not checked. Reminders read from FICTIONAL test data must never be presented as the user's account. Relay what the tool says about delivery: say a reminder was sent only when reminder_list shows it delivered, and a calendar reminder works only once the user adds the calendar file. The server does not sell tickets or monitor journeys.";

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const TIME = z.string().regex(/^\d{2}:\d{2}$/, "HH:MM");

const scheduleFields = {
  type: z.enum(["once", "before_date", "recurring"]).describe("once: on `date`; before_date: `days_before` days before `date` (e.g. a pass's expiry date); recurring: every day, week or month."),
  date: ISO_DATE.optional().describe("YYYY-MM-DD in the region's time zone. once: the day to remind; before_date: the date being counted back from (e.g. the expiry date the user gave)."),
  days_before: z.number().int().min(0).max(90).optional().describe("before_date only: how many days before `date`."),
  time: TIME.optional().describe("HH:MM, 24-hour, local time (default 09:00)."),
  repeat: z.enum(["daily", "weekly", "monthly"]).optional().describe("recurring only."),
  weekday: z.number().int().min(1).max(7).optional().describe("recurring weekly: 1 = Monday … 7 = Sunday."),
  day_of_month: z.number().int().min(1).max(31).optional().describe("recurring monthly: 1–31; 29–31 fall on the last day of shorter months."),
};

const EXPIRY_OF = z
  .enum(["support", "title", "profile"])
  .optional()
  .describe("Which expiry the date is, when it is one: support (the card or phone support itself), title (a ticket or pass on it) or profile (a fare profile such as a discount entitlement). They are different dates.");

const otherFields = {
  title: z.string().min(1).max(120).describe('What to remind, in the user\'s words, e.g. "Renovar la T-usual".'),
  pass_name: z.string().min(1).max(60).optional().describe('The pass it is about, e.g. "T-usual". No card, account or document numbers.'),
  channels: z
    .array(z.enum(["calendar", "webhook"]))
    .min(1)
    .optional()
    .describe("calendar: a calendar file the user adds to their calendar app (reminder_calendar). webhook: this server sends it when due, if its operator configured a webhook. Default: webhook when configured, else calendar."),
};

type ScheduleArgs = { type: Schedule["type"]; date?: string | undefined; days_before?: number | undefined; time?: string | undefined; repeat?: Repeat | undefined; weekday?: number | undefined; day_of_month?: number | undefined };

function buildSchedule(a: ScheduleArgs): Schedule | string {
  const time = a.time ?? "09:00";
  let s: Schedule;
  if (a.type === "once") {
    if (!a.date) return "a one-off reminder needs date (YYYY-MM-DD)";
    s = { type: "once", date: a.date, time };
  } else if (a.type === "before_date") {
    if (!a.date) return "a before_date reminder needs date: the date to count back from (ask the user for it; Vialo cannot read their account)";
    if (a.days_before === undefined) return "a before_date reminder needs days_before";
    s = { type: "before_date", date: a.date, daysBefore: a.days_before, time };
  } else {
    if (!a.repeat) return "a recurring reminder needs repeat: daily, weekly or monthly";
    s = { type: "recurring", repeat: a.repeat, time, ...(a.repeat === "weekly" ? { weekday: a.weekday } : {}), ...(a.repeat === "monthly" ? { dayOfMonth: a.day_of_month } : {}) } as Schedule;
  }
  return scheduleError(s) ?? s;
}

function scheduleArgs(s: Schedule): ScheduleArgs {
  if (s.type === "once") return { type: "once", date: s.date, time: s.time };
  if (s.type === "before_date") return { type: "before_date", date: s.date, days_before: s.daysBefore, time: s.time };
  return { type: "recurring", repeat: s.repeat, time: s.time, weekday: s.weekday, day_of_month: s.dayOfMonth };
}

/** Free text must not carry card or account numbers: a run of 12 or more digits is refused. */
const looksLikeNumber = (...texts: (string | undefined)[]): boolean => texts.some((t) => t !== undefined && /\d(?:[\s-]?\d){11,}/.test(t));

function channelProblem(channels: Channel[], rt: RemindersRuntime): string | null {
  return channels.includes("webhook") && !rt.webhookConfigured
    ? "The webhook channel is not configured on this server (its operator sets TRANSIT_MCP_REMINDERS_WEBHOOK_URL). Use the calendar channel instead."
    : null;
}

function deliveryLines(r: Reminder, rt: RemindersRuntime): string[] {
  const lines: string[] = [];
  if (r.channels.includes("webhook")) {
    const last = rt.store.deliveries(r.id)[0];
    const lastLine = !last
      ? "nothing sent yet"
      : last.status === "delivered"
        ? `last one accepted by the receiver on ${formatLocal(last.deliveredAt!, r.timezone)} (planned ${formatLocal(last.fireAt, r.timezone)})`
        : last.status === "missed"
          ? `the one planned for ${formatLocal(last.fireAt, r.timezone)} was missed: the server was not running then`
          : last.status === "failed"
            ? `the one planned for ${formatLocal(last.fireAt, r.timezone)} failed after ${last.attempts} attempts (${last.lastError ?? "error"})`
            : `the one planned for ${formatLocal(last.fireAt, r.timezone)} is not delivered yet (${last.attempts} failed attempt(s) so far; retrying)`;
    lines.push(`Webhook: this server sends it when due, only while it is running; ${lastLine}.`);
  }
  if (r.channels.includes("calendar")) {
    lines.push(
      r.calendarExportedAt === null
        ? "Calendar: not in any calendar yet. It alerts the user only after reminder_calendar's file is added to their calendar app."
        : `Calendar: file generated on ${formatLocal(r.calendarExportedAt, r.timezone)}; Vialo cannot confirm it was added to a calendar.`,
    );
  }
  return lines;
}

function view(r: Reminder, rt: RemindersRuntime) {
  const next = r.status === "active" ? nextOccurrence(r.schedule, Math.max(rt.now(), r.cursor), r.timezone) : null;
  return {
    id: r.id,
    title: r.title,
    passName: r.passName,
    when: describeSchedule(r.schedule),
    schedule: r.schedule,
    timezone: r.timezone,
    nextAt: next === null ? null : new Date(next * 1000).toISOString(),
    nextAtLocal: next === null ? null : formatLocal(next, r.timezone),
    dateSource: r.dateSource,
    expiryOf: r.subject?.kind ?? null,
    subject: r.subject ? { kind: r.subject.kind, label: r.subject.label, linkedToAccount: r.subject.key !== null } : null,
    source: r.source
      ? { provider: r.source.provider, fixture: r.source.fixture, field: r.source.field, verifiedAt: new Date(r.source.verifiedAt * 1000).toISOString(), rule: r.source.rule }
      : null,
    channels: r.channels,
    status: r.status,
    calendarExportedAt: r.calendarExportedAt === null ? null : new Date(r.calendarExportedAt * 1000).toISOString(),
    deliveries: rt.store
      .deliveries(r.id)
      .slice(0, 5)
      .map((d) => ({
        plannedFor: new Date(d.fireAt * 1000).toISOString(),
        channel: d.channel,
        status: d.status,
        attempts: d.attempts,
        deliveredAt: d.deliveredAt === null ? null : new Date(d.deliveredAt * 1000).toISOString(),
        lastError: d.lastError,
      })),
  };
}

function describe(r: Reminder, rt: RemindersRuntime): string {
  const v = view(r, rt);
  const head = `"${r.title}"${r.passName ? ` (${r.passName})` : ""}: ${v.when}; ${v.nextAtLocal ? `next ${v.nextAtLocal}` : "finished, it will not fire again"}.`;
  const linked = r.subject?.key ? " Kept in step with the account: it moves when the date changes and ends when the date disappears." : "";
  return [head, sourceSentence(r, "the user") + linked, ...deliveryLines(r, rt)].join(" ");
}

export function registerReminderTools(server: McpServer, rt: RemindersRuntime): void {
  const defaultChannels = (): Channel[] => (rt.webhookConfigured ? ["webhook"] : ["calendar"]);

  server.registerTool(
    "reminder_create",
    {
      title: "Create a reminder",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Save a reminder about a transport pass or anything travel-related, e.g. \"3 days before my T-usual expires\" or \"every month on the 28th\". " +
        "Dates are the user's own: Vialo cannot read their transport-card account, so ask for the expiry date rather than guessing it. " +
        "The answer says which channel will deliver it and what still has to happen (a calendar reminder needs reminder_calendar). An identical active reminder is returned, not duplicated.",
      inputSchema: { ...otherFields, ...scheduleFields, expiry_of: EXPIRY_OF },
    },
    guarded(async (a: { title: string; pass_name?: string | undefined; channels?: Channel[] | undefined; expiry_of?: ExpiryKind | undefined } & ScheduleArgs) => {
      if (looksLikeNumber(a.title, a.pass_name)) return failure("personal-number", "Leave card, account and document numbers out of reminders: they are not needed. Nothing was saved.");
      const schedule = buildSchedule(a);
      if (typeof schedule === "string") return failure("invalid-schedule", `Not saved: ${schedule}.`);
      const now = rt.now();
      const first = nextOccurrence(schedule, now, rt.timezone);
      if (first === null) return failure("in-the-past", `Not saved: ${describeSchedule(schedule)} is already past (now ${formatLocal(now, rt.timezone)}). Offer the user a later time.`);
      const channels = [...new Set(a.channels ?? defaultChannels())];
      const problem = channelProblem(channels, rt);
      if (problem) return failure("channel-unavailable", `Not saved: ${problem}`);
      if (rt.store.activeCount() >= MAX_ACTIVE_REMINDERS) return failure("too-many", `Not saved: there are already ${MAX_ACTIVE_REMINDERS} active reminders. Cancel some first.`);
      const { reminder, duplicate } = rt.store.create(
        {
          title: a.title.trim(),
          passName: a.pass_name?.trim() ?? null,
          schedule,
          timezone: rt.timezone,
          dateSource: "user-provided",
          channels,
          subject: a.expiry_of ? { kind: a.expiry_of, label: a.pass_name?.trim() || a.title.trim(), key: null } : null,
        },
        now,
      );
      return ok(`${duplicate ? "This reminder already exists; nothing new was saved. " : "Reminder saved. "}${describe(reminder, rt)}`, { duplicate, reminder: view(reminder, rt) });
    }),
  );

  server.registerTool(
    "reminder_list",
    {
      title: "List reminders",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "The user's reminders: when each fires next, its channels, and what was actually delivered (a webhook delivery counts only once the receiver accepted it).",
      inputSchema: { include_finished: z.boolean().optional().describe("Also list reminders that will not fire again (default false).") },
    },
    guarded(async (a: { include_finished?: boolean | undefined }) => {
      const list = rt.store.list(a.include_finished ?? false);
      const summary = list.length === 0 ? "No reminders." : `${list.length} reminder(s):\n${list.map((r) => `- ${describe(r, rt)}`).join("\n")}`;
      return ok(summary, { reminders: list.map((r) => view(r, rt)) });
    }),
  );

  server.registerTool(
    "reminder_update",
    {
      title: "Change a reminder",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change a reminder's text, time, date or channels (id from reminder_list). Give only what changes. A new schedule counts from now: earlier occurrences are not sent. " +
        "A calendar file already added to a calendar does not change by itself: export it again with reminder_calendar.",
      inputSchema: { id: z.string().min(1).max(64), title: otherFields.title.optional(), pass_name: otherFields.pass_name, channels: otherFields.channels, ...scheduleFields, type: scheduleFields.type.optional() },
    },
    guarded(async (a: { id: string; title?: string | undefined; pass_name?: string | undefined; channels?: Channel[] | undefined } & Partial<ScheduleArgs>) => {
      const current = rt.store.get(a.id);
      if (!current) return failure("not-found", "No reminder with that id (it may have been cancelled). Call reminder_list.");
      const scheduleArgsGiven = (["type", "date", "days_before", "time", "repeat", "weekday", "day_of_month"] as const).some((k) => a[k] !== undefined);
      if (current.subject?.key && (scheduleArgsGiven || a.title !== undefined || a.pass_name !== undefined)) {
        return failure(
          "account-linked",
          `Not changed: this reminder follows the ${EXPIRY_LABEL[current.subject.kind]} read from the account and moves by itself when that date changes. Only its channels can be changed here; to stop it, cancel it.`,
        );
      }
      if (looksLikeNumber(a.title, a.pass_name)) return failure("personal-number", "Leave card, account and document numbers out of reminders: they are not needed. Nothing was changed.");
      const base = scheduleArgs(current.schedule);
      const typeChanged = a.type !== undefined && a.type !== base.type;
      // A new type starts from the time only: fields of the old type do not carry over.
      const merged: ScheduleArgs = { ...(typeChanged ? { type: a.type!, time: base.time } : base) };
      for (const k of ["date", "days_before", "time", "repeat", "weekday", "day_of_month"] as const) if (a[k] !== undefined) (merged as Record<string, unknown>)[k] = a[k];
      const schedule = buildSchedule(merged);
      if (typeof schedule === "string") return failure("invalid-schedule", `Not changed: ${schedule}.`);
      const now = rt.now();
      const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(current.schedule);
      if (scheduleChanged && nextOccurrence(schedule, now, current.timezone) === null) return failure("in-the-past", `Not changed: ${describeSchedule(schedule)} is already past.`);
      const channels = [...new Set(a.channels ?? current.channels)];
      const problem = channelProblem(channels, rt);
      if (problem) return failure("channel-unavailable", `Not changed: ${problem}`);
      const updated = rt.store.update(a.id, { title: a.title?.trim() ?? current.title, passName: a.pass_name?.trim() ?? current.passName, schedule, channels }, now);
      if (updated === "duplicate") return failure("duplicate", "Not changed: another active reminder already has this text and schedule.");
      if (!updated) return failure("not-found", "No reminder with that id.");
      const recal = scheduleChanged && current.calendarExportedAt !== null && channels.includes("calendar") ? " The calendar copy the user added earlier still has the old time: export again with reminder_calendar." : "";
      return ok(`Reminder changed. ${describe(updated, rt)}${recal}`, { reminder: view(updated, rt) });
    }),
  );

  server.registerTool(
    "reminder_cancel",
    {
      title: "Cancel a reminder",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Delete a reminder and its delivery history (id from reminder_list). A copy already added to a calendar app stays there until the user deletes it.",
      inputSchema: { id: z.string().min(1).max(64) },
    },
    guarded(async (a: { id: string }) => {
      const r = rt.store.get(a.id);
      if (!r || !rt.store.delete(a.id)) return failure("not-found", "No reminder with that id (it may already be cancelled). Call reminder_list.");
      // An account refresh would otherwise create it again.
      if (r.subject?.key && r.source) rt.store.suppress(r.subject.key, r.source.rule, rt.now());
      const cal = r.calendarExportedAt !== null ? " Its copy in the user's calendar app, if they added one, must be deleted there." : "";
      const linked = r.subject?.key ? " Refreshing the account will not create it again." : "";
      return ok(`Reminder "${r.title}" cancelled and deleted; it will not be sent.${linked}${cal}`, { cancelled: { id: r.id, title: r.title } });
    }),
  );

  server.registerTool(
    "reminder_calendar",
    {
      title: "Reminders as a calendar file",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "An .ics calendar file with an alert for one reminder (id) or for every active calendar reminder. Once the user adds it to their calendar app, that app alerts them, even when Vialo is not running. " +
        "Give the user the file (structuredContent.ics; on a local server also saved at structuredContent.file). Vialo cannot confirm it was added.",
      inputSchema: { id: z.string().min(1).max(64).optional().describe("One reminder; omit for all active reminders with the calendar channel.") },
    },
    guarded(async (a: { id?: string | undefined }) => {
      const picked = a.id ? [rt.store.get(a.id)].filter((r): r is Reminder => !!r) : rt.store.list(false).filter((r) => r.channels.includes("calendar"));
      if (a.id && picked.length === 0) return failure("not-found", "No reminder with that id. Call reminder_list.");
      const now = rt.now();
      const { ics, included } = remindersToIcs(picked, now);
      if (included.length === 0) return failure("nothing-to-export", "No reminder to put in a calendar: none is active with a future time.");
      let file: string | null = null;
      if (rt.calendarDir) {
        mkdirSync(rt.calendarDir, { recursive: true });
        file = join(rt.calendarDir, a.id ? `vialo-reminder-${a.id}.ics` : "vialo-reminders.ics");
        writeFileSync(file, ics);
      }
      rt.store.markCalendarExported(included, now);
      const summary =
        `Calendar file with ${included.length} reminder(s)${file ? `, saved at ${file}` : ""}. ` +
        "The user must add it to their calendar app (open the file, or import it); from then on the calendar alerts them, even when Vialo is not running. " +
        "Vialo cannot confirm it was added. After changing a reminder, export it again: the same event is updated in most calendar apps.";
      return ok(summary, { file, included, ics });
    }),
  );
}
