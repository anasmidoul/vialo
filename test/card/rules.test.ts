import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPersonalNumber, keepsCard, maskNumbers, risk, riskyChoice, showsSavedCard } from "../../src/card/risk.js";
import { GUIDES } from "../../src/regions/card-guides.js";
import { REFUSED, SITES } from "../../src/regions/card-sites.js";
import type { Control } from "../../src/card/look.js";
import { parse } from "../../src/card/daemon.js";
import { CARDS } from "../../src/regions/cards.js";

const of = (name: string, more: Partial<Control> = {}) => risk({ number: 1, name, hint: "", kind: "button", off: false, toggle: false, outside: false, barred: false, under: "", acts: false, ...more });

describe("which buttons are whose", () => {
  // Words of the operators' own pages, read on 30 December 2026.
  it.each(["Pagar", "Pagar ahora", "Realizar el pago", "Pago con tarjeta", "Recargar con Bizum", "Finalizar compra", "Comprar", "Cargar", "Carregar", "CARGAR SALDO", "Pay now", "Iniciar sesión", "Acceso con contraseña",
    "Cerrar sesión", "Tanca la sessió", "Desconnecta't", "Surt", "Crear cuenta", "Dar de Baja", "Eliminar cuenta", "Recarga automática", "Guardar tarjeta bancaria", "Domiciliación", "Transferir saldo", "Cambiar mis datos",
    "Confirmar Recàrrega", "Realitzar recàrrega", "Finalitza la compra", "Eliminar el meu compte", "Donar-me de baixa", "Pechar a conta", "Kontua ezabatu", "Abonar 20 €", "Solicitar la baja", "Baja de usuario", "Entrar sin contraseña"])("leaves \"%s\" to the rider", (name) => {
    expect(of(name)).toBe("never");
  });
  it.each(["Recargar", "Continuar", "Siguiente", "Confirmar datos", "Bloquear tarjeta", "Eliminar Tarjeta", "Añadir tarjeta", "Aceptar", "Something nobody knows", "Recargar sin registro", "Abono 10 viajes", ""])("asks before \"%s\"", (name) => {
    expect(of(name)).toBe("yes");
  });
  it.each(["Ver saldo", "Consultar", "Movimientos", "Volver", "Rechazar cookies"])("presses \"%s\"", (name) => {
    expect(of(name)).toBe("free");
  });
  // The first one is of T-mobilitat, where the end of a title stands behind it: a rider was asked twice for a yes to open it.
  it.each(["Accions", "Accions targeta 1234", "Más opciones", "Les meves targetes", "Mis títulos", "Mi tarjeta", "Historial de recàrregues", "Últimas validaciones", "Movimientos y recargas", "Detall", "Veure detalls", "Caducitat", "El meu compte", "Nire txartelak",
    // Names of the sites, as their help or their own texts write them.
    "Gestionar targetes", "Factures", "Mis tarjetas y datos personales", "Mis títulos", "Gestión de Tarjetas", "Extractos / Facturas", "HISTÓRICO DE USOS", "HISTÓRICO DE RECARGAS", "CARGAR MÁS", "COMPROBAR TARJETA", "Histórico general", "Histórico de compras", "Últimas recargas online", "Ver todo", "Zona personal", "Mis viajes", "Els meus viatges", "Les meves compres", "Els meus Títols Expirats", "Suports físics", "Veure títols expirats", "Consulta de caducitat", "Mis Bonos", "Usos", "Histórico", "Viajes realizados"])("opens \"%s\" to look, without asking", (name) => {
    expect(of(name)).toBe("free");
  });
  it.each(["Tarjeta", "Opciones de pago", "Accions: bloquejar targeta", "Eliminar mis tarjetas", "Cerrar mi cuenta", "Recarga", "Bono 10", "Compra", "Compra tu bono", "ANULAR BONO", "Emitir factura", "Consultar PIN"])("does not take \"%s\" for a part of the account", (name) => {
    expect(of(name)).not.toBe("free");
  });
  it("while the rider only asks about the card, opens what has a name that nobody foresaw, and still nothing that changes, buys or orders", () => {
    const looking = (name: string, more: Partial<Control> = {}) => risk({ number: 1, name, hint: "", kind: "button", off: false, toggle: false, outside: false, barred: false, under: "", acts: false, ...more }, true);
    for (const name of ["+ Info", "+Info", "i", "T-jove FM/FN", "Bono 10", "Something nobody knows", 'no words, sign "icon info"', 'no words, sign "chevron down", under "T-jove"']) expect(looking(name), name).toBe("free");
    for (const name of ["Bloquejar targeta", "Recarregar", "Renovar", "Comprar títol", "Actualitza tarifa", "Activar", "Eliminar", "Continuar", "Sí", "Acceptar", "Enviar", "T-usual 22,80 €", "Demanar duplicat", "He perdut la targeta", "Alta", "no words", 'no words, under "T-jove"']) expect(looking(name), name).toBe("yes");
    for (const name of ["Pagar", "Comprar", "Tanca la sessió", "Donar-me de baixa", "Consultar PIN"]) expect(looking(name), name).toBe("never");
    expect(looking("+ Info", { acts: true })).toBe("free");
    expect(looking("+ Info", { acts: true, hint: " (Eliminar)" })).toBe("yes");
    expect(looking("Detall", { acts: true })).toBe("yes");
    expect(of("+ Info")).toBe("yes"); // On the way to a payment nothing is guessed.
  });
  it("leaves other sites, sign-in forms and files to the rider, whatever they are called", () => {
    for (const more of [{ outside: true }, { barred: true }, { kind: "file" as const }]) expect(of("Ver saldo", more)).toBe("never");
    expect(of("Mis tarjetas", { kind: "link" })).toBe("free");
    expect(of("Registro de viajes", { kind: "link" })).toBe("free");
    expect(of("20 €", { kind: "choice" })).toBe("free");
    expect(of("Acepto las condiciones", { kind: "choice" })).toBe("yes");
    expect(riskyChoice("Guardar para la próxima vez")).toBe(true);
    for (const tick of ["Deseo almacenar mi tarjeta de crédito", "Desa la targeta per a pròxims pagaments", "Activar recarga automática"]) { expect(of(tick, { kind: "choice" }), tick).toBe("never"); expect(keepsCard(tick)).toBe(true); }
    expect(keepsCard("20 €")).toBe(false);
    for (const last of ["Comprar", "Cargar saldo"]) expect(of(last, { kind: "link" }), last).toBe("yes");
  });
  it("knows a saved bank card when it sees one", () => {
    for (const l of ["Visa **** 1111", "•••• 4242", "Mastercard terminada en 1234", "XXXX-1234", "Visa 4242", "Tarjeta de crédito terminada en 1111", "tu tarjeta que acaba en 1234", "454881xxxxxx0004", "DNI ***4567** Visa **** 1111"]) expect(showsSavedCard([l]), l).toBe(true);
    for (const l of ["Saldo: 4,50 €", "Pago con Visa o Mastercard", "30/12/2026", "Tarjeta 1234 5678 9012 3456", "(Visa) (Mastercard) © 2026 Autobuses", "Visa y Mastercard hasta 1000 €", "DNI ***4567**", "Móvil ******1234"]) expect(showsSavedCard([l]), l).toBe(false);
  });
});

