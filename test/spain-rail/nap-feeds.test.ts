/**
 * OUIGO and ALSA (NAP files 1766 and 1133) loaded next to the Renfe fixture, as the server loads them with NAP_API_KEY.
 * The two bundles are SYNTHETIC (invented ids, names and times): the NAP licence asks that redistributed data keep its
 * licence, so no NAP rows are copied into the repo. Their structure is the real files' of 2026-12-17: ALSA's column
 * order, 16-digit stop ids under "E…" stations, stop_timezone (Canary Islands stops on Atlantic/Canary), times past
 * 24:00, calendar_dates additions and removals, empty trip_short_name; OUIGO's UIC stop ids (0071 + Renfe station
 * code) and "TGV <number>" trip_short_name. Checked: service days, operator attribution, timetable-only labels, the
 * Canary lines left out, and that neither operator ever joins Renfe's train twins.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { ingestRegion, type IngestResult } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";
import { buildSpainRailStore, snapshotFetch, SPAIN_RAIL_DIR, SPAIN_RAIL_FETCHED_AT } from "../helpers/spain-rail-fixture.js";
import { call, type Structured } from "../remote/helpers.js";

function bundle(prefix: string, files: Record<string, string[]>): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  for (const [f, rows] of Object.entries(files)) writeFileSync(join(dir, f), rows.join("\n") + "\n");
  return dir;
}

const ALSA_STOP_A = "0000900000000001"; // 150 m from Madrid-Puerta de Atocha (ROD_60000)
const ALSA_STOP_B = "0000900100000001";
const ALSA_STOP_C = "0000900200000001";

/** ALSA-shaped bundle (columns and id formats of NAP file 1133, 2026-12-17). */
function syntheticAlsa(): string {
  const st = (trip: string, rows: Array<[string, string, string]>) =>
    rows.map(([t, stop, seq], i) => `${trip},${t},${t},${stop},${seq},,${i === rows.length - 1 ? 1 : 0},${i === 0 ? 1 : 0},`);
  return bundle("synthetic-alsa-", {
    "agency.txt": ["agency_id,agency_name,agency_url,agency_timezone,agency_lang,agency_phone,agency_fare_url", "300,Synthetic Coach,http://example.invalid,Europe/Madrid,es,,"],
    "stops.txt": [
      "stop_id,stop_code,stop_name,stop_desc,stop_lat,stop_lon,zone_id,stop_url,location_type,parent_station,stop_timezone",
      "E0000900000000001,,Synthetic Bus Station North,,40.40750000,-3.68950000,00009000,,1,,Europe/Madrid",
      `${ALSA_STOP_A},,Synthetic North,,40.40750000,-3.68950000,00009000,,0,E0000900000000001,`,
      `${ALSA_STOP_B},,Synthetic Middle,,40.20000000,-3.80000000,00009001,,0,,Europe/Madrid`,
      `${ALSA_STOP_C},,Synthetic South,,39.86000000,-4.02000000,00009002,,0,,Europe/Madrid`,
      "0001700000000001,,Synthetic Island A,,28.50000000,-13.86000000,00017000,,0,,Atlantic/Canary",
      "0001700100000001,,Synthetic Island B,,28.05000000,-14.35000000,00017001,,0,,Atlantic/Canary",
    ],
    "routes.txt": [
      "route_id,agency_id,route_short_name,route_long_name,route_desc,route_type,route_url,route_color,route_text_color",
      "90001,300,ALSA - 901,Synthetic North-Synthetic South,,3,http://example.invalid,3fc8eb,ffffff",
      "90002,300,ALSA - L1,L1 Synthetic Island A-Synthetic Island B,,3,http://example.invalid,3fc8eb,ffffff",
    ],
    "trips.txt": [
      "route_id,service_id,trip_id,trip_headsign,trip_short_name,direction_id,block_id,shape_id",
      "90001,000000900009000100000001,000000900009000100000001,Synthetic South,,0,,",
      "90001,000000900009000100000002,000000900009000100000002,Synthetic South,,0,,",
      "90001,000000900009000100000003,000000900009000100000003,Synthetic South,,0,,",
      "90002,000001700009000200000001,000001700009000200000001,Synthetic Island B,,0,,",
    ],
    "stop_times.txt": [
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign,pickup_type,drop_off_type,shape_dist_traveled",
      // daily at 18:50, except on 2026-12-16 (removed in calendar_dates)
      ...st("000000900009000100000001", [["18:50:00", ALSA_STOP_A, "1"], ["19:30:00", ALSA_STOP_B, "2"], ["20:10:00", ALSA_STOP_C, "3"]]),
      // daily at 19:00
      ...st("000000900009000100000002", [["19:00:00", ALSA_STOP_A, "1"], ["19:40:00", ALSA_STOP_B, "2"], ["20:20:00", ALSA_STOP_C, "3"]]),
      // only the night of 2026-12-16 (added in calendar_dates), past midnight
      ...st("000000900009000100000003", [["23:50:00", ALSA_STOP_A, "1"], ["24:20:00", ALSA_STOP_B, "2"], ["24:55:00", ALSA_STOP_C, "3"]]),
      ...st("000001700009000200000001", [["18:50:00", "0001700000000001", "1"], ["19:40:00", "0001700100000001", "2"]]),
    ],
    "calendar.txt": [
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date",
      "000000900009000100000001,1,1,1,1,1,1,1,20260101,20280101",
      "000000900009000100000002,1,1,1,1,1,1,1,20260101,20280101",
      "000000900009000100000003,0,0,0,0,0,0,0,20260101,20280101",
      "000001700009000200000001,1,1,1,1,1,1,1,20260101,20280101",
    ],
    "calendar_dates.txt": ["service_id,date,exception_type", "000000900009000100000001,20261216,2", "000000900009000100000003,20261216,1"],
  });
}

