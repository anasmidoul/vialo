/**
 * The reminder tools through the MCP protocol (in-memory transport), and the rules for where reminders
 * may run at all: never on a stateless deployment, over HTTP only behind a bearer token.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { remindersFromEnv, type RemindersRuntime } from "../../src/reminders/config.js";
import { ConfigError } from "../../src/remote/config.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW = Date.parse("2027-01-01T10:00:00Z") / 1000;
const TZ = "Europe/Madrid";

function runtime(env: Record<string, string> = {}): RemindersRuntime {
  const dir = mkdtempSync(join(tmpdir(), "vialo-rem-tools-"));
  const { runtime } = remindersFromEnv({ TRANSIT_MCP_REMINDERS_DB: join(dir, "reminders.db"), ...env }, { mode: "stdio", timezone: TZ, now: () => NOW });
  return runtime!;
}

async function connect(reminders: RemindersRuntime | null): Promise<Client> {
  const ctx = new AppContext({ region: sliceRegion, dataDir: mkdtempSync(join(tmpdir(), "vialo-nostore-")), now: () => NOW * 1000, realtime: { env: {} } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx, { reminders }).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, s: r.structuredContent as Structured };
};

const EXPIRY = { title: "Renovar la T-usual", pass_name: "T-usual", type: "before_date", date: "2027-01-18", days_before: 3 };

describe("reminder tools", () => {
  it("are not offered without a reminders runtime (production stays at its 10 tools)", async () => {
    const c = await connect(null);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toHaveLength(10);
    expect(names.some((n) => n.startsWith("reminder_"))).toBe(false);
    expect(c.getInstructions()).toContain("cannot send notifications");
  });

  it("are offered with one, and the instructions say how to use them honestly", async () => {
    const c = await connect(runtime());
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["reminder_create", "reminder_list", "reminder_update", "reminder_cancel", "reminder_calendar"]));
    expect(names).toHaveLength(15);
    expect(c.getInstructions()).toContain("never guess or compute an expiry date");
    expect(c.getInstructions()).not.toContain("cannot send notifications");
  });

  it("create → list → calendar → update → cancel, saying what is and is not confirmed", async () => {
    const rt = runtime();
    const c = await connect(rt);
    const created = await call(c, "reminder_create", EXPIRY);
    expect(created.isError).toBe(false);
    expect(created.s.reminder).toMatchObject({ dateSource: "user-provided", channels: ["calendar"], nextAt: "2027-01-15T08:00:00.000Z", status: "active" });
    expect(created.s.summary).toContain("not checked against their transport-card account");
    expect(created.s.summary).toContain("not in any calendar yet");
    const id = created.s.reminder.id as string;

    const again = await call(c, "reminder_create", EXPIRY);
    expect(again.s).toMatchObject({ duplicate: true });
    expect(again.s.reminder.id).toBe(id);

    const cal = await call(c, "reminder_calendar", {});
    expect(cal.isError).toBe(false);
    expect(cal.s.included).toEqual([id]);
    expect(cal.s.ics).toContain("DTSTART:20270115T080000Z");
    expect(existsSync(cal.s.file)).toBe(true);
    expect(readFileSync(cal.s.file, "utf8")).toBe(cal.s.ics);
    expect(cal.s.summary).toContain("cannot confirm it was added");

    const listed = await call(c, "reminder_list");
    expect(listed.s.reminders).toHaveLength(1);
    expect(listed.s.summary).toContain("Vialo cannot confirm it was added to a calendar");

    const updated = await call(c, "reminder_update", { id, days_before: 1, time: "20:00" });
    expect(updated.s.reminder).toMatchObject({ nextAt: "2027-01-17T19:00:00.000Z", when: "1 day before 2027-01-18 at 20:00" });
    expect(updated.s.summary).toContain("export again");

    const cancelled = await call(c, "reminder_cancel", { id });
    expect(cancelled.s.summary).toContain("cancelled and deleted");
    expect((await call(c, "reminder_list")).s.reminders).toHaveLength(0);
    expect((await call(c, "reminder_cancel", { id })).isError).toBe(true);
  });

  it("refuses what it cannot honour", async () => {
    const c = await connect(runtime());
    expect((await call(c, "reminder_create", { ...EXPIRY, date: "2027-01-02" })).s.error.code).toBe("in-the-past");
    expect((await call(c, "reminder_create", { ...EXPIRY, date: undefined })).s.summary).toMatch(/ask the user/);
    expect((await call(c, "reminder_create", { ...EXPIRY, channels: ["webhook"] })).s.error.code).toBe("channel-unavailable");
    expect((await call(c, "reminder_create", { ...EXPIRY, pass_name: "T-usual 1234 5678 9012 3456" })).s.error.code).toBe("personal-number");
    expect((await call(c, "reminder_create", { title: "x", type: "recurring", repeat: "weekly" })).s.error.code).toBe("invalid-schedule");
  });

  it("defaults to the webhook channel when the operator configured one", async () => {
    const c = await connect(runtime({ TRANSIT_MCP_REMINDERS_WEBHOOK_URL: "https://hooks.example.test/x" }));
    const r = await call(c, "reminder_create", { title: "Recargar", type: "recurring", repeat: "monthly", day_of_month: 28 });
    expect(r.s.reminder.channels).toEqual(["webhook"]);
    expect(r.s.summary).toContain("only while it is running; nothing sent yet");
  });
});

describe("where reminders may run", () => {
  const env = (extra: Record<string, string> = {}) => ({ TRANSIT_MCP_REMINDERS_DB: join(mkdtempSync(join(tmpdir(), "vialo-rem-cfg-")), "r.db"), ...extra });

  it("off unless a database file is named", () => {
    expect(remindersFromEnv({}, { mode: "stdio", timezone: TZ }).runtime).toBeNull();
  });

  it("never on a stateless deployment, over HTTP only with a bearer token", () => {
    expect(remindersFromEnv(env(), { mode: "http-stateless", timezone: TZ, authToken: "x".repeat(32) }).runtime).toBeNull();
    const anon = remindersFromEnv(env(), { mode: "http", timezone: TZ, authToken: null });
    expect(anon.runtime).toBeNull();
    expect(anon.note).toContain("TRANSIT_MCP_HTTP_AUTH_TOKEN");
    const owned = remindersFromEnv(env(), { mode: "http", timezone: TZ, authToken: "x".repeat(32) }).runtime;
    expect(owned).not.toBeNull();
    expect(owned!.calendarDir).toBeNull();
  });

  it("refuses a webhook that is not https (except localhost) or carries credentials", () => {
    expect(() => remindersFromEnv(env({ TRANSIT_MCP_REMINDERS_WEBHOOK_URL: "http://example.com/x" }), { mode: "stdio", timezone: TZ })).toThrow(ConfigError);
    expect(() => remindersFromEnv(env({ TRANSIT_MCP_REMINDERS_WEBHOOK_URL: "https://u:p@example.com/x" }), { mode: "stdio", timezone: TZ })).toThrow(ConfigError);
    expect(() => remindersFromEnv(env({ TRANSIT_MCP_REMINDERS_WEBHOOK_URL: "https://example.com/x", TRANSIT_MCP_REMINDERS_WEBHOOK_FORMAT: "xml" }), { mode: "stdio", timezone: TZ })).toThrow(ConfigError);
    expect(remindersFromEnv(env({ TRANSIT_MCP_REMINDERS_WEBHOOK_URL: "http://localhost:8080/hook" }), { mode: "stdio", timezone: TZ }).runtime!.webhookConfigured).toBe(true);
  });
});
