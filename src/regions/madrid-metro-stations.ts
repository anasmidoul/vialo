/**
 * Metro de Madrid stations and entrances, as a STOPS-ONLY GTFS directory, from CRTM's open ArcGIS feature service
 * M4_Red (layers 0 Estaciones, 1 Accesos). Build-time, deterministic, strict: any record outside the checked schema
 * fails the run (and the build). No trips, no times: CRTM's Metro timetable expired on 2026-05-27 and is never
 * reconstructed.
 *
 *   node dist/src/regions/madrid-metro-stations.js <outDir>      (or: npx tsx src/regions/madrid-metro-stations.ts <outDir>)
 *
 * Ids follow CRTM's GTFS scheme, so a future valid Metro GTFS replaces this feed cleanly:
 * - a station is `est_4_<n>` (IDESTACION "4_<n>"), or `est_90_<c>` when it belongs to interchange <c>
 *   (MODOINTERCAMBIADOR 90), as in CRTM's last Metro GTFS (518 of its 520 entrances have the same parent);
 * - an entrance is `acc_<IDACCESO>` ("4_<n>_<k>" → acc_4_<n>_<k>), child of its station.
 * Platforms are left out: no trip uses them.
 *
 * wheelchair_boarding (CRTM publishes no code list for these fields; the reading is stated in docs/madrid.md):
 * - station: GRADOACCESIBILIDAD T → 1, N → 2, P (partial) → 0;
 * - entrance: ACCESOMINUSVALIDOS S → 1, N → 2, A → 1, R / empty → 0 (no information). "A" is not documented: it is read
 *   as a lift entrance because 190 of the 191 "A" entrances are named "Ascensor …" by CRTM (2026-12-16).
 * Entrance opening hours (HORAAPERTURA/HORACIERRE) have no GTFS field and are not carried.
 *
 * Licence: CRTM open data ("Powered by CRTM", derived data: "datos explotados"), credited by the Madrid region.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const M4_RED_URL = "https://services5.arcgis.com/UxADft6QPcvFyDU1/arcgis/rest/services/M4_Red/FeatureServer";
/** Comunidad de Madrid bounding box (as the region config): every point must fall inside. */
const BBOX = { minLon: -4.65, minLat: 39.55, maxLon: -2.75, maxLat: 41.2 };
const PAGE = 1000;

type Attrs = Record<string, unknown>;
export interface ArcgisFeature {
  attributes: Attrs;
  geometry?: { x?: unknown; y?: unknown } | null;
}
export interface MetroStationsGtfs {
  files: Record<string, string>;
  counts: {
    stations: number;
    interchanges: number;
    entrances: number;
    entrancesStepFree: number;
    entrancesUnknown: number;
    /** Records with no name and no line (placeholders, e.g. stations not yet open): left out, counted. */
    placeholdersSkipped: number;
    dataDate: string;
  };
}