describe("numbers that say who somebody is", () => {
  it("writes none of them, but writes amounts, dates and short codes", () => {
    for (const n of ["1234567890", "3350 1234 5678", "12345678Z", "+34 600 123 456", "4111-1111-1111-1111", "600.123.456"]) expect(isPersonalNumber(n), n).toBe(true);
    for (const n of ["20", "20,00 €", "31/12/2026", "2026-12-31", "10 viajes", "28001"]) expect(isPersonalNumber(n), n).toBe(false);
  });
  it("shortens them for an AI, and leaves balances and dates", () => {
    expect(maskNumbers("Tarjeta 1234 5678 9012 3456, DNI 12345678Z, NIE X1234567L")).toBe("Tarjeta …3456, DNI (ID number), NIE (ID number)");
    expect(maskNumbers("ES9121000418450200051332, 12345678z")).toBe("ES…1332, (ID number)");
    expect(maskNumbers("Suport 38551111, 6251111 i 900123456")).toBe("Suport …1111, …1111 i …3456");
    expect(maskNumbers("20261230 12345678Z 1234567.50 45,1234567")).toBe("20261230 (ID number) 1234567.50 45,1234567");
    expect(maskNumbers("Saldo 14,50 € el 30/12/2026 a las 10:45")).toBe("Saldo 14,50 € el 30/12/2026 a las 10:45");
  });
});

