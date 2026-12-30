/**
 * transport_card (src/mcp/tools/cards.ts) over the real card list (src/regions/cards.ts): the list itself, which cards a
 * rider's words may mean, and what an assistant is told to do. No network: the operators' pages were read by hand
 * (docs/cards.md), these tests only keep the entries consistent.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PRODUCTION } from "../../src/card/config.js";
import { vialo } from "../../src/card/mcp.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { cardsById, findCards } from "../../src/mcp/tools/cards.js";
import { CARDS, NATIONAL, type TransportCard } from "../../src/regions/cards.js";
import { catalonia } from "../../src/regions/catalonia.js";

const COMMUNITIES = [
  "Andalucía", "Aragón", "Asturias", "Illes Balears", "Canarias", "Cantabria", "Castilla y León", "Castilla-La Mancha", "Cataluña", "Comunitat Valenciana",
  "Extremadura", "Galicia", "La Rioja", "Comunidad de Madrid", "Región de Murcia", "Navarra", "País Vasco", "Ceuta", "Melilla",
];
const ids = (cards: TransportCard[]) => cards.map((c) => c.id).sort();
const flat = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const list = (words: string) => ids(findCards(words));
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
    expect(c.validOn, "names its transport in the words the matching reads").toMatch(/\b(bus|buses|coach|coaches|metro|trams?|trains?)\b/i);
    if (how === "web" || how === "app" || how === "paused") {
      expect(at, "a top-up by phone or computer needs its page or app").toBeTruthy();
      if (how === "app") expect(signIn).toBeUndefined();
      else if (signIn === undefined) expect(c.unconfirmed, "a page says whether it needs the account").toMatch(/asks for an account was not seen/);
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
    expect(ids(cardsById(c.id))).toEqual([c.id]);
    for (const words of [c.name, ...c.places, ...c.aliases]) {
      expect(cardsById(words), words).toEqual([]);
      expect(list(words)).toContain(c.id);
      expect(list(`${words}, ${c.community}`), c.community).toContain(c.id);
    }
    // Also with a community that is not the town's: riders and assistants mix them up.
    const wrong = c.community === "Cantabria" ? "Melilla" : "Cantabria";
    for (const place of c.places.filter((p) => p !== NATIONAL)) expect(list(`bus de ${place}, ${wrong}`)).toContain(c.id);
  });

  it("each page belongs to its card: the site's name has one of the card's own words", () => {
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
    expect(how("nfc")).toEqual(["alava-bat", "barcelona-amb-t-metropolitana", "barcelona-t-mobilitat", "castello-tucs-mobilis", "castilla-la-mancha-madrid-crtm", "madrid-crtm", "malaga-emt", "valencia-suma-mobilis"]);
    expect(how("app")).toEqual(["alicante-tram-fgv", "benidorm-llorente-bus", "elche-avanza-auesa", "lanzarote-intercity-bus", "ponferrada-smt", "renfe-cercanias-renfe-tu"]);
    expect(how("paused")).toEqual(["zaragoza-avanza-tarjeta-bus"]);
    expect(how("none")).toEqual(["castilla-y-leon-buscyl", "extremadura-tarjeta-movilidad"]);
  });
});

describe("the cards a rider's words may mean", () => {
  it.each([
    ["my Salamanca bus card", ["castilla-y-leon-buscyl", "castilla-y-leon-metropolitano", "salamanca-de-transportes"]],
    ["tarjeta Barik", ["bizkaia-barik"]],
    ["Bilboko metro txartela", ["bizkaia-barik"]],
    ["tarjeta ten más", ["tenerife-ten-mas", "tenerife-ten-mas-movil"]],
    ["SUMA10", ["valencia-suma-mobilis"]], // one word for them, two for us
    ["TUS", ["sabadell-t-sabadell", "santander-tus"]],
    ["T-10/30 Tarragona", ["tarragona-atm"]], // sold in several cities: the town decides
    ["tarjeta oro Pamplona", ["pamplona-tuc"]], // a pass name the town's card does not have as said
    // Towns: old spellings, short names, homonyms.
    ["Tarrasa", ["barcelona-t-mobilitat"]],
    ["mi tarjeta de Hospitalet caducada", ["barcelona-amb-t-metropolitana", "barcelona-t-mobilitat"]],
    ["San Fernando", ["andalucia-consorcios", "madrid-crtm"]], // the one of Cádiz, and "de Henares"
    ["San Fernando, Andalucía", ["andalucia-consorcios"]],
    ["Vélez-Málaga", ["andalucia-consorcios"]], // not Málaga's own card
    ["San Javier, Región de Murcia", ["cartagena-alsa-bonobus", "lorca-limusa", "murcia-alcantarilla-santomera-beniel-monbus", "murcia-bono-murcia", "murcia-interbus-bono-digital", "murcia-interbus-tarjeta"]],
    ["Santa Cruz, Canarias", ["la-palma-tilp", "tenerife-ten-mas"]], // not Santa Cruz de Bezana, in Cantabria
    ["Hellín, Albacete", ["albacete-vectalia"]],
    ["bus urbano de Leganés", ["madrid-crtm"]],
    ["Medina del Campo, Valladolid", ["castilla-y-leon-buscyl", "castilla-y-leon-metropolitano", "valladolid-auvasa"]], // not the train pass that leaves it out
    ["targeta de Lleida amb NFC", ["lleida-atm", "lleida-moventis"]], // "with", not the AMB of Barcelona
    ["tarjeta de persona mayor, Zaragoza", ["zaragoza-avanza-tarjeta-bus", "zaragoza-lazo", "zaragoza-tarjeta-ciudadana"]], // not Isla Mayor, in Sevilla
    ["Monbus Galicia", ["galicia-mobt", "galicia-tmg", "monbus-bonos"]], // not Monbus's city cards elsewhere
    ["Tafalla, Navarra", ["interbus-bonos-navarra-toledo"]], // its only card is a coach pass, not listed under Navarra
    // Town and community.
    ["T-mobilitat, Cataluña", ["barcelona-t-mobilitat"]],
    ["Salamanca, España (Spain)", ["castilla-y-leon-buscyl", "castilla-y-leon-metropolitano", "salamanca-de-transportes"]],
    ["tarjeta caducada de León, Castilla y León", ["castilla-y-leon-buscyl", "castilla-y-leon-metropolitano", "leon-alesa"]],
    ["Palma, Illes Balears", ["la-palma-tilp", "mallorca-tib"]],
    ["bus de Miranda de Ebro, País Vasco", ["alava-bat", "bizkaia-barik", "castilla-y-leon-buscyl", "gipuzkoa-mugi", "miranda-de-ebro-bus-miranda"]], // it is in Castilla y León
    // Trains and coaches between cities.
    ["bus Bilbao-Vitoria", ["alava-bat", "bizkaia-barik", "la-union-burundesa-bono-virtual"]],
    ["bus Madrid-Salamanca", ["abono-unico", "abonos-autobuses-estatales", "avanza-bono-madrid-segovia", "castilla-y-leon-buscyl", "castilla-y-leon-metropolitano", "cevesa-bono-virtual", "jimenez-dorado-bono-virtual", "jimenez-movilidad-abonos", "madrid-crtm", "movelia-bonos", "salamanca-de-transportes"]], // no train pass
    ["autobús interurbano Pamplona", ["interbus-bonos-navarra-toledo", "jimenez-movilidad-abonos", "la-union-burundesa-bono-virtual", "pamplona-tuc"]],
    ["bus ALSA Burgos", ["abonos-autobuses-estatales", "burgos-bonobur", "castilla-y-leon-buscyl", "castilla-y-leon-metropolitano", "movelia-bonos"]],
    ["Avanza Segovia", ["abonos-autobuses-estatales", "avanza-bono-madrid-segovia", "castilla-y-leon-buscyl", "castilla-y-leon-metropolitano", "segovia-avanza"]],
    ["Renfe Madrid", ["abono-unico", "madrid-crtm", "renfe-bono-ave", "renfe-cercanias-renfe-tu", "renfe-regional-avant"]],
    ["abono de tren", ["abono-unico", "renfe-bono-ave", "renfe-cercanias-renfe-tu", "renfe-regional-avant"]],
    ["Barik 60 euros", ["abono-unico", "bizkaia-barik"]], // an amount, or the pass of 60 euros
  ])("%s", (words, expected) => {
    expect(list(words)).toEqual(expected);
  });

  it.each([
    ["abono joven Renfe Madrid", ["madrid-crtm", "renfe-cercanias-renfe-tu"]],
    ["abono joven Hospitalet", ["barcelona-amb-t-metropolitana", "barcelona-t-mobilitat"]],
    ["coach Pamplona", ["interbus-bonos-navarra-toledo", "la-union-burundesa-bono-virtual", "pamplona-tuc"]],
    ["bus Santa Pola-Alicante", ["alicante-tam-mobilis", "elche-santa-pola-elx-rodalia"]],
    ["bus Talavera-Toledo", ["interbus-bonos-navarra-toledo", "talavera-urbanos", "toledo-unauto"]],
    ["bus Santander-Oviedo, Navarra", ["abonos-autobuses-estatales", "asturias-conecta", "cantabria-titc"]], // neither town is there
    ["Iruña-Tudela", ["interbus-bonos-navarra-toledo", "pamplona-tuc", "renfe-regional-avant", "tudela-urbano"]],
    ["high-speed pass Cuenca", ["cuenca-luc", "renfe-bono-ave"]],
    ["Cercanías Girona", ["girona-atm", "renfe-cercanias-renfe-tu", "renfe-regional-avant"]], // these lines need a Regional pass
    ["Barik, Castro Urdiales, Cantabria", ["bizkaia-barik", "cantabria-titc"]],
    ["Monbus Cataluña", ["barcelona-t-mobilitat", "monbus-bonos"]],
    ["bus de La Unión, Región de Murcia", ["la-union-burundesa-bono-virtual", "murcia-interbus-tarjeta"]], // a town and a company
  ])("%s: with the cards that matter, among others", (words, expected) => {
    expect(list(words)).toEqual(expect.arrayContaining(expected));
  });

  it.each([
    ["metro de Málaga", "malaga-metro"],
    ["Sevilla TUSSAM", "sevilla-tussam"],
    ["SUMA Valencia", "valencia-suma-mobilis"],
    ["bus Alacant", "alicante-tam-mobilis"],
    ["bus de Tarragona a Reus", "tarragona-atm"], // the one of both towns
    ["Avant Toledo", "renfe-regional-avant"],
    ["abono único Asturias", "abono-unico"],
    ["Barik Cantabria", "bizkaia-barik"],
    ["bono AVE Madrid-Sevilla", "renfe-bono-ave"],
    ["bus Madrid-Segovia", "avanza-bono-madrid-segovia"],
    ["bus Madrid-Ávila", "jimenez-dorado-bono-virtual"],
    ["bus Logroño-Madrid", "jimenez-movilidad-abonos"],
  ])("%s: the card with more of the words first", (words, id) => {
    expect(findCards(words)[0]!.id).toBe(id);
    expect(findCards(words).length).toBeGreaterThan(1);
  });

  it("a community lists all its cards, also for a town none of them names", () => {
    const of = (community: string) => ids(CARDS.filter((c) => c.community === community));
    for (const [words, community] of [
      ["Catalunya", "Cataluña"], ["bus de Asturias", "Asturias"], ["bus, Castilla y León", "Castilla y León"], ["Comunidad Autónoma de la Región de Murcia", "Región de Murcia"], ["España", NATIONAL],
      ["Ledesma, Castilla y León", "Castilla y León"], ["bus de Barbastro, Aragón", "Aragón"], ["Lucena, Andalucía", "Andalucía"],
      ["Caldes de Malavella, Cataluña", "Cataluña"], // the list has another Caldes
    ] as const) {
      expect(list(words), words).toEqual(of(community));
    }
  });

  it("a pass name never hides the card of the place the rider names, and a town never lists half the country", () => {
    const places = [...new Set(CARDS.flatMap((c) => c.places))].filter((p) => p !== NATIONAL);
    for (const said of ["abono 30 días de", "tarjeta joven de", "T-jove de", "T-10/30 de", "tarjeta oro de", "bono social de", "Avanza", "España,"]) {
      expect(places.filter((place) => !findCards(`${said} ${place}`).some((c) => c.places.includes(place))), said).toEqual([]);
    }
    expect(places.filter((place) => !COMMUNITIES.includes(place) && findCards(place).length > 7)).toEqual([]);
  });

  it("words that name no card or place of the list give none", () => {
    for (const words of ["Lisboa", "Lucena", "tarjeta", "mi bonobús", "the metro card", "ten trip card", "saldo de mi abono", "¿cuál es el saldo de mi tarjeta?", "tarjeta de persona mayor", "la tarjeta de mi comunidad", "Écija recargar online", "recargar mi tarjeta online", ""]) expect(list(words), words).toEqual([]);
    expect(list("Santa Coloma")).not.toContain("tenerife-ten-mas"); // Santa Cruz de Tenerife
  });
});

describe("the answer", () => {
  it("the rider's words: the cards that may be theirs, also when it is only one, and each id leads to its card", async () => {
    for (const words of ["tarjeta Barik", "bonobús de Salamanca", "Zaragoza"]) {
      const { s, text } = await ask(words);
      expect(text).toBe(s.summary);
      expect(s.status, words).toBe("choose");
      expect(ids(s.cards as TransportCard[]), words).toEqual(list(words));
      expect(text).toMatch(/^Cards that may be the rider's\. Call again with the id of theirs[^]*ask them first\. If none is from their town or operator[^]*"España" the passes for trains and coaches between cities[^]*never guess a page:\n- /);
      expect(text).not.toMatch(/How to help the rider|https:/);
      for (const c of s.cards) {
        expect(text).toContain(`[${c.id}]`);
        expect((await ask(c.id)).s, c.id).toMatchObject({ status: "found", cards: [{ id: c.id }] });
      }
    }
    expect((await ask("Zaragoza")).text).toMatch(/\n- Tarjeta Lazo[^\n]* \[zaragoza-lazo\]: city buses, tram[^\n]*\. Top-up: online, without NFC\./);
  });

  it("an id is read however the assistant writes it; with several, it lists those", async () => {
    for (const card of ["[larioja-metropolitano].", "Larioja-Metropolitano", "larioja-metropolitano, La Rioja"]) {
      expect((await ask(card)).s, card).toMatchObject({ status: "found", cards: [{ id: "larioja-metropolitano" }] });
    }
    expect((await ask("zaragoza-lazo or madrid-crtm")).s).toMatchObject({ status: "choose", cards: [{ id: "zaragoza-lazo" }, { id: "madrid-crtm" }] });
  });

  it("without NFC: where to sign in, the page to pay on, and what puts the money on the card", async () => {
    const { s, text } = await ask("salamanca-de-transportes");
    expect(s).toMatchObject({ status: "found", cards: [{ id: "salamanca-de-transportes", topUp: "web" }] });
    expect(text).toBe(s.summary);
    expect(text).toMatch(/Top-up: online, without NFC\./);
    expect(text).toMatch(/- See it: the rider signs in at https:\/\/recargas\.salamancadetransportes\.com\//);
    expect(text).toMatch(/- Top up: https:\/\/recargas\.salamancadetransportes\.com\/.*, signed in\./);
    expect(text).toMatch(/- After paying: .*24 hours.*bus/);
    expect(text).toMatch(/not tried with a real card yet/);
  });

  it("a rider with Vialo also on their computer: the public server sends the assistant to open_card, and that one does not send it to itself", async () => {
    expect((await ask("burgos-bonobur")).text).toContain('call it with "burgos-bonobur"');
    const local = vialo(PRODUCTION), [a, b] = InMemoryTransport.createLinkedPair();
    const there = new Client({ name: "test", version: "0" });
    await Promise.all([local.connect(a), there.connect(b)]);
    for (const card of ["burgos-bonobur", "alicante-tram-fgv"]) { // with and without a page that Vialo opens
      const r = (await there.callTool({ name: "transport_card", arguments: { card } })) as { content: Array<{ text: string }> };
      expect(r.content[0]!.text).not.toContain("If you also have the tool open_card");
    }
    await there.close();
  });

  it("with NFC: the account to read, and no page to pay on", async () => {
    const { s, text } = await ask("barcelona-t-mobilitat");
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

  it("an online top-up that is out of service: says so, and gives no page to pay on now", async () => {
    const { text } = await ask("zaragoza-avanza-tarjeta-bus");
    expect(text).toMatch(/Top-up: in person for now: its online top-up is out of service\./);
    expect(text).toMatch(/- When the online top-up works again: /);
    expect(text).not.toMatch(/- Top up:|- To top up:/);
  });

  it("says it when someone has followed the steps with a real card", async () => {
    const c = CARDS.find((c) => c.id === "salamanca-de-transportes")!;
    const before = c.tried;
    c.tried = "2027-01-15";
    try {
      const { text } = await ask(c.id);
      expect(text).toMatch(/; tried with a real card on 2027-01-15\./);
      expect(text).not.toMatch(/not tried with a real card/);
    } finally {
      c.tried = before;
    }
  });

  it("no card: names the communities, no page, and never repeats what was typed", async () => {
    const { isError, s, text } = await ask("Lisboa 1234567890123");
    expect(isError).toBe(false);
    expect(s.status).toBe("not-found");
    for (const c of COMMUNITIES) expect(text).toContain(c);
    expect(text).toMatch(/Melilla; or with "España" for the passes for trains and coaches between cities\./);
    expect(text).not.toMatch(/https?:|1234567890123/);
    expect((await ask("Salamanca 1234567890123")).text).not.toMatch(/1234567890123/);
    expect((await ask("BONOBÚS de Salamanca")).text).not.toMatch(/BONOBÚS/);
    expect((await ask("x".repeat(121))).isError).toBe(true);
    expect(text).toMatch(/say that Vialo does not know that card, and never guess a page\./);
  });

  it("before it calls the tool, the assistant already reads what it is for and what never to do", async () => {
    expect(client.getInstructions()).toMatch(/transport cards of all Spain \(transport_card/);
    const tool = (await client.listTools()).tools.find((t) => t.name === "transport_card")!;
    expect(tool.description).toMatch(/with the rider's words: it lists the cards that may be theirs\. Then call it with the id of theirs/);
    expect(tool.description).toMatch(/Never ask for or type a password, PIN, ID or card number, and never pay\./);
    expect(JSON.stringify(tool.inputSchema)).toMatch(/then the id of the card from the list.*Never a card number/);
  });

  it.each(CARDS.map((c) => [c.id, c] as const))("%s: reads as sentences, keeps the rider's part to the rider", async (id, c) => {
    const { text } = await ask(id);
    expect(text).toContain(c.name);
    expect(text).not.toMatch(/undefined|\[object|\.\.|\s\.|,,|€/);
    if (c.topUp.at || c.account || c.lookup) expect(text).toMatch(/Never ask for a password, PIN, CVV, ID or card number, never type them, and never press the button that pays/);
    if (c.topUp.at) expect(text).toMatch(c.topUp.after ? /- After paying: / : /- After paying: the operator does not say when the money reaches the card: do not count on it for the next trip\./);
    if (c.topUp.at) expect(/, (signed in|without signing in)\./.test(text), "says whether the page needs the account").toBe(c.topUp.signIn !== undefined);
    expect(text.includes("- To see the card:"), "only when a page shows it").toBe(!!(c.account || c.lookup));
    expect(text.includes("- To top up:"), "only when the rider can pay online now").toBe(!!c.topUp.at && c.topUp.how !== "paused");
    if (c.account || c.lookup) expect(text).toMatch(/- Without that browser, [^]*- Ask the rider before changing anything in the account\./);
    if (text.includes("- To top up:")) expect(text).toMatch(/not in a browser you control, .* say "paid", never "topped up"\./);
    const { at, offers, have, after, elsewhere } = c.topUp;
    for (const fact of [c.validOn, at, offers, have, after, elsewhere, c.balance, ...Object.values(c.account ?? {}), ...Object.values(c.lookup ?? {}), ...(c.notes ?? []), c.unconfirmed, c.checked]) {
      if (fact) expect(text).toContain(fact);
    }
    expect(text).toMatch(/say that Vialo does not know it and send them to the operator: do not guess\./);
    expect(text.length, "short enough to read in one go").toBeLessThan(4_200);
  });
});
