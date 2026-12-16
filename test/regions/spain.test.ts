/**
 * The spain region (docs/spain.md, stage 6): one composition of Catalonia, Madrid and national Renfe, with Renfe read
 * once. Then a SYNTHETIC Barcelona → Madrid door-to-door journey at the real stations' coordinates, planned with
 * spain's own planner settings: bus to Sants, AVE to Puerta de Atocha, walk to Atocha Cercanías, Cercanías, EMT bus.
 * (The same journeys on the real store: scripts/spain-journeys.mts.)
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { RegionConfig, StaticFeedConfig } from "../../src/config/types.js";
import { CsaPlanner } from "../../src/journey/csa.js";
import type { TransitLeg } from "../../src/journey/types.js";
import { spain } from "../../src/regions/spain.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";
import { compileVocabulary, nameTokens } from "../../src/store/text.js";

describe("spain region", () => {
  const feed = (id: string) => spain.staticFeeds.find((f) => f.id === id);

  it("reads Renfe once, from its national files, and Catalonia's and Madrid's own feeds", () => {
    expect(spain.staticFeeds.map((f) => f.id)).toEqual([
      "atm", "renfe-cercanias", "crtm-interurbanos", "crtm-urbanos", "crtm-metro-ligero", "crtm-metro-stations", "emt", "renfe-ld", "ouigo", "alsa",
    ]);
    // Every núcleo, under ROD_: no Rodalies-only or Madrid-only (REN_) slice next to it.
    expect(feed("renfe-cercanias")).toMatchObject({ idPrefix: "ROD_", includeRouteIdPattern: null, nationalLayer: true, trainIdentity: { group: "renfe", rank: 1 } });
    expect(feed("renfe-ld")).toMatchObject({ stopIdPrefix: "ROD_", nationalLayer: true, trainIdentity: { group: "renfe", rank: 2 } });
    expect(spain.staticFeeds.some((f) => f.idPrefix === "REN_")).toBe(false);
    // ATM's copies of Rodalies and of Renfe's AVE are left out; its regionals (fare zones on their stops) stay.
    expect(feed("atm")!.excludeAgencyIds).toEqual(["ROD_1071", "AVE_1071"]);
    for (const id of ["atm", "crtm-interurbanos", "emt"]) expect(feed(id)!.nationalLayer).toBeUndefined();
  });

  it("keeps each network's operators, fares and alert languages", () => {
    const op = (id: string) => spain.operators.find((o) => o.id === id)!;
    expect(op("renfe-rodalies").resolution?.rtScope).toMatchObject({ tripIdPattern: "^51", routeIdPattern: "^51T" });
    expect(op("renfe-cercanias-madrid").resolution?.rtScope).toMatchObject({ tripIdPattern: "^10", routeIdPattern: "^10T" });
    expect(spain.fares?.feedId).toBe("atm");
    expect(spain.operatorLanguages?.["fgc"]).toEqual(["ca", "es", "en"]);
    expect(spain.operatorLanguages?.["renfe-rodalies"]).toEqual(["ca", "es", "en"]);
    expect(spain.operatorLanguages?.["emt-madrid"]).toEqual(["es", "en"]);
    expect(spain.languages?.[0]).toBe("es");
    // One MITRAMS credit for ATM's and the NAP's files.
    expect(spain.attribution?.filter((a) => a.id === "mitrams").map((a) => a.staticFeedIds.sort())).toEqual([["alsa", "atm", "ouigo"]]);
  });

  it("one vocabulary folds Catalan and Spanish forms alike", () => {
    const v = compileVocabulary(spain.stopNameVocabulary);
    expect(nameTokens("Plaza de Cataluña", v)).toEqual(nameTokens("Pl. de Catalunya", v).map((t) => (t === "catalunya" ? "cataluna" : t)));
    expect(nameTokens("calle Alcalá", v)).toEqual(nameTokens("C. Alcala", v));
    expect(nameTokens("Pg. de Gràcia", v)).toEqual(nameTokens("Paseo de Gracia", v));
    expect(nameTokens("Estación de Sants", v)).toEqual(nameTokens("Estació de Sants", v));
    expect(nameTokens("Lérida", v)).toEqual(["lleida"]);
  });

  it("a search inside one area is local; Barcelona–Madrid is not", () => {
    const { areas } = spain.planner;
    expect(areas?.list.map((a) => a.id)).toEqual(["catalonia", "madrid"]);
    // Puigcerdà–Tortosa (about 260 km) stays a Catalan search, as in the catalonia region.
    expect(areas!.localMaxKm).toBeGreaterThanOrEqual(260);
  });
});

// --- synthetic Barcelona → Madrid on spain's planner settings ---

const THU = "20261217";
const TZ = "Europe/Madrid";
const hm = (s: string) => Number(s.slice(0, 2)) * 3600 + Number(s.slice(3, 5)) * 60;
// Real coordinates: Sants, Puerta de Atocha and Atocha Cercanías (125 m apart), Nuevos Ministerios.
const STOPS: Record<string, [string, number, number]> = {
  "TMB_2.1": ["Pl. Espanya", 41.3752, 2.1491],
  "TMB_2.2": ["Estació de Sants", 41.3790, 2.1405],
  ROD_71801: ["Barcelona-Sants", 41.3798632, 2.14101688],
  ROD_04104: ["Camp de Tarragona", 41.1478, 1.2087],
  ROD_60000: ["Madrid-Puerta de Atocha", 40.406442, -3.690886],
  ROD_18000: ["Madrid-Atocha Cercanías", 40.4066191, -3.6894391],
  ROD_18002: ["Madrid-Nuevos Ministerios", 40.4466271, -3.6923468],
  EMT_1: ["Nuevos Ministerios", 40.4459, -3.6916],
  EMT_2: ["Plaza de Castilla", 40.4669, -3.6889],
};
type Trip = { id: string; route: string; stops: Array<[string, string]> };
function gtfs(dir: string, name: string, prefix: string, routes: string[], trips: Trip[]): string {
  const out = join(dir, name);
  mkdirSync(out, { recursive: true });
  const own = Object.entries(STOPS).filter(([id]) => id.startsWith(prefix));
  writeFileSync(join(out, "agency.txt"), `agency_id,agency_name,agency_url,agency_timezone\n${name},${name},https://example.org,${TZ}\n`);
  writeFileSync(join(out, "stops.txt"), "stop_id,stop_name,stop_lat,stop_lon\n" + own.map(([id, [n, lat, lon]]) => `${id.slice(prefix.length)},${n},${lat},${lon}`).join("\n") + "\n");
  writeFileSync(join(out, "calendar.txt"), "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nS,1,1,1,1,1,1,1,20261201,20261231\n");
  writeFileSync(join(out, "routes.txt"), "route_id,agency_id,route_short_name,route_type\n" + routes.map((r) => `${r},${name},${r},2`).join("\n") + "\n");
  writeFileSync(join(out, "trips.txt"), "route_id,service_id,trip_id\n" + trips.map((t) => `${t.route},S,${t.id}`).join("\n") + "\n");
  const st = trips.flatMap((t) => t.stops.map(([s, time], i) => `${t.id},${time}:00,${time}:00,${s.slice(prefix.length)},${i + 1}`));
  writeFileSync(join(out, "stop_times.txt"), "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" + st.join("\n") + "\n");
  return out;
}
const synthetic = (f: StaticFeedConfig): StaticFeedConfig => ({ ...f, sources: [], includeRouteIdPattern: null, excludeAgencyIds: [], hasFares: false, optional: false });
const REGION: RegionConfig = {
  ...spain,
  id: `spain-syn-${Math.random().toString(36).slice(2, 8)}`,
  staticFeeds: ["tmb", "renfe-cercanias", "emt", "renfe-ld"].map((id) =>
    synthetic(spain.staticFeeds.find((f) => f.id === id) ?? { ...spain.staticFeeds.find((f) => f.id === "atm")!, id, idPrefix: "TMB_" }),
  ),
  fares: null,
};
delete REGION.placeCatalogue;

let store: SqliteStore;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "tmcp-spain-"));
  await ingestRegion({
    region: REGION,
    dataDir: dir,
    offline: true,
    feedOverrides: {
      // A bus to Sants; then, in Madrid, a Cercanías that leaves too soon after the AVE (15 min change assumed) and
      // one that does not, and an EMT bus after the 3 h departure window.
      tmb: gtfs(dir, "tmb", "TMB_", ["V7"], [{ id: "V7a", route: "V7", stops: [["TMB_2.1", "07:30"], ["TMB_2.2", "07:40"]] }]),
      "renfe-ld": gtfs(dir, "ld", "ROD_", ["7180160000AV006"], [
        { id: "0306312026-12-15", route: "7180160000AV006", stops: [["ROD_71801", "08:00"], ["ROD_04104", "08:35"], ["ROD_60000", "10:30"]] },
      ]),
      "renfe-cercanias": gtfs(dir, "cer", "ROD_", ["10T0002C1"], [
        { id: "1049X21001C1", route: "10T0002C1", stops: [["ROD_18000", "10:38"], ["ROD_18002", "10:48"]] },
        { id: "1049X21003C1", route: "10T0002C1", stops: [["ROD_18000", "10:50"], ["ROD_18002", "11:00"]] },
      ]),
      emt: gtfs(dir, "emt", "EMT_", ["27"], [{ id: "27a", route: "27", stops: [["EMT_1", "11:10"], ["EMT_2", "11:25"]] }]),
    },
  });
  store = openCurrentStore(REGION.id, dir);
});

const rides = (r: { itineraries: Array<{ legs: Array<{ mode: string }> }> }) =>
  r.itineraries[0]?.legs.filter((l): l is TransitLeg => l.mode === "transit").map((l) => l.tripId);

describe("Barcelona → Madrid on spain's planner settings (synthetic)", () => {
  it("rides bus, AVE, Cercanías and EMT, with the long-distance change time and the Madrid area read past the window", async () => {
    const res = await new CsaPlanner(store, REGION).plan({ from: { kind: "stop", stopId: "TMB_2.1" }, to: { kind: "stop", stopId: "EMT_2" }, date: THU, departSeconds: hm("07:20") });
    expect(rides(res)).toEqual(["TMB_V7a", "LD_0306312026-12-15", "ROD_1049X21003C1", "EMT_27a"]);
    const walks = res.itineraries[0]!.legs.filter((l) => l.mode === "walk").map((l) => l.mode === "walk" && l.to.kind === "stop" && l.to.stopId);
    expect(walks).toEqual(["ROD_71801", "ROD_18000", "EMT_1"]);
    expect(res.notes.map((n) => n.code)).toEqual(expect.arrayContaining(["search-horizon", "transfer-buffer-assumption"]));
  });

  it("a Barcelona search reads only the Catalan area", async () => {
    const req = { from: { kind: "stop" as const, stopId: "TMB_2.1" }, to: { kind: "stop" as const, stopId: "ROD_71801" }, date: THU, departSeconds: hm("07:20") };
    const res = await new CsaPlanner(store, REGION).plan(req);
    expect(rides(res)).toEqual(["TMB_V7a"]);
    expect(res.notes.some((n) => n.code === "search-horizon")).toBe(false);
    // TMB's ride and the AVE's two hops (it calls in Catalonia); not Madrid's Cercanías or EMT.
    expect(res.stats.connectionsFetched).toBe(3);
  });
});
