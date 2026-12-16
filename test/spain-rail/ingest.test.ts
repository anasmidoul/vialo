/**
 * spain-rail ingest: the Renfe fixture slice (CC BY 4.0) with the real region config, the station
 * register join, train numbers from trip ids, and the optional NAP feeds (OUIGO/ALSA) skipped without
 * a key or when expired. The OUIGO bundles below are SYNTHETIC (invented ids, names and times).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { spainRail } from "../../src/regions/spain-rail.js";
import { decodeCatalogue, parseCatalogue } from "../../src/store/place-catalogue.js";
import { calendarLastDate, ingestRegion } from "../../src/store/ingest.js";
import { openFeedSource } from "../../src/store/source.js";
import { openCurrentStore } from "../../src/store/sqlite-store.js";
import { buildSpainRailStore, SPAIN_RAIL_DIR, SPAIN_RAIL_FETCHED_AT } from "../helpers/spain-rail-fixture.js";

function syntheticOuigo(endDate: string): string {
  const dir = mkdtempSync(join(tmpdir(), "synthetic-ouigo-"));
  const w = (f: string, rows: string[]) => writeFileSync(join(dir, f), rows.join("\n") + "\n");
  w("agency.txt", ["agency_id,agency_name,agency_url,agency_timezone", "SYN,Synthetic Rail,https://example.invalid,Europe/Madrid"]);
  w("stops.txt", ["stop_id,stop_name,stop_lat,stop_lon", "SA,Synthetic A,40.40,-3.69", "SB,Synthetic B,41.38,2.14"]);
  w("routes.txt", ["route_id,agency_id,route_short_name,route_long_name,route_type", "SR1,SYN,S1,Synthetic A - Synthetic B,2"]);
  w("trips.txt", ["route_id,service_id,trip_id,trip_short_name", "SR1,SV1,ST1,06001"]);
  w("stop_times.txt", ["trip_id,arrival_time,departure_time,stop_id,stop_sequence", "ST1,07:00:00,07:00:00,SA,1", "ST1,09:30:00,09:30:00,SB,2"]);
  w("calendar.txt", ["service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date", `SV1,1,1,1,1,1,1,1,20260101,${endDate}`]);
  return dir;
}

async function ingestWithOuigo(endDate: string) {
  const dir = mkdtempSync(join(tmpdir(), "transit-mcp-spain-ouigo-"));
  mkdirSync(dir, { recursive: true });
  const res = await ingestRegion({
    region: spainRail,
    dataDir: dir,
    offline: true,
    now: SPAIN_RAIL_FETCHED_AT,
    feedOverrides: { "renfe-ld": join(SPAIN_RAIL_DIR, "renfe-ld"), "renfe-cercanias": join(SPAIN_RAIL_DIR, "renfe-cercanias"), ouigo: syntheticOuigo(endDate) },
  });
  return { res, store: openCurrentStore(spainRail.id, dir) };
}

describe("spain-rail ingest (Renfe fixture)", () => {
  it("joins the station register (latin-1 CSV) onto both Renfe feeds' stops", async () => {
    const { ingest, store } = await buildSpainRailStore();
    const cat = ingest.meta.placeCatalogue!;
    expect(cat.rows).toBeGreaterThan(800);
    expect(cat.unmatchedCodes).toBe(0);
    // One Renfe station namespace: a station served by both files is one stop with one register row.
    const atocha = store.stopPlaces!().filter((p) => p.catalogueCode === "18000").map((p) => p.stopId);
    expect(atocha).toEqual(["ROD_18000"]);
    const lines = store.routesServingStops(["ROD_18000"]).map((r) => r.routeId.split("_")[0]);
    expect(new Set(lines)).toEqual(new Set(["LD", "ROD"])); // long-distance and Cercanías trains call there
    const zaragoza = store.stopPlaces!().find((p) => p.stopId === "ROD_04040")!;
    expect(zaragoza).toMatchObject({ municipality: "ZARAGOZA", province: "ZARAGOZA", commercialGroup: "ZARAG" });
  });

  it("decodes Windows-1252 (the register's encoding) and UTF-8", () => {
    const latin1 = Buffer.from([0x22, 0x45, 0x53, 0x50, 0x41, 0xd1, 0x41, 0x22]); // "ESPAÑA" in cp1252
    expect(decodeCatalogue(latin1)).toBe('"ESPAÑA"');
    expect(decodeCatalogue(Buffer.from('"ESPAÑA"', "utf8"))).toBe('"ESPAÑA"');
    const rows = parseCatalogue(spainRail.placeCatalogue!, '"CODIGO";"DESCRIPCION";"POBLACION";"PROVINCIA";"COMUN"\n"7100";"X";"Y";"Z";""\n');
    expect(rows[0]).toMatchObject({ code: "07100", name: "X", group: null });
  });

  it("Cercanías train numbers come from the trip id pattern; LD from trip_short_name", async () => {
    const { store } = await buildSpainRailStore();
    expect(store.getTrip("ROD_3049X23566C1")?.shortName).toBe("23566");
    expect(store.tripsByShortName!("23566").map((t) => t.tripId)).toContain("ROD_3049X23566C1");
    expect(store.getTrip("LD_0043712026-12-16")?.shortName).toBe("00437");
  });

  it("OUIGO and ALSA are optional: no NAP key (offline here) → skipped and reported, Renfe still built", async () => {
    const { ingest } = await buildSpainRailStore();
    expect(ingest.meta.skippedFeeds?.map((s) => [s.feedId, s.reason])).toEqual([
      ["ouigo", "no-usable-source"],
      ["alsa", "no-usable-source"],
    ]);
  });

  it("an expired NAP bundle is not loaded (and says so); a current one is, under its own prefix", async () => {
    const expired = await ingestWithOuigo("20261130");
    expect(expired.res.meta.skippedFeeds?.find((s) => s.feedId === "ouigo")).toMatchObject({ reason: "expired", lastServiceDate: "20261130" });
    expect(expired.store.getStop("OUIGO_SA")).toBeUndefined();
    const current = await ingestWithOuigo("20271231");
    expect(current.res.meta.skippedFeeds?.some((s) => s.feedId === "ouigo")).toBe(false);
    expect(current.store.getStop("OUIGO_SA")?.name).toBe("Synthetic A");
    // trip_short_name is not taken as OUIGO's train number until verified on a current NAP file.
    expect(current.store.getTrip("OUIGO_ST1")?.shortName).toBeNull();
  });

  it("calendarLastDate reads calendar end dates and added calendar_dates", async () => {
    const dir = syntheticOuigo("20270115");
    writeFileSync(join(dir, "calendar_dates.txt"), "service_id,date,exception_type\nSV1,20270301,1\nSV1,20270401,2\n");
    const src = await openFeedSource(dir);
    expect(await calendarLastDate(src, false)).toBe("20270301");
    src.close();
  });
});
