import { afterEach, describe, expect, it } from "vitest";
import { find, SECRETS, until, World } from "./world.js";

// Each test starts a Chrome of its own. In two files, which run at the same time.
describe("a card in a real Chrome, on an invented operator's site", { timeout: 90_000 }, () => {
  let w: World;
  afterEach(() => w.close());
  const posts = (path: string) => w.hits.filter((h) => h.startsWith(`POST ${path}`)).length;

  it("reads the card after the rider signs in, and leaves nothing behind", async () => {
    w = await World.create();
    expect(await w.tool("open_card", { card: "x-account", to: "see" })).toContain("sign in there");
    expect(await w.tool("read_page")).toContain("asks for a password");
    w.did.add("signed-in");
    await until(() => w.hits.includes("AT /cuenta"), "the account page");
    const account = await w.tool("read_page");
    expect(account).toContain("Saldo: 4,50 €");
    expect(account).toContain("…3456");
    expect(await w.press(account, "Movimientos")).toContain("28/12/2026 Bus 3 -0,85 €");
    expect(await w.tool("close_card")).toContain("Closed");
    expect(posts("/fuera")).toBe(1);
    expect(w.session).toBe(false);
    await until(() => !w.chromes().length, "Chrome and the background process to end", 5_000); // The answer comes just before the last of them ends.
    for (const secret of SECRETS) expect(w.said).not.toContain(secret);
  });

  it("changes nothing without a yes, not twice, and never what is the rider's", async () => {
    w = await World.create();
    w.did.add("signed-in");
    await w.tool("open_card", { card: "x-account", to: "see" });
    await until(() => w.hits.includes("AT /cuenta"), "the account page");
    const account = await w.tool("read_page");
    expect(await w.press(account, "Bloquear")).toContain("Nothing was pressed");
    expect(await w.press(account, "Dar de baja", true)).toContain("that one is the rider's");
    expect(await w.press(account, "Cerrar sesión", true)).toContain("that one is the rider's");
    expect(await w.press(account, "Ayuda", true)).toContain("that one is the rider's");
    expect(posts("/")).toBe(0);
    expect(await w.press(account, "Bloquear", true)).toContain("Tarjeta bloqueada");
    // The page is another one now, so the old number is worth nothing.
    expect(await w.press(account, "Bloquear", true)).toContain("the page has changed");
    expect([posts("/bloqueada"), posts("/baja"), posts("/fuera")]).toEqual([1, 0, 0]);
  });

  it("tops up as far as the bank, where only the rider goes on", async () => {
    w = await World.create();
    w.did.add("signed-in");
    await w.tool("open_card", { card: "x-account", to: "see" });
    await until(() => w.hits.includes("AT /cuenta"), "the account page");
    await w.tool("read_page");
    let page = await w.tool("open_card", { card: "x-account", to: "top-up" });
    expect(await w.tool("write_in_page", { ...find(page, "Tarjeta"), value: "1234 5678 9012 3456" })).toContain("Nothing was written");
    page = await w.tool("write_in_page", { ...find(page, "Importe"), value: "20 €" });
    expect(await w.press(page, "Continuar")).toContain("Nothing was pressed");
    page = await w.press(page, "Continuar", true);
    expect(w.hits.find((h) => h.startsWith("POST /resumen"))).toContain("amount=20");
    expect(page).toContain("Recarga de 20 €");
    expect(await w.press(page, "Pagar", true)).toContain("that one is the rider's");
    expect(await w.press(page, "Cargar saldo", true)).toContain("that one is the rider's");
    const bank = await w.press(page, "Siguiente", true);
    expect(bank).toContain("another site, 127.0.0.1");
    expect(await w.tool("read_page")).toContain("another site, 127.0.0.1");
    expect(w.said).not.toContain("BANK PAGE");
    expect(w.said).not.toContain("4111");
    w.did.add("paid");
    await until(() => w.hits.includes("AT /vuelta"), "the way back from the bank");
    expect(await w.tool("read_page")).toContain("Pase la tarjeta por el lector");
    expect([posts("/directo"), posts("/charged")]).toEqual([1, 0]);
  });
});
