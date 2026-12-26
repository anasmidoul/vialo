/**
 * transport_card (src/mcp/tools/cards.ts) over the real card list (src/regions/cards.ts): the list itself, which card a
 * rider's words point to, and what an assistant is told to do. No network: the operators' pages were read by hand
 * (docs/cards.md), these tests only keep the entries consistent.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { findCards } from "../../src/mcp/tools/cards.js";
import { CARDS, NATIONAL, type TransportCard } from "../../src/regions/cards.js";
import { catalonia } from "../../src/regions/catalonia.js";

const COMMUNITIES = [
  "Andalucía", "Aragón", "Asturias", "Illes Balears", "Canarias", "Cantabria", "Castilla y León", "Castilla-La Mancha", "Cataluña", "Comunitat Valenciana",
  "Extremadura", "Galicia", "La Rioja", "Comunidad de Madrid", "Región de Murcia", "Navarra", "País Vasco", "Ceuta", "Melilla",
];
const ids = (cards: TransportCard[]) => cards.map((c) => c.id).sort();
/** The id, when one card is a sure answer. */
const found = (words: string) => {
  const { cards, sure } = findCards(words);
  return cards.length === 1 && sure ? cards[0]!.id : "";
};
const links = (c: TransportCard) => [c.topUp.at, c.account?.at, c.lookup?.at].flatMap((s) => s?.match(/https?:\/\/[^\s),]+/g) ?? []);