/**
 * OUIGO-shaped bundle (NAP file 1766): one train with the stations and times of Renfe's Alvia 00437 in the fixture
 * (Zaragoza-Delicias 19:52, Camp de Tarragona 21:32, Barcelona-Sants 22:13), as a same-time copy would look.
 */
function syntheticOuigo(): string {
  return bundle("synthetic-ouigo-uic-", {
    "agency.txt": ["agency_id,agency_name,agency_url,agency_timezone", "3780,Synthetic Rail,http://example.invalid,Europe/Paris"],
    "stops.txt": [
      "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,stop_timezone",
      "007104040,SYNTHETIC ZARAGOZA,41.658611,-0.911667,0,,Europe/Amsterdam",
      "007104104,SYNTHETIC TARRAGONA,41.191944,1.272778,0,,Europe/Amsterdam",
      "007171801,SYNTHETIC SANTS,41.379444,2.140555,0,,Europe/Amsterdam",
    ],
    "routes.txt": ["route_id,agency_id,route_short_name,route_long_name,route_type", "1,3780,TGV,SYNTHETIC ZARAGOZA -- SYNTHETIC SANTS,101"],
    "trips.txt": ["trip_id,route_id,service_id,trip_headsign,trip_short_name", "1,1,1,SYNTHETIC SANTS,TGV 6437"],
    "stop_times.txt": [
      "trip_id,stop_sequence,stop_id,arrival_time,departure_time,drop_off_type,pickup_type",
      "1,1,007104040,19:49:00,19:52:00,1,0",
      "1,2,007104104,21:30:00,21:32:00,0,0",
      "1,3,007171801,22:13:00,22:13:00,0,1",
    ],
    "calendar.txt": ["service_id,start_date,end_date,monday,tuesday,wednesday,thursday,friday,saturday,sunday", "1,20261201,20271231,1,1,1,1,1,1,1"],
  });
}

let ingest: IngestResult;
let store: SqliteStore;
let client: Client;
const local = (date: string, hm: string) => Date.parse(`${date}T${hm}:00+01:00`);

