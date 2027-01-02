import { afterEach, describe, expect, it } from "vitest";
import { find, SECRETS, until, World } from "./world.js";

// Each test starts a Chrome of its own. In two files, which run at the same time.
describe("a card in a real Chrome, on an invented operator's site", { timeout: 90_000 }, () => {
  let w: World;
  afterEach(() => w.close());
  const posts = (path: string) => w.hits.filter((h) => h.startsWith(`POST ${path}`)).length;

  it("reads the card after the rider signs in, and leaves nothing behind", async () => {
    w = await World.create();
    const opening = w.tool("open_card", { card: "x-account", to: "see" });
    await until(() => w.hits.includes("AT /login"), "the sign-in page");
    w.did.add("signed-in");
    const account = await opening; // Nobody had to say that they were in.
    expect(account).toContain("Saldo: 4,50 €");
    expect(account).toContain("…3456");
    expect(await w.press(account, "Movimientos")).toContain("28/12/2026 Bus 3 -0,85 €");
    expect(await w.tool("close_card")).toContain("Closed");
    expect(posts("/fuera")).toBe(1);
    expect(w.session).toBe(false);
    await until(() => !w.chromes().length, "Chrome and the background process to end", 5_000); // The answer comes just before the last of them ends.
    for (const secret of SECRETS) expect(w.said).not.toContain(secret);
  });

  it("gets behind a menu to the end of a title without asking the rider, and quickly", async () => {
    w = await World.create();
    w.did.add("signed-in");
    const first = await w.tool("open_card", { card: "x-menu", to: "see" });
    expect(first).toContain("T-jove: Disponible");
    const start = Date.now();
    const menu = await w.tool("look_behind", find(first, "Accions"));
    expect(menu).toMatch(/Needs a yes[^\n]*Bloquejar targeta/);
    expect(await w.tool("look_behind", find(menu, "Bloquejar"))).toContain("Nothing was pressed");
    const detail = await w.tool("look_behind", find(menu, "Detall de la targeta"));
    expect(detail).not.toContain("09/11/2026");
    expect(await w.tool("look_behind", find(detail, "Recarregar"))).toContain("Nothing was pressed");
    expect(await w.tool("look_behind", find(detail, "+ Info"))).toContain("Vàlid fins: 09/11/2026");
    // Three that open and two that are refused. It was some five waits of quietMs for each one, and they add up to the rider's wait.
    expect(Date.now() - start).toBeLessThan(w.options.quietMs * 14);
    expect(posts("/bloqueada")).toBe(0);
    // This page has no button to sign out: that of the first page is pressed.
    expect(await w.tool("close_card")).not.toContain("not certain");
    expect(posts("/fuera")).toBe(1);
  });

  it("goes on waiting for a slow rider, without asking them for anything, and after some minutes lets them be", async () => {
    w = await World.create({ riderMs: 1_200 });
    const first = await w.tool("open_card", { card: "x-account", to: "see" });
    expect(first).toContain("asks for a password");
    expect(first).toContain("Call read_page again now, without writing anything");
    expect(first).not.toMatch(/ana@example|s3cret/);
    for (let i = 0; i < 6; i++) expect(await w.tool("read_page")).toContain("without writing anything");
    expect(await w.tool("read_page")).toContain("the window stays open");
    w.did.add("signed-in");
    await until(() => w.hits.includes("AT /cuenta"), "the account page");
    let page = "";
    for (let i = 0; i < 9 && !page.includes("Saldo"); i++) page = await w.tool("read_page");
    expect(page).toContain("Saldo: 4,50 €");
    expect(page).not.toContain("without writing anything");
  });

  it("does not take a step of the sign-in for the account: a mail first, then a password, then a code", async () => {
    w = await World.create({ riderMs: 20_000 });
    let page: string | undefined;
    const opening = w.tool("open_card", { card: "x-steps", to: "see" }).then((text) => { page = text; });
    for (const [at, step] of [["/correo", "mail"], ["/login", "signed-in"], ["/codigo", "code"]] as const) {
      await until(() => w.hits.includes(`AT ${at}`), at);
      await new Promise((r) => { setTimeout(r, 1_200); }); // Longer than a page must stand still.
      expect(page).toBeUndefined();
      w.did.add(step);
    }
    await opening;
    expect(page).toContain("28/12/2026 Bus 3 -0,85 €"); // This account shows no button to sign out.
  });

  it("goes to the sign-in form by itself where the site only has a button for it, also under a notice", async () => {
    w = await World.create({ riderMs: 20_000 });
    const opening = w.tool("open_card", { card: "x-enter", to: "see" });
    await until(() => w.hits.includes("AT /login"), "the form");
    w.did.add("signed-in");
    expect(await opening).toContain("Saldo: 4,50 €");
  });

  it("waits while another site proves who the rider is, and reads nothing there", async () => {
    w = await World.create({ riderMs: 20_000 });
    const opening = w.tool("open_card", { card: "x-elsewhere", to: "see" });
    await until(() => w.hits.includes("AT /identidad"), "the other site");
    await new Promise((r) => { setTimeout(r, 1_500); });
    w.did.add("signed-in");
    expect(await opening).toContain("Saldo: 4,50 €");
    expect(w.said).not.toContain("WHO ARE YOU");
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
    expect(await w.tool("read_page", { waitForRider: true })).toContain("Pase la tarjeta por el lector");
    expect([posts("/directo"), posts("/charged")]).toEqual([1, 0]);
  });
});