class SchemaError extends Error {}
const fail = (what: string): never => {
  throw new SchemaError(`M4_Red: unexpected data (${what}); refusing to write a partial feed.`);
};
const strOf = (a: Attrs, k: string, re: RegExp, where: string, nullable = false): string | null => {
  const v = a[k];
  if ((v === null || v === undefined) && nullable) return null;
  if (typeof v !== "string" || !re.test(v)) return fail(`${where}: ${k}=${JSON.stringify(v)?.slice(0, 40)}`);
  return v;
};
const pointOf = (f: ArcgisFeature, where: string): [number, number] => {
  const x = f.geometry?.x;
  const y = f.geometry?.y;
  if (typeof x !== "number" || typeof y !== "number" || x < BBOX.minLon || x > BBOX.maxLon || y < BBOX.minLat || y > BBOX.maxLat) {
    return fail(`${where}: geometry outside the Comunidad de Madrid or missing`);
  }
  return [Math.round(y * 1e6) / 1e6, Math.round(x * 1e6) / 1e6];
};
const csvCell = (v: string | number | null) => {
  const s = v === null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const NAME = /^[^\n\r]{1,120}$/;

/** Pure: ArcGIS features (layer 0 stations, layer 1 entrances) → stops-only GTFS files. Throws on unexpected data. */
export function buildMetroStationsGtfs(stations: ArcgisFeature[], entrances: ArcgisFeature[]): MetroStationsGtfs {
  if (stations.length === 0 || entrances.length === 0) fail("empty layer");
  const stationRows = new Map<string, { name: string; code: string; lat: number; lon: number; wb: number }>();
  const interchanges = new Map<string, { names: Set<string>; pts: Array<[number, number]>; wbs: number[] }>();
  const parentOf = new Map<string, string>();
  let dataDate = "";
  let placeholders = 0;
  const ids = new Set<string>();
  for (const f of stations) {
    const a = f.attributes ?? fail("station without attributes");
    if (a.MODO !== 4) fail(`station MODO=${String(a.MODO)}`);
    const id = strOf(a, "IDESTACION", /^4_\d{1,5}$/, "station")!;
    if (ids.has(id)) fail(`duplicate station ${id}`);
    ids.add(id);
    if ((a.DENOMINACION === null || a.DENOMINACION === undefined) && (a.LINEAS === null || a.LINEAS === undefined || a.LINEAS === "")) {
      placeholders++;
      continue;
    }
    const name = strOf(a, "DENOMINACION", NAME, id)!.trim();
    const grade = strOf(a, "GRADOACCESIBILIDAD", /^[TNP]$/, id, true);
    const date = strOf(a, "FECHAACTUAL", /^\d{8}$/, id, true);
    if (date && date > dataDate) dataDate = date;
    const mode = a.MODOINTERCAMBIADOR;
    if (mode !== null && mode !== undefined && (typeof mode !== "number" || !Number.isInteger(mode))) fail(`${id}: MODOINTERCAMBIADOR`);
    const [lat, lon] = pointOf(f, id);
    const wb = grade === "T" ? 1 : grade === "N" ? 2 : 0;
    if (mode === 90) {
      const c = strOf(a, "CODIGOINTERCAMBIADOR", /^\d{1,5}$/, id)!;
      const parent = `est_90_${c}`;
      const x = interchanges.get(parent) ?? { names: new Set<string>(), pts: [], wbs: [] };
      x.names.add(name);
      x.pts.push([lat, lon]);
      x.wbs.push(wb);
      interchanges.set(parent, x);
      parentOf.set(id, parent);
    } else {
      const sid = `est_${id}`;
      stationRows.set(sid, { name, code: id.slice(2), lat, lon, wb });
      parentOf.set(id, sid);
    }
  }
  const lines = ["stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type,parent_station,wheelchair_boarding"];
  const row = (...c: Array<string | number | null>) => lines.push(c.map(csvCell).join(","));
  for (const [sid, s] of [...stationRows].sort(([a], [b]) => a.localeCompare(b))) row(sid, s.code, s.name, s.lat, s.lon, 1, null, s.wb);
  for (const [sid, x] of [...interchanges].sort(([a], [b]) => a.localeCompare(b))) {
    // Derived: the members' published name(s) and their centroid; the interchange is step-free only if every member is.
    const lat = Math.round((x.pts.reduce((n, p) => n + p[0], 0) / x.pts.length) * 1e6) / 1e6;
    const lon = Math.round((x.pts.reduce((n, p) => n + p[1], 0) / x.pts.length) * 1e6) / 1e6;
    const wb = x.wbs.every((w) => w === 1) ? 1 : x.wbs.every((w) => w === 2) ? 2 : 0;
    row(sid, null, [...x.names].sort().join(" / "), lat, lon, 1, null, wb);
  }
  const seen = new Set<string>();
  let stepFree = 0;
  let unknown = 0;
  const accRows: Array<[string, string, number, number, string, number]> = [];
  for (const f of entrances) {
    const a = f.attributes ?? fail("entrance without attributes");
    if (a.MODO !== 4) fail(`entrance MODO=${String(a.MODO)}`);
    const id = strOf(a, "IDACCESO", /^4_\d{1,5}_\d{1,6}$/, "entrance")!;
    if (seen.has(id)) fail(`duplicate entrance ${id}`);
    seen.add(id);
    const st = strOf(a, "IDFESTACION", /^4_\d{1,5}$/, id)!;
    if (!id.startsWith(`${st}_`)) fail(`${id}: IDFESTACION ${st} does not match`);
    const parent = parentOf.get(st) ?? fail(`${id}: unknown station ${st}`);
    const name = strOf(a, "DENOMINACION", NAME, id)!.trim();
    const flag = strOf(a, "ACCESOMINUSVALIDOS", /^[SNAR]$/, id, true);
    const [lat, lon] = pointOf(f, id);
    const wb = flag === "S" || flag === "A" ? 1 : flag === "N" ? 2 : 0;
    if (wb === 1) stepFree++;
    if (wb === 0) unknown++;
    accRows.push([`acc_${id}`, name, lat, lon, parent, wb]);
  }
  for (const [sid, name, lat, lon, parent, wb] of accRows.sort(([a], [b]) => a.localeCompare(b))) row(sid, null, name, lat, lon, 2, parent, wb);
  if (!dataDate) fail("no FECHAACTUAL");
  return {
    files: {
      "stops.txt": `${lines.join("\n")}\n`,
      "feed_info.txt": `feed_publisher_name,feed_publisher_url,feed_lang,feed_version\n${csvCell("CRTM (derived: Metro stations and entrances, layer M4_Red)")},https://www.crtm.es,es,${dataDate}\n`,
    },
    counts: { stations: stationRows.size + interchanges.size, interchanges: interchanges.size, entrances: accRows.length, entrancesStepFree: stepFree, entrancesUnknown: unknown, placeholdersSkipped: placeholders, dataDate },
  };
}

/** Every feature of one layer, paged (ArcGIS caps a page at maxRecordCount). */
async function fetchLayer(fetchImpl: typeof fetch, layer: number): Promise<ArcgisFeature[]> {
  const out: ArcgisFeature[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const q = new URLSearchParams({ where: "1=1", outFields: "*", outSR: "4326", orderByFields: "OBJECTID", resultOffset: String(offset), resultRecordCount: String(PAGE), f: "json" });
    const res = await fetchImpl(`${M4_RED_URL}/${layer}/query?${q}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`M4_Red layer ${layer}: HTTP ${res.status}`);
    const body = (await res.json()) as { features?: unknown; exceededTransferLimit?: unknown; error?: unknown };
    if (body.error || !Array.isArray(body.features)) throw new Error(`M4_Red layer ${layer}: not a feature set`);
    out.push(...(body.features as ArcgisFeature[]));
    if (body.exceededTransferLimit !== true || body.features.length === 0) return out;
    if (out.length > 20_000) throw new Error(`M4_Red layer ${layer}: more than 20,000 features`);
  }
}

/** Fetch both layers and write the stops-only feed to `outDir`. */
export async function generateMetroStations(outDir: string, fetchImpl: typeof fetch = fetch): Promise<MetroStationsGtfs["counts"]> {
  const [stations, entrances] = await Promise.all([fetchLayer(fetchImpl, 0), fetchLayer(fetchImpl, 1)]);
  const gtfs = buildMetroStationsGtfs(stations, entrances);
  mkdirSync(outDir, { recursive: true });
  for (const [name, text] of Object.entries(gtfs.files)) writeFileSync(join(outDir, name), text);
  return gtfs.counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const out = process.argv[2];
  if (!out) {
    console.error("usage: madrid-metro-stations <outDir>");
    process.exit(2);
  }
  generateMetroStations(resolve(out)).then(
    (c) => console.error(`Metro stations feed written to ${resolve(out)}: ${JSON.stringify(c)}`),
    (e: unknown) => {
      console.error((e as Error).message);
      process.exit(1);
    },
  );
}