async function connect(now: number): Promise<Client> {
  const ctx = new AppContext({ region: spainRail, dataDir: ingest.dbPath.split("/store/")[0]!, now: () => now, realtime: { fetch: snapshotFetch().fetch, env: {} } });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(x);
  const c = new Client({ name: "nap-feeds-test", version: "0" });
  await c.connect(y);
  return c;
}

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "transit-mcp-spain-nap-"));
  ingest = await ingestRegion({
    region: spainRail,
    dataDir: dir,
    offline: true,
    now: SPAIN_RAIL_FETCHED_AT,
    feedOverrides: {
      "renfe-ld": join(SPAIN_RAIL_DIR, "renfe-ld"),
      "renfe-cercanias": join(SPAIN_RAIL_DIR, "renfe-cercanias"),
      "renfe-stations": join(SPAIN_RAIL_DIR, "estaciones.csv"),
      ouigo: syntheticOuigo(),
      alsa: syntheticAlsa(),
    },
  });
  store = openCurrentStore(spainRail.id, dir);
  client = await connect(SPAIN_RAIL_FETCHED_AT);
}, 180_000);
afterAll(() => client?.close());

const rows = (s: Structured, prefix: string) => (s.departures as Structured[]).filter((d) => d.tripId.startsWith(prefix));

