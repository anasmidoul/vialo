/**
 * Account-linked reminders, driven by a FICTIONAL account (test/helpers/fake-account.ts): created from a
 * snapshot, moved by a recharge, ended when the date or the thing is gone, never invented for a title not
 * used yet, and never presented as a real account.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AccountUnavailableError, validateSnapshot } from "../../src/abonos/account.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { remindersFromEnv } from "../../src/reminders/config.js";
import { messageFor, ReminderDispatcher } from "../../src/reminders/dispatcher.js";
import { remindersToIcs } from "../../src/reminders/ics.js";
import { ReminderStore, type Reminder } from "../../src/reminders/store.js";
import { AccountReminderSync, type SyncOutcome, type SyncRule } from "../../src/reminders/sync.js";
import { FAKE_ACCOUNT, FAKE_PROVIDER, FakeAccountProvider, FIELD, largeFamily } from "../helpers/fake-account.js";
import { sliceRegion } from "../stops/helpers.js";

const TZ = "Europe/Madrid";
const T0 = Date.parse("2027-01-01T10:00:00Z") / 1000;
const DAY = 86400;
const RULES: SyncRule[] = [
  { kind: "title", daysBefore: 3, time: "09:00", channels: ["webhook"] },
  { kind: "support", daysBefore: 30, time: "09:00", channels: ["webhook"] },
  { kind: "profile", daysBefore: 14, time: "09:00", channels: ["webhook"] },
];

function setup(file = ":memory:") {
  let now = T0;
  const clock = () => now;
  const store = new ReminderStore(file);
  const provider = new FakeAccountProvider(clock);
  const sync = new AccountReminderSync({ store, provider, accountRef: FAKE_ACCOUNT, rules: RULES, timezone: TZ });
  return { store, provider, sync, clock, setNow: (t: number) => (now = t) };
}

const by = (outcomes: SyncOutcome[], label: string) => outcomes.find((o) => o.label === label);
const linked = (store: ReminderStore): Reminder[] => store.listSynced(FAKE_PROVIDER, FAKE_ACCOUNT);
const titleReminder = (store: ReminderStore, name: string) => linked(store).find((r) => r.subject?.kind === "title" && r.passName === name);

describe("account-linked reminders (fictional provider)", () => {
  it("creates one reminder per dated support, title and profile, each with its own kind, field and verification time", async () => {
    const { store, sync } = setup();
    const out = await sync.run(T0);

    const kinds = linked(store).map((r) => [r.subject!.kind, r.subject!.label, r.source!.field, r.schedule.type === "before_date" ? r.schedule.date : null]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ["support", "card ending 0001", FIELD.support, "2031-06-30"],
        ["title", "T-usual on card ending 0001", FIELD.title, "2027-01-30"],
        ["profile", "Large-family discount (fictional)", FIELD.profile, "2027-02-28"],
      ]),
    );
    expect(linked(store)).toHaveLength(3);
    for (const r of linked(store)) {
      expect(r.dateSource).toBe("verified-account");
      expect(r.source).toMatchObject({ provider: FAKE_PROVIDER, fixture: true, accountRef: FAKE_ACCOUNT, verifiedAt: T0 });
    }
    expect(titleReminder(store, "T-usual")!.title).toBe("Title expiry: T-usual on card ending 0001");

    // A trip-based title has no end date, and the card's expiry is not used in its place.
    expect(by(out, "T-casual on card ending 0001")).toMatchObject({ action: "skipped", reason: "the account gives this title no expiry date" });
    // Not used yet: no expiry date exists, so none is invented.
    expect(by(out, "T-jove on card ending 0001")).toMatchObject({ action: "skipped", reason: expect.stringContaining("not used yet") });
  });

  it("a second read of the same account changes nothing but the verification time", async () => {
    const { store, sync, setNow } = setup();
    await sync.run(T0);
    setNow(T0 + 3600);
    const out = await sync.run(T0 + 3600);
    expect(out.filter((o) => o.reminderId).every((o) => o.action === "unchanged")).toBe(true);
    expect(linked(store)).toHaveLength(3);
    expect(linked(store).every((r) => r.source!.verifiedAt === T0 + 3600)).toBe(true);
  });

  it("a recharge moves the title's reminder, and brings back one that was already sent", async () => {
    const { store, provider, sync, setNow, clock } = setup();
    const sent: string[] = [];
    const fetch = (async (_u: string, init: RequestInit) => {
      sent.push(String(init.body));
      return new Response(null, { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const dispatcher = new ReminderDispatcher({
      store,
      webhook: { url: "https://hooks.example.test/vialo", token: "t", format: "text" },
      graceSeconds: DAY,
      retentionSeconds: 30 * DAY,
      now: clock,
      fetch,
      accountSync: sync,
    });

    await dispatcher.tick(); // the dispatcher reads the account itself when the sync is due
    expect(provider.reads).toBe(1);
    const before = titleReminder(store, "T-usual")!;

    setNow(Date.parse("2027-01-27T08:00:30Z") / 1000); // 09:00 Madrid, 3 days before 30 Jan
    provider.failWith = new Error("offline"); // the reminder still goes out on its last verified date
    await dispatcher.tick();
    expect(sent.some((b) => b.startsWith("Title expiry: T-usual on card ending 0001. Planned for"))).toBe(true);
    expect(sent.find((b) => b.startsWith("Title expiry: T-usual"))).toContain("FICTIONAL test data");
    expect(store.get(before.id)!.status).toBe("completed");

    // Recharged for February: same title, new last valid day.
    provider.failWith = null;
    provider.title("FAKE-USUAL-1Z").validUntil = { date: "2027-02-28", field: FIELD.title };
    const out = await sync.run(clock());
    expect(by(out, "T-usual on card ending 0001")).toMatchObject({ action: "updated", previousDate: "2027-01-30", date: "2027-02-28", reminderId: before.id });
    const after = store.get(before.id)!;
    expect(after.status).toBe("active");
    expect(after.schedule).toMatchObject({ date: "2027-02-28" });
    expect(linked(store).filter((r) => r.subject!.kind === "title")).toHaveLength(1);
  });

  it("a date moved to one already past cancels the reminder instead of firing late", async () => {
    const { store, provider, sync } = setup();
    await sync.run(T0);
    provider.title("FAKE-USUAL-1Z").validUntil = { date: "2027-01-02", field: FIELD.title };
    const out = await sync.run(T0 + 60);
    expect(by(out, "T-usual on card ending 0001")).toMatchObject({ action: "cancelled", previousDate: "2027-01-30", date: "2027-01-02" });
    expect(titleReminder(store, "T-usual")).toBeUndefined();
  });

  it("a date that disappears, a spent title and a cancelled card end their reminders", async () => {
    const { store, provider, sync } = setup();
    await sync.run(T0);

    provider.supports[0]!.profiles = [largeFamily(null)];
    let out = await sync.run(T0 + 60);
    expect(by(out, "Large-family discount (fictional)")).toMatchObject({ action: "cancelled", reason: "the account gives this profile no end date" });

    provider.title("FAKE-USUAL-1Z").state = "spent";
    out = await sync.run(T0 + 120);
    expect(by(out, "T-usual on card ending 0001")).toMatchObject({ action: "cancelled", reason: expect.stringContaining("no longer in the account") });

    provider.supports[0]!.status = "cancelled";
    out = await sync.run(T0 + 180);
    expect(by(out, "card ending 0001")).toMatchObject({ action: "cancelled" });
    expect(linked(store)).toHaveLength(0);
  });

  it("a title gets its reminder once it is first used and the account gives it an expiry date", async () => {
    const { store, provider, sync } = setup();
    await sync.run(T0);
    expect(titleReminder(store, "T-jove")).toBeUndefined();
    Object.assign(provider.title("FAKE-JOVE-1Z"), { state: "in-use", validFrom: { date: "2027-01-05", field: "title.latestRecharge.validFrom" }, validUntil: { date: "2027-04-04", field: FIELD.title } });
    const out = await sync.run(T0 + 5 * DAY);
    expect(by(out, "T-jove on card ending 0001")).toMatchObject({ action: "created", date: "2027-04-04" });
  });

  it("the user's own reminders are never touched, even for the same pass and date", async () => {
    const { store, provider, sync } = setup();
    const own = store.create(
      { title: "Renovar la T-usual", passName: "T-usual", schedule: { type: "before_date", date: "2027-01-30", daysBefore: 3, time: "09:00" }, timezone: TZ, dateSource: "user-provided", channels: ["calendar"] },
      T0,
    ).reminder;
    await sync.run(T0);
    provider.supports = [];
    await sync.run(T0 + 60);
    expect(store.get(own.id)).toMatchObject({ dateSource: "user-provided", subject: null, source: null, status: "active" });
    expect(linked(store)).toHaveLength(0);
  });

  it("a failed or untrustworthy read keeps every reminder as it was and records why", async () => {
    const { store, provider, sync } = setup();
    await sync.run(T0);
    const snapshot = JSON.stringify(linked(store));

    provider.failWith = new AccountUnavailableError("consent expired");
    await expect(sync.run(T0 + 60)).rejects.toThrow("consent expired");
    expect(sync.lastError).toBe("consent expired");

    provider.failWith = null;
    provider.tamper = (s) => (s.supports[0]!.titles[2]!.validUntil = { date: "2027-03-01", field: FIELD.title });
    await expect(sync.run(T0 + 120)).rejects.toThrow("pending initialization but has an expiry date");

    provider.tamper = (s) => (s.fixture = false);
    await expect(sync.run(T0 + 180)).rejects.toThrow("fixture flag");

    provider.tamper = (s) => (s.supports[0]!.titles[1]!.remainingTrips = -1);
    await expect(sync.run(T0 + 240)).rejects.toThrow("remainingTrips");

    expect(JSON.stringify(linked(store))).toBe(snapshot);
    provider.tamper = null;
    await sync.run(T0 + 300);
    expect(sync.lastError).toBeNull();
  });

  it("a sync that fails halfway keeps none of its changes", async () => {
    const { store, provider, sync, setNow } = setup();
    await sync.run(T0);
    const before = JSON.stringify(linked(store));
    setNow(T0 + 3600);
    // A new dated title: the read is valid, but saving its reminder fails after other rows were touched.
    provider.supports[0]!.titles.push({ productCode: "FAKE-USUAL-2Z", name: "T-usual 2 zones", state: "in-use", validFrom: null, validUntil: { date: "2027-02-15", field: FIELD.title }, remainingTrips: null });
    provider.title("FAKE-USUAL-1Z").validUntil = { date: "2027-02-28", field: FIELD.title };
    store.create = () => {
      throw new Error("disk full");
    };
    await expect(sync.run(T0 + 3600)).rejects.toThrow("disk full");
    expect(sync.lastError).toContain("disk full");
    expect(JSON.stringify(linked(store))).toBe(before);
  });

  it("the store refuses a reminder that is linked without a verified source, or verified without a link", () => {
    const store = new ReminderStore(":memory:");
    const base = { title: "x", passName: null, schedule: { type: "before_date" as const, date: "2027-02-01", daysBefore: 1, time: "09:00" }, timezone: TZ, channels: ["calendar" as const] };
    const source = { provider: FAKE_PROVIDER, fixture: true, accountRef: FAKE_ACCOUNT, field: FIELD.title, verifiedAt: T0, rule: "1d@09:00" };
    expect(() => store.create({ ...base, dateSource: "user-provided", subject: { kind: "title", label: "x", key: "k" } }, T0)).toThrow();
    expect(() => store.create({ ...base, dateSource: "verified-account", subject: { kind: "title", label: "x", key: null }, source }, T0)).toThrow();
    expect(() => store.create({ ...base, dateSource: "verified-account", subject: { kind: "title", label: "x", key: "k" } }, T0)).toThrow();
    expect(() => store.create({ ...base, dateSource: "user-provided", source }, T0)).toThrow();
    expect(store.list(true)).toHaveLength(0);
  });

  it("is due again only after its interval", async () => {
    const { sync } = setup();
    expect(sync.due(T0)).toBe(true);
    await sync.run(T0);
    expect(sync.due(T0 + 3600)).toBe(false);
    expect(sync.due(T0 + 6 * 3600)).toBe(true);
  });

  it("validateSnapshot rejects a snapshot that is not from the provider asked", async () => {
    const provider = new FakeAccountProvider(() => T0);
    const s = await provider.read(FAKE_ACCOUNT);
    expect(() => validateSnapshot(s, provider, "someone-else")).toThrow(AccountUnavailableError);
    expect(validateSnapshot(s, provider, FAKE_ACCOUNT)).toBe(s);
  });

  it("every text says the date is fictional test data, never a real account", async () => {
    const { store, sync } = setup();
    await sync.run(T0);
    const r = titleReminder(store, "T-usual")!;
    const msg = messageFor(r, T0, false).message;
    expect(msg).toContain("Title expiry date from FICTIONAL test data");
    expect(msg).not.toMatch(/read from your account/);
    expect(remindersToIcs([r], T0).ics.replace(/\r\n /g, "")).toContain("FICTIONAL test data");
  });

  it("adds its columns to a reminders file from before account links, keeping the rows", () => {
    const file = join(mkdtempSync(join(tmpdir(), "vialo-rem-mig-")), "reminders.db");
    const old = new Database(file);
    old.exec(`CREATE TABLE reminders (id TEXT PRIMARY KEY, title TEXT NOT NULL, pass_name TEXT, schedule TEXT NOT NULL, timezone TEXT NOT NULL,
      date_source TEXT NOT NULL, channels TEXT NOT NULL, status TEXT NOT NULL, dedupe_key TEXT NOT NULL, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, cursor INTEGER NOT NULL, calendar_exported_at INTEGER, finished_at INTEGER)`);
    old.prepare("INSERT INTO reminders VALUES ('old-1', 'Renovar', NULL, ?, ?, 'user-provided', '[\"calendar\"]', 'active', 'k', ?, ?, ?, NULL, NULL)").run(
      JSON.stringify({ type: "before_date", date: "2027-01-30", daysBefore: 3, time: "09:00" }), TZ, T0, T0, T0,
    );
    old.close();
    const { store, sync } = setup(file);
    expect(store.get("old-1")).toMatchObject({ title: "Renovar", subject: null, source: null });
    return sync.run(T0).then(() => expect(linked(store)).toHaveLength(3));
  });
});

describe("account-linked reminders through the tools", () => {
  async function connectWithLinked() {
    const dir = mkdtempSync(join(tmpdir(), "vialo-rem-sync-tools-"));
    const { runtime } = remindersFromEnv({ TRANSIT_MCP_REMINDERS_DB: join(dir, "reminders.db") }, { mode: "stdio", timezone: TZ, now: () => T0 });
    const rt = runtime!;
    const provider = new FakeAccountProvider(() => T0);
    const sync = new AccountReminderSync({ store: rt.store, provider, accountRef: FAKE_ACCOUNT, rules: RULES, timezone: TZ });
    await sync.run(T0);
    const ctx = new AppContext({ region: sliceRegion, dataDir: mkdtempSync(join(tmpdir(), "vialo-nostore-")), now: () => T0 * 1000, realtime: { env: {} } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx, { reminders: rt }).connect(a);
    const c = new Client({ name: "test", version: "0" });
    await c.connect(b);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
    const call = async (name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent: any; content: Array<{ text: string }> };
    return { rt, sync, call };
  }

  it("list shows what each date is, where it came from and that it is fictional", async () => {
    const { call } = await connectWithLinked();
    const r = await call("reminder_list");
    const title = r.structuredContent.reminders.find((x: { expiryOf: string }) => x.expiryOf === "title");
    expect(title).toMatchObject({
      dateSource: "verified-account",
      subject: { kind: "title", label: "T-usual on card ending 0001", linkedToAccount: true },
      source: { provider: FAKE_PROVIDER, fixture: true, field: FIELD.title, verifiedAt: new Date(T0 * 1000).toISOString(), rule: "3d@09:00" },
    });
    expect(r.structuredContent.summary).toContain("FICTIONAL test data");
    expect(r.structuredContent.summary).toContain("Kept in step with the account");
  });

  it("a linked reminder's date cannot be edited by hand; its channels can", async () => {
    const { call } = await connectWithLinked();
    const id = (await call("reminder_list")).structuredContent.reminders.find((x: { expiryOf: string }) => x.expiryOf === "title").id;
    const refused = await call("reminder_update", { id, date: "2027-05-01" });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent.error.code).toBe("account-linked");
    const ok = await call("reminder_update", { id, channels: ["calendar"] });
    expect(ok.isError).toBeFalsy();
    expect(ok.structuredContent.reminder.channels).toEqual(["calendar"]);
  });

  it("cancelling a linked reminder keeps it cancelled when the account is read again", async () => {
    const { rt, sync, call } = await connectWithLinked();
    const id = (await call("reminder_list")).structuredContent.reminders.find((x: { expiryOf: string }) => x.expiryOf === "title").id;
    const r = await call("reminder_cancel", { id });
    expect(r.structuredContent.summary).toContain("Refreshing the account will not create it again");
    const out = await sync.run(T0 + 60);
    expect(by(out, "T-usual on card ending 0001")).toMatchObject({ action: "suppressed" });
    expect(rt.store.list(true).filter((x) => x.subject?.kind === "title")).toHaveLength(0);
  });

  it("a user-provided reminder can say which expiry it is, without being linked", async () => {
    const { call } = await connectWithLinked();
    const r = await call("reminder_create", { title: "Card renewal", type: "before_date", date: "2027-03-10", days_before: 7, expiry_of: "support" });
    expect(r.structuredContent.reminder).toMatchObject({ dateSource: "user-provided", expiryOf: "support", subject: { kind: "support", label: "Card renewal", linkedToAccount: false }, source: null });
    expect(r.structuredContent.summary).toContain("Support (card) expiry date provided by the user");
  });
});
