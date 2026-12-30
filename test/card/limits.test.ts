import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { PRODUCTION } from "../../src/card/config.js";
import { until, World } from "./world.js";

// Each test starts a Chrome of its own.
describe("what is not the operator's account page, in a real Chrome", { timeout: 90_000 }, () => {
  let w: World;
  afterEach(() => w.close());
  const posts = (path: string) => w.hits.filter((h) => h.startsWith(`POST ${path}`)).length;

  it("reads a public form, without the sign-in form beside it", async () => {
    w = await World.create();
    const page = await w.tool("open_card", { card: "x-number", to: "see" });
    expect(page).toContain("Consulta tu saldo");
    expect(page).not.toMatch(/s3cret|ana@example|1234567890/);
    expect(await w.press(page, "Entrar", true)).toContain("that one is the rider's");
  });

  it("does not read or press a page that asks for a bank card, also on the operator's own site", async () => {
    w = await World.create();
    const page = await w.tool("open_card", { card: "x-bank-card", to: "top-up" });
    expect(page).toContain("asks for a bank card");
    expect(page).not.toMatch(/Total|4111|\[\d/);
    expect(await w.tool("press_button", { page: "0".repeat(16), number: 1, riderSaidYes: true })).toContain("the page has changed");
    expect(posts("/charged")).toBe(0);
  });

  it("knows the three digits by other names, and a sign-in without a form", async () => {
    w = await World.create();
    expect(await w.tool("open_card", { card: "x-ccv", to: "top-up" })).toContain("asks for a bank card");
    await w.tool("close_card");
    const page = await w.tool("open_card", { card: "x-loose", to: "see" });
    expect(page).toContain("Consultar");
    expect(page).not.toMatch(/ana@example|s3cret/);
    expect(await w.press(page, "Entrar", true)).toContain("that one is the rider's");
    expect(posts("/")).toBe(0);
  });

  it("works on a page that is one single form with a closed sign-in box and the logos of bank cards", async () => {
    w = await World.create();
    const page = await w.tool("open_card", { card: "x-whole", to: "see" });
    expect(page).not.toContain("Only the rider");
    await w.press(page, "Consultar", true);
    expect(w.hits.some((h) => h.startsWith("GET /saldo"))).toBe(true);
  });

  it("knows that only one of the two pages needs an account", async () => {
    w = await World.create();
    expect(await w.tool("open_card", { card: "x-half", to: "see" })).toContain("sign in there");
    expect(await w.tool("open_card", { card: "x-half", to: "top-up" })).toContain("Recargar");
  });

  it("does not let a person press by the page that only the AI saw", async () => {
    w = await World.create();
    const { openWindow } = await import("../../src/card/ask.js");
    w.did.add("signed-in");
    await openWindow(w.options, "x-account", "see", true);
    await until(() => w.hits.includes("AT /cuenta"), "the account page");
    await w.run("page");
    await w.press(await w.tool("read_page"), "Movimientos");
    expect((await w.run("press", "1", "--yes")).code).toBe(16);
  });

  it("stops at a check for people", async () => {
    w = await World.create();
    expect(await w.tool("open_card", { card: "x-only-see", to: "see" })).toContain("a check that only a person can pass");
    expect(await w.tool("open_card", { card: "x-only-see", to: "top-up" })).toContain("no page for that");
  });

  it("does the same from a terminal, and keeps such a card from an AI", async () => {
    w = await World.create();
    expect((await w.run("page")).code).toBe(3);
    // The invented cards are in no list of cards, so the window is opened as the command would.
    const { openWindow } = await import("../../src/card/ask.js");
    w.did.add("signed-in");
    await openWindow(w.options, "x-account", "see", false);
    await until(() => w.hits.includes("AT /cuenta"), "the account page");
    const page = await w.run("page");
    expect(page.text).toContain("Saldo: 4,50 €");
    expect(await w.tool("read_page")).toContain("not for an AI");
    expect(await w.tool("close_card")).toContain("not for an AI");
    const number = /\[(\d+): Bloquear/.exec(page.text)![1]!;
    expect((await w.run("press", number)).code).toBe(20);
    expect((await w.run("press", number, "--yes")).text).toContain("Tarjeta bloqueada");
    expect((await w.run("close")).text).toContain("Closed");
    expect(w.session).toBe(false);
  });

  it("closes by itself when nobody uses it", async () => {
    w = await World.create({ idleMs: 3_000 });
    await w.tool("open_card", { card: "x-number", to: "see" });
    await until(() => !w.session && !w.chromes().length, "the session to end");
    expect(await w.tool("read_page")).toContain("No card is open");
  });

  it("says that something can be missing where a request gets no answer, and forgets that request on the next page", async () => {
    w = await World.create({ loadMs: 8_000 });
    const page = await w.press(await w.tool("open_card", { card: "x-busy", to: "see" }), "Actualizar", true);
    expect(page).toContain("Saldo: 2,00 €");
    expect(page).toContain("STILL LOADING");
    const next = await w.press(page, "Movimientos", true);
    expect(next).toContain("28/12/2026");
    expect(next).not.toContain("STILL LOADING");
  });

  it("does not blame the site for a Chrome that starts late or not at all", async () => {
    const chrome = `${tmpdir()}/vialo-chrome-${process.pid}`;
    const starts = async (script: string, mode: number) => {
      rmSync(chrome, { force: true });
      writeFileSync(chrome, script, { mode });
      w = await World.create({ chrome: [chrome] });
      return w.tool("open_card", { card: "x-number", to: "see" });
    };
    try {
      for (const mode of [0o700, 0o600]) { // It ends at once, or it cannot be run.
        expect(await starts("#!/bin/sh\n", mode)).toContain("Chrome could not be started");
        await until(() => !w.session, "the end of the background process");
        await w.close();
      }
      // Later than a page may take.
      const real = PRODUCTION.chrome.find(existsSync)!;
      expect(await starts(`#!/bin/sh\nsleep 21\nexec "${real}" "$@"\n`, 0o700)).toContain("Consulta tu saldo");
    } finally {
      rmSync(chrome, { force: true });
    }
  });
});
