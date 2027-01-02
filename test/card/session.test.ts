import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { PRODUCTION } from "../../src/card/config.js";
import { find, until, World } from "./world.js";

describe("the terminal, the clock and a Chrome or a site that is slow", { timeout: 90_000 }, () => {
  let w: World;
  afterEach(() => w.close());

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

  it("does not go on with a window that an older Vialo left open", async () => {
    w = await World.create();
    await w.tool("open_card", { card: "x-number", to: "see" });
    const [first] = w.chromes();
    await w.tool("open_card", { card: "x-number", to: "see" });
    expect(w.chromes()).toContain(first); // The same code goes on with it.
    w.options.builtAt++; // The program came back updated; the window did not.
    expect(await w.tool("open_card", { card: "x-number", to: "see" })).toContain("Consulta tu saldo");
    expect(w.chromes()).not.toContain(first);
  });

  it("reads a page that never stands still, and presses what only shows something on it", async () => {
    w = await World.create({ idleMsOfNet: 1_000 });
    const page = await w.tool("open_card", { card: "x-moving", to: "see" });
    expect(page).toContain("+ Info");
    expect(await w.tool("look_behind", find(page, "+ Info"))).toContain("Válido hasta: 09/11/2026");
    // What changes something still needs the very page that was read.
    await w.press(page, "Bloquear tarjeta", true);
    expect(w.hits.join("\n")).not.toContain("/bloqueada");
  }, 60_000);

  it("loads a page once more when its form is missing, and waits for one that is still blank", async () => {
    w = await World.create();
    expect(await w.tool("open_card", { card: "x-late", to: "top-up" })).toContain("write Bono");
    expect(w.hits.filter((h) => h.startsWith("GET /a-medias"))).toHaveLength(2);
    await w.tool("read_page");
    expect(w.hits.filter((h) => h.startsWith("GET /a-medias"))).toHaveLength(2);
    await w.tool("close_card");
    expect(await w.tool("open_card", { card: "x-blank", to: "see" })).toContain("Saldo: 6,00 €");
  }, 60_000);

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

  it("does not wait for requests whose end Chrome never tells: those of a worker, and of a part that moved to another site", async () => {
    w = await World.create();
    const page = await w.press(await w.tool("open_card", { card: "x-parts", to: "see" }), "Ver saldo");
    expect(page).toContain("Saldo: 3,00 €");
    expect(page).not.toContain("STILL LOADING");
    expect(w.hits.some((h) => h.includes("/marco"))).toBe(true);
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
