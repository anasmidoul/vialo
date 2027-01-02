import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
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
    // The rider types the number and presses the button: the answer comes by itself.
    expect(await w.tool("read_page", { waitForRider: true })).toContain("saw nothing new");
    w.did.add("typed-number");
    await until(() => w.hits.includes("AT /saldo"), "the balance");
    expect(await w.tool("read_page", { waitForRider: true })).toContain("Quedan 7 viajes");
  });

  it("asks which card is meant, and opens nothing by a guess", async () => {
    w = await World.create();
    expect(await w.tool("open_card", { card: "Málaga", to: "see" })).toMatch(/more than one card fits[^]*\[malaga-metro\]/);
    expect(await w.tool("open_card", { card: "zzz", to: "see" })).toContain("no page to open for that id");
    expect(w.session).toBe(false);
    // The whole name of one card, and only a part of the name of another town's.
    w.options.sites["barcelona-t-mobilitat"] = w.options.sites["x-number"]!;
    writeFileSync(w.config, JSON.stringify(w.options));
    const page = await w.tool("open_card", { card: "mi tjove tarjeta", to: "see" });
    expect(page).toContain("Consulta tu saldo");
    expect(page).toMatch(/also fit [^\n]*\[manresa-bus\]/);
    expect(page).toMatch(/"Disponible" and an active title only mean/);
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
    expect(await w.tool("open_card", { card: "x-half", to: "see" })).toContain("asks for a password");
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
});
