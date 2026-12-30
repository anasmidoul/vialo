import { afterEach, describe, expect, it } from "vitest";
import { find, until, World } from "./world.js";

describe("tabs, the bank and the end of a session, in a real Chrome", { timeout: 90_000 }, () => {
  let w: World;
  afterEach(() => w.close());
  const posts = (path: string) => w.hits.filter((h) => h.startsWith(`POST ${path}`)).length;

  it("sees a payment that the rider starts in a new tab, and its return", async () => {
    w = await World.create();
    expect(await w.tool("open_card", { card: "x-tabs", to: "top-up" })).toContain("Recarga de 20 €");
    w.did.add("rider-pays");
    await until(() => w.hits.includes("GET /pago"), "the bank");
    for (let i = 0; i < 2; i++) expect(await w.tool("read_page")).toContain("Another site, 127.0.0.1");
    w.did.add("paid");
    await until(() => w.hits.includes("GET /vuelta"), "the way back");
    for (let i = 0; i < 2; i++) expect(await w.tool("read_page")).toContain("Recarga aceptada");
    expect(w.said).not.toContain("BANK PAGE");
  });

  it("comes back to the tab that paid, from conditions that were left open in another", async () => {
    w = await World.create();
    await w.tool("open_card", { card: "x-terms", to: "top-up" });
    w.did.add("opens-terms");
    await until(() => w.hits.includes("GET /condiciones"), "the conditions");
    expect(await w.tool("read_page")).toContain("Condiciones");
    w.did.add("goes-to-bank");
    await until(() => w.hits.includes("GET /pago"), "the bank");
    expect(await w.tool("read_page")).toContain("Another site, 127.0.0.1");
    w.did.add("paid");
    await until(() => w.hits.includes("GET /vuelta"), "the way back");
    for (let i = 0; i < 2; i++) expect(await w.tool("read_page")).toContain("Recarga aceptada");
  });

  it("does not leave a bank card form of the operator, nor say yes to a question that pays", async () => {
    w = await World.create();
    expect(await w.press(await w.tool("open_card", { card: "x-form", to: "top-up" }), "Mis datos")).toContain("asks for a bank card");
    expect(await w.tool("open_card", { card: "x-form", to: "see" })).toContain("asks for a bank card");
    await w.tool("close_card");
    const question = await w.press(await w.tool("open_card", { card: "x-confirm", to: "top-up" }), "Recargar", true);
    expect(await w.press(question, "OK", true)).toContain("that one is the rider's");
    expect(posts("/charged")).toBe(0);
  });

  it("does not leave the bank's page when asked for the balance meanwhile", async () => {
    w = await World.create();
    const page = await w.tool("open_card", { card: "x-tabs", to: "top-up" });
    expect(await w.press(page, "Siguiente", true)).toContain("another site, 127.0.0.1");
    expect(await w.tool("open_card", { card: "x-tabs", to: "see" })).toContain("another site, 127.0.0.1");
    w.did.add("paid");
    await until(() => w.hits.includes("GET /vuelta"), "the way back");
    expect(await w.tool("read_page")).toContain("Recarga aceptada");
  });

  it("goes on in another tab when the first one was closed", async () => {
    w = await World.create();
    expect(await w.tool("open_card", { card: "x-tabs", to: "see" })).toContain("Inicio");
    w.did.add("other-tab");
    await until(() => w.hits.includes("GET /cuenta"), "the other tab");
    await new Promise((r) => { setTimeout(r, 800); });
    expect(await w.tool("read_page")).toContain("Saldo: 4,50 €");
    expect(await w.tool("open_card", { card: "x-tabs", to: "top-up" })).toContain("Recarga de 20 €");
  });

  it("says yes to the site's question when it signs out, also if another command comes meanwhile", async () => {
    w = await World.create();
    await w.tool("open_card", { card: "x-asks", to: "see" });
    const closing = w.tool("close_card");
    await new Promise((r) => { setTimeout(r, 150); });
    await w.tool("read_page");
    expect(await closing).not.toContain("not certain");
    expect(posts("/fuera")).toBe(1);
    expect(w.session).toBe(false);
  });

  it("leaves every deciding button to the rider where a bank card is saved, and the tick that saves one", async () => {
    w = await World.create();
    const page = await w.tool("open_card", { card: "x-saved", to: "top-up" });
    expect(await w.press(page, "Adelante", true)).toContain("that one is the rider's");
    expect(await w.tool("press_button", { ...find(page, "almacenar"), riderSaidYes: true })).toContain("that one is the rider's");
    expect([posts("/charged"), posts("/saved")]).toEqual([0, 0]);
    expect(await w.press(page, "Confirmar", true)).toContain("that one is the rider's");
    expect(w.hits).not.toContain("GET /charged");
    expect(await w.press(page, "Movimientos")).toContain("28/12/2026");
  });
});