describe("OUIGO and ALSA timetables (synthetic bundles with the NAP files' structure)", () => {
  it("both load under their own prefixes; ALSA's Canary Islands trips and stops are left out, with a warning", () => {
    expect(ingest.meta.skippedFeeds ?? []).toEqual([]);
    expect(store.getStop(`ALSA_${ALSA_STOP_A}`)?.name).toBe("Synthetic North");
    expect(store.getStop("ALSA_E0000900000000001")).toBeDefined();
    expect(store.getStop("ALSA_0001700000000001")).toBeUndefined();
    expect(store.getTrip("ALSA_000001700009000200000001")).toBeUndefined();
    const alsa = ingest.meta.feeds.find((f) => f.feedId === "alsa")!;
    expect(alsa.counts).toMatchObject({ tripsKept: 3, tripsFiltered: 1, tripsWithoutStopTimes: 0 });
    expect(alsa.warnings.join(" ")).toMatch(/1 trip\(s\) not loaded: they call at stops in time zone Atlantic\/Canary/);
    expect(store.getStop("OUIGO_007171801")?.name).toBe("SYNTHETIC SANTS");
  });

  it("no train numbers: OUIGO's 'TGV 6437' and ALSA's empty trip_short_name are not stored as numbers", () => {
    expect(store.getTrip("OUIGO_1")?.shortName).toBeNull();
    expect(store.getTrip("ALSA_000000900009000100000002")?.shortName).toBeNull();
  });

  it("an OUIGO train at a Renfe train's stations and times is never its twin; Renfe's own twins are unchanged", async () => {
    const twins = (path: string) =>
      new Database(path, { readonly: true })
        .prepare("SELECT a.trip_id AS a, b.trip_id AS b FROM trip_twins w JOIN trips a ON a.trip_idx = w.trip_idx JOIN trips b ON b.trip_idx = w.twin_idx ORDER BY 1, 2")
        .all() as Array<{ a: string; b: string }>;
    const withNap = twins(ingest.dbPath);
    const renfeOnly = twins((await buildSpainRailStore()).ingest.dbPath);
    expect(renfeOnly.length).toBeGreaterThan(0);
    expect(withNap).toEqual(renfeOnly);
    expect(withNap.some((t) => /^(OUIGO|ALSA)_/.test(t.a) || /^(OUIGO|ALSA)_/.test(t.b))).toBe(false);
    for (const id of ["ouigo", "alsa"]) expect(spainRail.staticFeeds.find((f) => f.id === id)).not.toHaveProperty("trainIdentity");
  });

  it("stop_board: ALSA departures are the operator's, SEGÚN HORARIO, never live; a removed service day is honoured", async () => {
    const r = await call(client, "stop_board", { stop_id: `ALSA_${ALSA_STOP_A}`, language: "es", window_minutes: 60 });
    expect(r.isError).toBe(false);
    const alsa = rows(r.s, "ALSA_");
    // 18:50 is removed on 2026-12-16; 19:00 runs.
    expect(alsa.map((d) => d.scheduledLocal)).toEqual(["19:00"]);
    expect(alsa[0]).toMatchObject({ operatorId: "alsa", dataStatus: "HORARIO", status: "scheduled-only" });
    expect(r.text).toMatch(/19:00\) · SEGÚN HORARIO/);
    expect(r.text).not.toMatch(/EN TIEMPO REAL|ESTIMACIÓN EN VIVO/);
    expect(r.text).toMatch(/MITRAMS/);
    const next = await connect(local("2026-12-17", "18:40"));
    const thu = await call(next, "stop_board", { stop_id: `ALSA_${ALSA_STOP_A}`, language: "es", window_minutes: 60 });
    expect(rows(thu.s, "ALSA_").map((d) => d.scheduledLocal)).toEqual(["18:50", "19:00"]);
    await next.close();
  });

  it("service day: a trip added for 2026-12-16 still leaves at 00:20 on the 17th, on its own service day", async () => {
    const night = await connect(local("2026-12-17", "00:10"));
    const r = await call(night, "stop_board", { stop_id: `ALSA_${ALSA_STOP_B}`, language: "en", window_minutes: 30 });
    const [d] = rows(r.s, "ALSA_000000900009000100000003");
    expect(d).toMatchObject({ scheduledLocal: "00:20", serviceDate: "20261216", status: "scheduled-only" });
    expect(r.text).toMatch(/00:20\) · SCHEDULED/);
    // The next night it does not run.
    const later = await connect(local("2026-12-18", "00:10"));
    const r2 = await call(later, "stop_board", { stop_id: `ALSA_${ALSA_STOP_B}`, language: "en", window_minutes: 30 });
    expect(rows(r2.s, "ALSA_")).toEqual([]);
    await Promise.all([night.close(), later.close()]);
  });

  it("plan_journey: an ALSA leg is timetable-only and carries the boarding-restriction note", async () => {
    const r = await call(client, "plan_journey", { from_stop_id: `ALSA_${ALSA_STOP_A}`, to_stop_id: `ALSA_${ALSA_STOP_C}`, date: "2026-12-16", time: "18:45" });
    expect(r.isError).toBe(false);
    const legs = (r.s.plan.alternatives[0].itinerary.legs as Structured[]).filter((l) => l.mode === "transit");
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ operatorId: "alsa", tripId: "ALSA_000000900009000100000002", serviceDate: "20261216", realtimeDepartureSeconds: null });
    expect(legs[0]!.realtime).toMatchObject({ status: "scheduled-only", reason: "operator-has-no-trip-feed" });
    expect(r.text).toMatch(/those times are scheduled, not confirmed/);
    expect(r.text).toMatch(/set-down or pick-up only/);
    expect(r.text).toMatch(/MITRAMS/);
  });

  it("train_status: Renfe only; an OUIGO number is not found and the answer says OUIGO is not covered", async () => {
    const renfe = await call(client, "train_status", { train_number: "437" });
    expect(renfe.s.trains[0]).toMatchObject({ trainNumber: "00437", product: "Alvia" });
    const ouigo = await call(client, "train_status", { train_number: "6437" });
    expect(ouigo.s.status).toBe("not-found");
    expect(ouigo.text).toMatch(/OUIGO and iryo trains are not covered/);
  });

  it("coverage_report: ALSA and OUIGO loaded as timetables, still with no live capability", async () => {
    const r = await call(client, "coverage_report");
    expect(r.text).not.toMatch(/Timetable '(ouigo|alsa)' NOT loaded/);
    for (const id of ["ouigo", "alsa"]) {
      const op = r.s.operators.find((o: Structured) => o.operatorId === id);
      expect(Object.values(op.capabilities).every((c) => c === "none")).toBe(true);
    }
    expect(r.text).toMatch(/ALSA's Canary Islands lines are left out/);
  });
});
