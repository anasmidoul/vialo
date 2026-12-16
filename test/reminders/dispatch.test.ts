import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ReminderDispatcher, type WebhookConfig } from "../../src/reminders/dispatcher.js";
import { RETRY_DELAYS_S, ReminderStore, STALE_CLAIM_S, type NewReminder } from "../../src/reminders/store.js";

const TZ = "Europe/Madrid";
const T0 = Date.parse("2027-01-01T00:00:00Z") / 1000;
const FIRE = Date.parse("2027-01-15T08:00:00Z") / 1000; // 09:00 Madrid, 3 days before 18 Jan
const HOOK: WebhookConfig = { url: "https://hooks.example.test/vialo", token: "secret-token", format: "json" };

const expiry = (over: Partial<NewReminder> = {}): NewReminder => ({
  title: "Renovar la T-usual",
  passName: "T-usual",
  schedule: { type: "before_date", date: "2027-01-18", daysBefore: 3, time: "09:00" },
  timezone: TZ,
  dateSource: "user-provided",
  channels: ["webhook"],
  ...over,
});

function setup(responses: Array<number | Error> = [200], webhook: WebhookConfig | null = HOOK, file = ":memory:") {
  let now = T0;
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.length > 1 ? responses.shift()! : responses[0]!;
    if (r instanceof Error) throw r;
    return new Response(null, { status: r });
  }) as unknown as typeof globalThis.fetch;
  const store = new ReminderStore(file);
  const dispatcher = new ReminderDispatcher({ store, webhook, graceSeconds: 24 * 3600, retentionSeconds: 30 * 86400, now: () => now, fetch });
  return { store, dispatcher, calls, setNow: (t: number) => (now = t), getNow: () => now };
}

describe("reminder store", () => {
  it("an identical active reminder is returned, not duplicated", () => {
    const { store } = setup();
    const a = store.create(expiry(), T0);
    const b = store.create(expiry({ title: "  renovar   la T-USUAL " }), T0);
    expect(b.duplicate).toBe(true);
    expect(b.reminder.id).toBe(a.reminder.id);
    expect(store.activeCount()).toBe(1);
  });

  it("survives a restart: the reminder and its sent state are on disk", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "vialo-rem-")), "reminders.db");
    const first = setup([200], HOOK, file);
    first.store.create(expiry(), T0);
    first.setNow(FIRE + 10);
    await first.dispatcher.tick();
    first.store.close();
    const second = setup([200], HOOK, file);
    second.setNow(FIRE + 60);
    await second.dispatcher.tick();
    expect(second.calls).toHaveLength(0); // not sent again after the restart
    expect(second.store.list(true)[0]!.status).toBe("completed");
    expect(second.store.deliveries(second.store.list(true)[0]!.id)[0]!.status).toBe("delivered");
  });
});