let client: Client;
beforeAll(async () => {
  // An empty data folder: the tool must answer without any timetable.
  const ctx = new AppContext({ region: catalonia, dataDir: mkdtempSync(join(tmpdir(), "vialo-cards-")), realtime: { offline: true, env: {} } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  client = new Client({ name: "test", version: "0" });
  await client.connect(b);
});
const ask = async (card: string) => {
  const r = await client.callTool({ name: "transport_card", arguments: { card } });
  return { isError: !!r.isError, s: r.structuredContent as { status: string; summary: string; cards: Array<{ id: string }> }, text: (r.content as Array<{ text: string }>)[0]!.text };
};

describe("the card list", () => {
  it("covers every community, Ceuta and Melilla, with unique ids and names", () => {
    expect([...new Set(CARDS.map((c) => c.community))].sort()).toEqual([...COMMUNITIES, NATIONAL].sort());
    expect(new Set(CARDS.map((c) => c.id)).size).toBe(CARDS.length);
    expect(new Set(CARDS.map((c) => c.name)).size).toBe(CARDS.length);
  });

  it.each(CARDS.map((c) => [c.id, c] as const))("%s: complete and consistent", (_id, c) => {
    const { how, at, signIn, offers, have, after, elsewhere } = c.topUp;
    expect(c.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(c.checked).toMatch(/^20\d\d-\d\d-\d\d$/);
    expect(c.validOn, "names its transport: the matching reads it").toMatch(/bus|coach|metro|tram|light rail|train|cercan/i);
    if (how === "web" || how === "app" || how === "paused") {
      expect(at, "a top-up by phone or computer needs its page or app").toBeTruthy();
      expect(typeof signIn, "a page says whether it needs the account").toBe(how === "app" ? "undefined" : "boolean");
    } else {
      expect(at ?? signIn ?? offers ?? have ?? after, "nothing to pay online: no page and no steps").toBeUndefined();
    }
    if (how === "in-person" || how === "nfc") expect(elsewhere, "where it is topped up").toBeTruthy();
    for (const url of links(c)) {
      const u = new URL(url);
      expect(u.protocol + u.username + u.password, url).toBe("https:");
      expect(url, "no session or tracking data in a link").not.toMatch(/jsessionid|[?&](sid|token|utm_|session)/i);
    }
  });

  it.each(CARDS.map((c) => [c.id, c] as const))("%s: found by its id, its name and every place and nickname", (_id, c) => {
    expect(found(c.id)).toBe(c.id);
    for (const words of [c.name, ...c.places, ...c.aliases]) {
      expect(ids(findCards(words).cards), words).toContain(c.id);
      expect(ids(findCards(`${words}, ${c.community}`).cards), `${words}, ${c.community}`).toContain(c.id);
    }
  });

  it("each page belongs to its card: the site's name has one of the card's own words", () => {
    const flat = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (const c of CARDS.filter((c) => c.id !== "abono-unico")) { // sold by Renfe
      const everyday = /^(app|metro|tram|tren|bus|autobus(es)?|bono(s|bus)?|tarjetas?|targeta|recargas?|transportes?|urbanos?|virtual)$/;
      const own = flat([c.id, c.name, ...c.places, ...c.aliases].join(" ")).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !everyday.test(w));
      for (const at of [c.topUp.at, c.account?.at, c.lookup?.at]) {
        for (const [, host] of (at ?? "").matchAll(/(?<![\w/.-])(?:https:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})/gi)) {
          expect(own.some((w) => host!.replace(/[.-]/g, "").toLowerCase().includes(w)), `${c.id}: ${host}`).toBe(true);
        }
      }
    }
  });

  it("the cards that are neither paid on the web nor only in person are the reviewed ones", () => {
    const how = (h: TransportCard["topUp"]["how"]) => ids(CARDS.filter((c) => c.topUp.how === h));
    expect(how("nfc")).toEqual(["alava-bat", "alicante-tram-fgv", "barcelona-amb-t-metropolitana", "barcelona-t-mobilitat", "castello-tucs-mobilis", "castilla-la-mancha-madrid-crtm", "madrid-crtm", "malaga-emt", "valencia-suma-mobilis"]);
    expect(how("app")).toEqual(["benidorm-llorente-bus", "elche-avanza-auesa", "lanzarote-intercity-bus", "ponferrada-smt", "renfe-cercanias-renfe-tu"]);
    expect(how("paused")).toEqual(["burgos-bonobur", "zaragoza-avanza-tarjeta-bus"]);
    expect(how("none")).toEqual(["castilla-y-leon-buscyl", "extremadura-tarjeta-movilidad"]);
  });
});

describe("which card a rider's words point to", () => {
  it.each([
    ["my Salamanca bus card", "salamanca-de-transportes"],
    ["[larioja-metropolitano].", "larioja-metropolitano"], // its words alone do not find it
    ["tarjeta Barik", "bizkaia-barik"],
    ["Bilboko metro txartela", "bizkaia-barik"],
    ["TITC", "cantabria-titc"],
    ["T-usual", "barcelona-t-mobilitat"],
    ["Hola Barcelona card", "barcelona-hola"],
    ["metro de Madrid", "madrid-crtm"],
    ["abono transporte de Madrid", "madrid-crtm"],
    ["San Fernando de Henares, Madrid", "madrid-crtm"],
    ["Palma EMT bus, Mallorca, Illes Balears", "mallorca-tib"],
    ["Vinaròs, Comunitat Valenciana", "terres-ebre-hife-bono-virtual"],
    ["ten+ Tenerife", "tenerife-ten-mas"],
    ["tarjeta ten más", "tenerife-ten-mas"],
    ["Barik 60 euros", "bizkaia-barik"], // an amount is not the pass of 60 euros
    // The operator or the kind of transport tells the cards of one city apart.
    ["Sevilla TUSSAM", "sevilla-tussam"],
    ["metro de Sevilla", "sevilla-metro"],
    ["SUMA Valencia", "valencia-suma-mobilis"],
    ["bus Alacant", "alicante-tam-mobilis"],
    // The same pass name is sold in several cities: the city decides.
    ["T-mes Olot", "girona-atm"],
    ["T-10/30 Tarragona", "tarragona-atm"],
    ["abono 30 días Pamplona", "pamplona-tuc"],
    ["tarjeta oro Pamplona", "pamplona-tuc"], // a pass name its only card does not have
    ["Avant Toledo", "renfe-regional-avant"], // a card of all Spain, whatever the town
    ["Palma, Illes Balears", "mallorca-tib"], // not La Palma, in Canarias
    ["bonobús de León, Castilla y León", "leon-alesa"], // the community's own name is not one more town
    ["Illescas, Castilla-La Mancha", "castilla-la-mancha-madrid-crtm"], // Madrid's card, two of whose fare zones are outside it
    ["Larioja-Metropolitano", "larioja-metropolitano"],
    ["intercity bus Leganés", "madrid-crtm"],
    ["bus de Vélez-Málaga", "andalucia-consorcios"], // not Málaga's own card
    ["bus de Roquetas de Mar, Almería", "andalucia-consorcios"],
  ])("%s", (words, id) => {
    expect(found(words)).toBe(id);
  });

  it.each([
    ["bus de Palma", ["la-palma-tilp", "mallorca-tib"]],
    ["tarjeta Móbilis", ["alicante-tam-mobilis", "castello-tucs-mobilis", "torrevieja-costa-azul-interurbano", "valencia-emt", "valencia-suma-mobilis", "vall-uixo-avsa-bono10"]],
    ["abono mensual Renfe", ["abono-unico", "renfe-cercanias-renfe-tu", "renfe-regional-avant"]],
    ["Santa Cruz, Canarias", ["la-palma-tilp", "tenerife-ten-mas"]], // not Santa Cruz de Bezana, in Cantabria
  ])("%s: several, the assistant must ask", (words, expected) => {
    expect(ids(findCards(words).cards)).toEqual(expected);
  });

  it("a community lists its cards, also for a town none of them names", () => {
    const of = (community: string) => ids(CARDS.filter((c) => c.community === community));
    expect(findCards("Catalunya")).toMatchObject({ sure: true });
    expect(ids(findCards("Catalunya").cards)).toEqual(of("Cataluña"));
    expect(ids(findCards("bus de Asturias").cards)).toEqual(of("Asturias"));
    expect(findCards("bus de Barbastro, Aragón").sure).toBe(false);
    expect(ids(findCards("bus de Barbastro, Aragón").cards)).toEqual(of("Aragón"));
    expect(ids(findCards("bus, Castilla y León").cards)).toEqual(of("Castilla y León"));
    expect(ids(findCards("tarjeta ciudadana, Castilla y León").others)).toEqual(["ponferrada-smt"]); // the same pass name in another of its cities
    // The city of León, whose name the community carries, only when it is named besides.
    expect(ids(findCards("Ledesma, Castilla y León").cards)).toEqual(of("Castilla y León"));
    expect(ids(findCards("Salamanca, Castilla y León").cards)).toEqual(ids(findCards("Salamanca").cards));
    expect(ids(findCards("León, Castilla y León").cards)).toEqual(ids(findCards("León").cards));
  });

  it("a town or name the card does not have: never a sure answer", () => {
    for (const words of ["Hellín, Albacete", "San Fernando, Madrid", "Lisboa metro Barcelona", "Castilla"]) expect(found(words), words).toBe("");
  });

  it("a pass name never hides the card of the town the rider names", () => {
    const towns = [...new Set(CARDS.flatMap((c) => c.places))].filter((p) => ![...COMMUNITIES, NATIONAL].includes(p));
    for (const pass of ["abono 30 días", "tarjeta joven", "T-jove", "T-10/30", "tarjeta oro", "bono social"]) {
      const lost = towns.filter((town) => !findCards(`${pass} de ${town}`).cards.some((c) => c.places.includes(town)));
      expect(lost, pass).toEqual([]);
    }
    expect(towns.filter((town) => !findCards(`${town}, España`).cards.some((c) => c.places.includes(town)))).toEqual([]);
  });

  it("a card named by its own name is never left out for the pass or the town said with it", () => {
    for (const [words, id] of [["abono joven Renfe Madrid", "renfe-cercanias-renfe-tu"], ["abono Avant joven Toledo", "renfe-regional-avant"], ["Barik Renfe Cercanías", "bizkaia-barik"], ["bus gratis Salamanca", "castilla-y-leon-buscyl"]] as const) {
      const { cards, others } = findCards(words);
      expect(ids([...cards, ...others]), words).toContain(id);
      expect(found(words), words).toBe("");
    }
  });

  it.each([
    ["train pass Pamplona", ["pamplona-tuc", "renfe-regional-avant"]],
    ["abono de tren, Comunidad de Madrid", ["madrid-crtm", "renfe-cercanias-renfe-tu"]],
    ["abono de tren", ["renfe-cercanias-renfe-tu", "renfe-regional-avant"]],
    // A transport the town's own card is not valid on.
    ["intercity bus Huesca", ["huesca-urbano"]],
    ["intercity bus Valldoreix", ["sant-cugat-moventis"]], // "not trains, metro or intercity buses"
    ["bus metropolitano de Zaragoza", ["zaragoza-lazo"]],
    ["bus metropolitano de Granada", ["andalucia-consorcios"]],
    ["bus de Calp", ["alicante-tram-fgv"]],
    ["abono joven bonificado Zaragoza", ["zaragoza-lazo"]],
    // "Town, province" is no route between the two.
    ["Talavera, Toledo", ["talavera-urbanos"]],
    ["Marbella, Málaga", ["marbella-avanza"]],
    ["bus de Elche, Alicante", ["elche-avanza-auesa"]],
    ["bus de Torrevieja, Alicante", ["torrevieja-avanza"]],
    // A card named by its own name, with a community that is not its own.
    ["Barik, Castro Urdiales, Cantabria", ["bizkaia-barik", "cantabria-titc"]],
    ["Barik Cantabria", ["bizkaia-barik", "cantabria-titc"]],
    ["bus de La Unión, Región de Murcia", ["murcia-interbus-tarjeta"]],
    ["metro de Málaga, Vélez-Málaga", ["andalucia-consorcios", "malaga-metro"]],
    ["Las Palmas", ["gran-canaria-autgc", "las-palmas-bonoguagua"]],
    ["Chiclana, Cádiz", ["chiclana-bus"]],
    ["Sant Cugat, Barcelona", ["sant-cugat-moventis"]],
    ["Salamanca, España (Spain)", ["salamanca-de-transportes"]],
    ["autobuses municipales", []],
  ])("%s: not sure, and no card of it left out", (words, expected) => {
    const { cards, others } = findCards(words);
    expect(found(words)).toBe("");
    expect(ids([...cards, ...others])).toEqual(expect.arrayContaining(expected));
  });

  it("one shared word is not a match", () => {
    expect(ids(findCards("Santa Coloma").cards)).not.toContain("tenerife-ten-mas"); // Santa Cruz de Tenerife
    const everyday = ["tarjeta metropolitana", "bono 10 viajes tranvía", "abono infantil gratuito", "app tarjeta ciudadana", "tarjeta monedero metropolitana"];
    for (const words of ["Lisboa", "tarjeta", "mi bonobús", "the metro card", "ten trip card", "+", "España", ...everyday]) expect(found(words), words).toBe("");
    for (const words of ["Lisboa", "tarjeta", "mi bonobús", "the metro card", "ten trip card"]) expect(findCards(words).cards, words).toEqual([]);
  });
});

describe("the answer", () => {
  it("without NFC: where to sign in, the page to pay on, and what puts the money on the card", async () => {
    const { s, text } = await ask("bonobús de Salamanca");
    expect(s).toMatchObject({ status: "found", cards: [{ id: "salamanca-de-transportes", topUp: "web" }] });
    expect(text).toBe(s.summary);
    expect(text).toMatch(/Top-up: online, without NFC\./);
    expect(text).toMatch(/- See it: the rider signs in at https:\/\/recargas\.salamancadetransportes\.com\//);
    expect(text).toMatch(/- Top up: https:\/\/recargas\.salamancadetransportes\.com\/.*, signed in\./);
    expect(text).toMatch(/- After paying: .*24 hours.*bus/);
    expect(text).toMatch(/not tried with a real card yet/);
  });

  it("with NFC: the account to read, and no page to pay on", async () => {
    const { s, text } = await ask("T-mobilitat");
    expect(s).toMatchObject({ status: "found", cards: [{ id: "barcelona-t-mobilitat", topUp: "nfc" }] });
    expect(text).toMatch(/Top-up: by phone only with NFC/);
    expect(text).toMatch(/- See it: the rider signs in at https:\/\/t-mobilitat\.cat\//);
    expect(text).not.toMatch(/- Top up:|- To top up:|- After paying:/);
  });

  it("with nothing to open, it says where the card is topped up and nothing about signing in", async () => {
    const { s, text } = await ask("madrid-crtm");
    expect(s.status).toBe("found");
    expect(text).toMatch(/no web page that shows what is on this card was found/);
    expect(text).toMatch(/- Where: /);
    expect(text).not.toMatch(/How to help the rider/);
  });

  it("several cards: asks which one, and each id leads to its card", async () => {
    const { s, text } = await ask("Zaragoza");
    expect(s.status).toBe("choose");
    expect(s.cards.length).toBeGreaterThan(1);
    for (const c of s.cards) {
      expect(text).toContain(`[${c.id}]`);
      expect((await ask(c.id)).s).toMatchObject({ status: "found", cards: [{ id: c.id }] });
    }
    expect(text).toMatch(/ask them first/);
    expect(text).toMatch(/If none is from the rider's town or operator[^]*never guess a page:/);
    // Several sure cards do not hide the town's own one.
    expect(ids((await ask("Renfe Madrid")).s.cards as TransportCard[])).toEqual(["abono-unico", "madrid-crtm", "renfe-cercanias-renfe-tu", "renfe-regional-avant"]);
  });

  it("one card of a town with several: names the others, until the assistant asks by id", async () => {
    const { s, text } = await ask("bus de Málaga");
    expect(s).toMatchObject({ status: "found", cards: [{ id: "malaga-emt" }] });
    expect(text).toMatch(/- Other cards used there: .*\[andalucia-consorcios\].*\[malaga-metro\]/);
    expect((await ask("malaga-emt")).text).not.toMatch(/Other cards used there/);
  });

  it("a town nobody lists, beside one that is listed: offers the card without calling it the rider's", async () => {
    const { s, text } = await ask("Hellín, Albacete");
    expect(s).toMatchObject({ status: "choose", cards: [{ id: "albacete-vectalia" }] });
    expect(text).toMatch(/may fit/);
    expect(text).not.toMatch(/How to help the rider/);
  });

  it("an online top-up that is out of service: says so, and gives no page to pay on now", async () => {
    const { text } = await ask("burgos-bonobur");
    expect(text).toMatch(/Top-up: in person for now: its online top-up is out of service\./);
    expect(text).toMatch(/- When the online top-up works again: /);
    expect(text).not.toMatch(/- Top up:|- To top up:/);
  });

  it("no card: names the communities, no page, and never repeats what was typed", async () => {
    const { isError, s, text } = await ask("Lisboa 1234567890123");
    expect(isError).toBe(false);
    expect(s.status).toBe("not-found");
    for (const c of COMMUNITIES) expect(text).toContain(c);
    expect(text).not.toMatch(/https?:|1234567890123/);
    expect((await ask("Salamanca 1234567890123")).text).not.toMatch(/1234567890123/);
    expect((await ask("BONOBÚS de Salamanca")).text).not.toMatch(/BONOBÚS/);
    expect((await ask("x".repeat(121))).isError).toBe(true);
    expect(text).toMatch(/say that Vialo does not know that card, and never guess a page\./);
  });

  it("before it calls the tool, the assistant already reads what it is for and what never to do", async () => {
    expect(client.getInstructions()).toMatch(/transport cards of all Spain \(transport_card/);
    const tool = (await client.listTools()).tools.find((t) => t.name === "transport_card")!;
    expect(tool.description).toMatch(/Never ask for or type a password, PIN or card number, and never pay\./);
  });

  it.each(CARDS.map((c) => [c.id, c] as const))("%s: reads as sentences, keeps the rider's part to the rider", async (id, c) => {
    const { text } = await ask(id);
    expect(text).toContain(c.name);
    expect(text).not.toMatch(/undefined|\[object|\.\.|\s\.|,,|€/);
    if (c.topUp.at || c.account || c.lookup) expect(text).toMatch(/Never ask for a password, PIN, CVV, ID or card number, never type them, and never press the button that pays/);
    if (c.topUp.at) expect(text).toMatch(c.topUp.after ? /- After paying: / : /- After paying: the operator does not say when the money reaches the card: do not count on it for the next trip\./);
    expect(text.includes("- To see the card:"), "only when a page shows it").toBe(!!(c.account || c.lookup));
    expect(text.includes("- To top up:"), "only when the rider can pay online now").toBe(!!c.topUp.at && c.topUp.how !== "paused");
    if (c.account || c.lookup) expect(text).toMatch(/- Without that browser, [^]*- Ask the rider before changing anything in the account\./);
    if (text.includes("- To top up:")) expect(text).toMatch(/not in a browser you control, .* say "paid", never "topped up"\./);
    const { at, offers, have, after, elsewhere } = c.topUp;
    for (const fact of [c.validOn, at, offers, have, after, elsewhere, c.balance, ...Object.values(c.account ?? {}), ...Object.values(c.lookup ?? {}), ...(c.notes ?? []), c.unconfirmed, c.checked]) {
      if (fact) expect(text).toContain(fact);
    }
    expect(text).toMatch(/say that Vialo does not know it and send them to the operator: do not guess\./);
    expect(text.length, "short enough to read in one go").toBeLessThan(4_000);
  });
});