describe("the operators' sites", () => {
  it("are of cards that exist, by https, and start on a host that is read", () => {
    const ids = new Set(CARDS.map((c) => c.id));
    for (const [id, site] of Object.entries(SITES)) {
      expect(ids, id).toContain(id);
      expect(REFUSED, id).not.toContain(id);
      expect(site.http, id).toBeUndefined();
      const starts = [site.see, site.topUp].filter((u) => u !== undefined);
      expect(starts.length, id).toBeGreaterThan(0);
      for (const url of starts.map((u) => new URL(u))) {
        expect(url.protocol, id).toBe("https:");
        expect(site.hosts.some((h) => (h.startsWith(".") ? `.${url.host}`.endsWith(h) : url.host === h)), `${id}: ${url.host}`).toBe(true);
      }
    }
    for (const id of REFUSED) expect(ids).toContain(id);
  });
  it("have a guide for every card that can be seen there, short enough to read first", () => {
    const seen = Object.keys(SITES).filter((id) => SITES[id]!.see).sort();
    expect(Object.keys(GUIDES).sort()).toEqual(seen);
    for (const [id, guide] of Object.entries(GUIDES)) expect(guide.length, id).toBeLessThan(800);
  });
  it("offer a top-up only for cards that have one on the web", () => {
    for (const c of CARDS) if (SITES[c.id]?.topUp) expect(["web", "paused"], c.id).toContain(c.topUp.how);
  });
  it("are the ones that the README names, with its numbers", () => {
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    const sites = Object.values(SITES);
    expect(readme).toContain(`**${sites.length} cards**: ${sites.filter((s) => s.see).length} to see what is on them, ${sites.filter((s) => s.topUp).length} to top up`);
    expect(readme).toContain(`Vialo knows ${CARDS.length} cards. It can open the site of ${sites.length} of them`);
    const [, table = ""] = /### Which cards open\n([^]*?)\n\*\*This is new/.exec(readme) ?? [];
    expect([...table.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]).sort()).toEqual(Object.keys(SITES).sort());
  });
  it("cover every card with a web top-up, or say why not", () => {
    const missing = CARDS.filter((c) => c.topUp.how === "web" && !SITES[c.id]?.topUp && !REFUSED.has(c.id)).map((c) => c.id);
    // One pass sold on the site of each of some ten companies: there is no single page to open.
    expect(missing).toEqual(["abonos-autobuses-estatales"]);
  });
});

it("takes only whole commands from the socket", () => {
  expect(parse("press 4 0123456789abcdef yes")).toEqual({ do: "press", number: 4, stamp: "0123456789abcdef", yes: true });
  expect(parse("fill 5 last 20 euros")).toEqual({ do: "fill", number: 5, stamp: "last", value: "20 euros", yes: false });
  for (const bad of ["", "go", "go https://example.org", "press 0 last", "press 4", "press 4 last maybe", "fill 5 last", "fill 5 last a\u0007b", "eval 1"]) expect(parse(bad), bad).toBeUndefined();
});