describe("reminder dispatcher (webhook)", () => {
  it("sends nothing before time, then exactly once with an idempotency key", async () => {
    const { store, dispatcher, calls, setNow } = setup();
    const { reminder } = store.create(expiry(), T0);
    setNow(FIRE - 1);
    await dispatcher.tick();
    expect(calls).toHaveLength(0);
    setNow(FIRE + 5);
    await dispatcher.tick();
    await dispatcher.tick();
    expect(calls).toHaveLength(1);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe(`${reminder.id}:${FIRE}`);
    expect(headers.Authorization).toBe("Bearer secret-token");
    expect(calls[0]!.init.redirect).toBe("error");
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ type: "vialo.reminder", title: "Renovar la T-usual", late: false, dateSource: "user-provided", plannedFor: "2027-01-15T08:00:00.000Z" });
    expect(String(body.message)).toContain("not checked against your transport-card account");
    expect(store.deliveries(reminder.id)[0]).toMatchObject({ status: "delivered", attempts: 1 });
    expect(store.get(reminder.id)!.status).toBe("completed");
  });

  it("retries a failing receiver on the backoff schedule, then gives up as failed", async () => {
    const { store, dispatcher, calls, setNow, getNow } = setup([500]);
    const { reminder } = store.create(expiry(), T0);
    setNow(FIRE);
    await dispatcher.tick();
    expect(store.deliveries(reminder.id)[0]).toMatchObject({ status: "pending", attempts: 1, lastError: "HTTP 500" });
    await dispatcher.tick(); // the retry is not due yet
    expect(calls).toHaveLength(1);
    for (const delay of RETRY_DELAYS_S) {
      setNow(getNow() + delay);
      await dispatcher.tick();
    }
    expect(calls).toHaveLength(RETRY_DELAYS_S.length + 1);
    expect(store.deliveries(reminder.id)[0]).toMatchObject({ status: "failed", attempts: RETRY_DELAYS_S.length + 1 });
  });

  it("a network error counts as a failed attempt, and the next one can succeed", async () => {
    const { store, dispatcher, setNow } = setup([new Error("ECONNREFUSED"), 204]);
    const { reminder } = store.create(expiry(), T0);
    setNow(FIRE);
    await dispatcher.tick();
    expect(store.deliveries(reminder.id)[0]).toMatchObject({ status: "pending", lastError: "ECONNREFUSED" });
    setNow(FIRE + RETRY_DELAYS_S[0]!);
    await dispatcher.tick();
    expect(store.deliveries(reminder.id)[0]).toMatchObject({ status: "delivered", attempts: 2 });
  });

  it("found late within the grace period: sent and marked late; past it: recorded as missed, not sent", async () => {
    const late = setup();
    late.store.create(expiry(), T0);
    late.setNow(FIRE + 3 * 3600);
    await late.dispatcher.tick();
    expect(JSON.parse(String(late.calls[0]!.init.body))).toMatchObject({ late: true });

    const missed = setup();
    const { reminder } = missed.store.create(expiry(), T0);
    missed.setNow(FIRE + 25 * 3600);
    await missed.dispatcher.tick();
    expect(missed.calls).toHaveLength(0);
    expect(missed.store.deliveries(reminder.id)[0]!.status).toBe("missed");
  });

  it("a claim left by a process that died mid-send is released and sent", async () => {
    const { store, dispatcher, calls, setNow } = setup();
    const { reminder } = store.create(expiry(), T0);
    setNow(FIRE);
    store.advance(FIRE, 86400, ["webhook"]);
    expect(store.claimDue(FIRE, 10)).toHaveLength(1); // claimed, then "crash": never marked
    setNow(FIRE + 60);
    await dispatcher.tick();
    expect(calls).toHaveLength(0); // the claim is still fresh
    setNow(FIRE + STALE_CLAIM_S + 61);
    await dispatcher.tick();
    expect(calls).toHaveLength(1);
    expect(store.deliveries(reminder.id)[0]!.status).toBe("delivered");
  });

  it("a recurring reminder gets one delivery per occurrence", async () => {
    const { store, dispatcher, calls, setNow } = setup();
    store.create(expiry({ title: "Validar", schedule: { type: "recurring", repeat: "daily", time: "08:00" } }), T0);
    for (let day = 0; day < 3; day++) {
      setNow(T0 + day * 86400 + 12 * 3600);
      await dispatcher.tick();
    }
    expect(calls).toHaveLength(3);
  });

  it("text format: plain body and an encoded Title header for accented titles", async () => {
    const { store, dispatcher, calls, setNow } = setup([200], { ...HOOK, format: "text", token: null });
    store.create(expiry({ title: "Renovació T-usual" }), T0);
    setNow(FIRE);
    await dispatcher.tick();
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Title).toBe(`=?UTF-8?B?${Buffer.from("Renovació T-usual").toString("base64")}?=`);
    expect(headers.Authorization).toBeUndefined();
    expect(String(calls[0]!.init.body)).toMatch(/^Renovació T-usual \(T-usual\)\. Planned for/);
  });

  it("a calendar-only reminder is never posted, and still completes", async () => {
    const { store, dispatcher, calls, setNow } = setup();
    const { reminder } = store.create(expiry({ channels: ["calendar"] }), T0);
    setNow(FIRE + 10);
    await dispatcher.tick();
    expect(calls).toHaveLength(0);
    expect(store.deliveries(reminder.id)).toHaveLength(0);
    expect(store.get(reminder.id)!.status).toBe("completed");
  });

  it("a changed schedule drops unsent deliveries and does not re-send past occurrences", async () => {
    const { store, dispatcher, calls, setNow } = setup([500]);
    const { reminder } = store.create(expiry(), T0);
    setNow(FIRE);
    await dispatcher.tick();
    expect(store.deliveries(reminder.id)[0]!.status).toBe("pending");
    store.update(reminder.id, { title: reminder.title, passName: reminder.passName, channels: ["webhook"], schedule: { type: "before_date", date: "2027-01-18", daysBefore: 1, time: "09:00" } }, FIRE + 1);
    expect(store.deliveries(reminder.id)).toHaveLength(0);
    setNow(FIRE + RETRY_DELAYS_S[0]!);
    await dispatcher.tick();
    expect(calls).toHaveLength(1);
  });

  it("forgets finished reminders after the retention period", async () => {
    const { store, dispatcher, setNow } = setup();
    store.create(expiry(), T0);
    setNow(FIRE + 10);
    await dispatcher.tick();
    expect(store.list(true)).toHaveLength(1);
    setNow(FIRE + 31 * 86400);
    await dispatcher.tick();
    expect(store.list(true)).toHaveLength(0);
  });
});
