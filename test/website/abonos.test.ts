import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Guards for the static website (website/*.html): the Abonos page must stay honest about what exists,
// and every page must follow the site's rules (clean URLs, no uppercase letter-spaced labels).
const page = (name: string) => readFileSync(new URL(`../../website/${name}`, import.meta.url), "utf8");
const PAGES = ["index.html", "privacidad.html", "abonos.html"];
const abonos = page("abonos.html");
const text = abonos
  .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "")
  .replace(/<[^>]+>/g, " ")
  .replace(/\s+/g, " ");

describe("website: Abonos page", () => {
  it("says plainly that account integration is not available and depends on official integration", () => {
    expect(text).toContain("Todavía no está disponible");
    expect(text).toContain("La conexión con cuentas de T-mobilitat no está disponible y depende de una integración oficial que todavía no existe");
    expect(abonos.match(/Sin acceso oficial hoy/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it("does not imply an integration or a partnership is underway", () => {
    expect(text).toContain("No hay ningún acuerdo ni conversación en curso con la ATM, TMB ni ningún operador");
    expect(text).not.toMatch(/pendiente de integración|integración en curso|en negociación|Cómo lo haremos|Así funcionará/i);
  });

  it("claims no endorsement or partnership", () => {
    expect(text).toContain("Vialo no es un producto oficial de la ATM ni de la T-mobilitat, y ninguno de ellos lo respalda");
    expect(text).not.toMatch(/en colaboración con|con el apoyo de|partner oficial|socio oficial|avalado por|respaldado por la ATM/i);
  });

  it("shows no amounts, balances or successful transactions", () => {
    expect(text).not.toMatch(/\d\s?€|€\s?\d|\d+[.,]\d{2}\s?(€|eur)/i);
    expect(text).not.toMatch(/saldo|recarga realizada|pago realizado|compra realizada|completada con éxito|operación completada/i);
    // the illustrative conversation is labelled as such and stops at "pending in the official channel"
    expect(text).toContain("Ilustración del flujo previsto · aún no disponible");
    expect(text).toContain("Pendiente en el canal oficial");
  });

  it("lists every operation state, and ties 'completada' to official confirmation", () => {
    for (const s of ["Preparada", "Esperando tu confirmación", "Pendiente en el canal oficial", "Pago pendiente", "Completada", "Fallida", "Rechazada", "Caducada", "Desconocida"]) {
      expect(text).toContain(s);
    }
    expect(text).toContain("Vialo nunca dirá que una operación ha salido bien sin una confirmación del sistema oficial");
  });

  it("keeps content visible without JavaScript (reveal styles apply only under .js)", () => {
    expect(abonos).toMatch(/\.js \.rv\{opacity:0/);
    expect(abonos.match(/\.rv\{opacity:0/g)?.length).toBe(abonos.match(/\.js \.rv\{opacity:0/g)?.length);
  });
});

describe("website: all pages", () => {
  it.each(PAGES)("%s links internally by clean paths only (never .html)", (name) => {
    const hrefs = [...page(name).matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
    for (const h of hrefs.filter((h) => !/^(https?:|mailto:|data:|#)/.test(h))) {
      expect(h).toMatch(/^\/(privacidad|abonos)?$/);
    }
  });

  it.each(PAGES)("%s has no uppercase letter-spaced label typography", (name) => {
    expect(page(name)).not.toMatch(/text-transform:\s*uppercase/i);
  });

  it.each(["index.html", "privacidad.html"])("%s links to the Abonos page", (name) => {
    expect(page(name)).toContain('<a href="/abonos">Abonos</a>');
  });
});
