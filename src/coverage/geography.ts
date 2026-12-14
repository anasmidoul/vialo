/**
 * Geographic coverage inventory: which Catalan municipalities have usable public transport data, and of
 * which kind (timetable, live arrivals, disruption alerts, fares). Pure functions; the store reading is in
 * ./store-facts.ts and the CLI in scripts/geo-coverage.ts.
 *
 * Municipality boundaries are an INPUT (the ICGC official layer, CC BY 4.0), never invented here. A stop
 * counts for a municipality only if its coordinates are valid, it lies inside that municipality (no snapping:
 * a stop just across a land border is outside), its position is consistent with its own timetable (implied speeds), and it has scheduled
 * service in the window. Untrusted input: the boundary file is validated field by field.
 */

/** Hops shorter than this are never called implausible (timetable minute rounding, dwell). */
export const PLAUSIBLE_ANY_SPEED_M = 3000;
/** Timetables have minute resolution: a hop is given at least this long. */
export const MIN_HOP_SECONDS = 60;
/** Highest believable average speed between consecutive stops, by GTFS route_type (km/h). */
export function maxSpeedKmh(routeType: number): number {
  if (routeType === 2 || (routeType >= 100 && routeType < 200)) return 350; // rail, incl. high speed
  if (routeType === 1 || routeType === 0 || routeType === 7) return 120;
  return 130; // bus, coach and anything else on roads
}

export interface MunicipalityBoundary {
  code: string;
  name: string;
  comarcaCode: string;
  comarca: string;
  provinceCode: string;
  province: string;
  bbox: [minLon: number, minLat: number, maxLon: number, maxLat: number];
  /** polygons → rings → [lon, lat] points (GeoJSON order). */
  polygons: number[][][][];
}

const str = (v: unknown, field: string): string => {
  if (typeof v !== "string" || v.trim() === "" || v.length > 200) throw new Error(`boundary file: bad or missing '${field}'`);
  return v.trim();
};

function ringOk(r: unknown): r is number[][] {
  return Array.isArray(r) && r.length >= 4 && r.every((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0] as number) <= 180 && Math.abs(p[1] as number) <= 90);
}

/**
 * ICGC "divisions administratives" municipalities (GeoJSON, EPSG:4326, [lon, lat]): one feature per
 * municipality with CODIMUNI, NOMMUNI, CODICOMAR, NOMCOMAR, CODIPROV, NOMPROV. Throws on anything else.
 */
export function parseBoundaries(geojson: unknown): MunicipalityBoundary[] {
  const fc = geojson as { type?: unknown; features?: unknown };
  if (!fc || fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) throw new Error("boundary file: not a GeoJSON FeatureCollection");
  const out: MunicipalityBoundary[] = [];
  const seen = new Set<string>();
  for (const f of fc.features as Array<{ properties?: Record<string, unknown>; geometry?: { type?: unknown; coordinates?: unknown } }>) {
    const p = f?.properties ?? {};
    const code = str(p.CODIMUNI, "CODIMUNI");
    if (!/^\d{6}$/.test(code)) throw new Error(`boundary file: municipality code '${code}' is not 6 digits`);
    if (seen.has(code)) throw new Error(`boundary file: municipality ${code} appears twice`);
    seen.add(code);
    const g = f.geometry;
    const raw = g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : null;
    if (!Array.isArray(raw) || raw.length === 0) throw new Error(`boundary file: municipality ${code} has no (Multi)Polygon geometry`);
    const polygons = raw as unknown[];
    for (const poly of polygons) if (!Array.isArray(poly) || poly.length === 0 || !poly.every(ringOk)) throw new Error(`boundary file: municipality ${code} has an invalid ring`);
    const pts = (polygons as number[][][][]).flat(2);
    const lons = pts.map((q) => q[0]!);
    const lats = pts.map((q) => q[1]!);
    out.push({
      code,
      name: str(p.NOMMUNI, "NOMMUNI"),
      comarcaCode: str(p.CODICOMAR, "CODICOMAR"),
      comarca: str(p.NOMCOMAR, "NOMCOMAR"),
      provinceCode: str(p.CODIPROV, "CODIPROV"),
      province: str(p.NOMPROV, "NOMPROV"),
      bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
      polygons: polygons as number[][][][],
    });
  }
  if (out.length === 0) throw new Error("boundary file: no municipalities");
  return out.sort((a, b) => (a.code < b.code ? -1 : 1));
}

/** Even-odd rule over all rings of a polygon (outer ring and holes alike). */
function inPolygon(rings: number[][][], lon: number, lat: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i] as [number, number];
      const [xj, yj] = ring[j] as [number, number];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

export type Placement = { code: string } | { code: null; reason: "invalid-coordinates" | "outside-boundaries" };

/** The municipality containing a point, else why there is none. */
export function locate(bounds: MunicipalityBoundary[], lat: number, lon: number): Placement {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return { code: null, reason: "invalid-coordinates" };
  for (const m of bounds) {
    const [x0, y0, x1, y1] = m.bbox;
    if (lon < x0 || lon > x1 || lat < y0 || lat > y1) continue;
    if (m.polygons.some((poly) => inPolygon(poly, lon, lat))) return { code: m.code };
  }
  return { code: null, reason: "outside-boundaries" };
}

// --- capabilities -------------------------------------------------------------------------------------

export type LiveLevel = "live-trip-updates" | "live-stop-level-with-user-key" | "scheduled-only";
export type AlertLevel = "live" | "partial" | "unavailable";

/** What an operator's data supports, from the region config and its measured baseline (see store-facts). */
export interface OperatorCapability {
  key: string;
  name: string;
  /** Region operator id, or null for an operator the region does not configure (timetable only). */
  operatorId: string | null;
  /** Route types whose trips get live trip updates (empty: none). */
  liveRouteTypes: number[] | "all";
  live: LiveLevel;
  alerts: AlertLevel;
  note: string;
}

/** One boarding point (location_type 0) as the store has it. */
export interface StopFacts {
  stopId: string;
  lat: number;
  lon: number;
  /** Routes serving the stop with service in the window; operator = OperatorCapability.key. */
  routes: Array<{ routeId: string; routeType: number; operator: string }>;
  /** Timetable hops touching this stop in the window, and how many of them have a believable speed. */
  hops: number;
  plausibleHops: number;
  /** In an integrated fare zone and served by a route of the fare network. */
  fareZone: boolean;
}

export type StopStatus = "usable" | "invalid-coordinates" | "outside-boundaries" | "implausible-position" | "no-scheduled-service";

export function stopStatus(s: StopFacts, placement: Placement): StopStatus {
  if (placement.code === null) return placement.reason;
  if (s.routes.length === 0 || s.hops === 0) return "no-scheduled-service";
  if (s.plausibleHops === 0) return "implausible-position";
  return "usable";
}

// --- inventory ---------------------------------------------------------------------------------------

export interface MunicipalityCoverage {
  code: string;
  name: string;
  comarca: string;
  province: string;
  stops: number;
  routes: number;
  operators: string[];
  timetable: boolean;
  live: LiveLevel | "none";
  liveOperators: string[];
  disruptions: AlertLevel;
  disruptionOperators: string[];
  fares: "supported" | "unknown";
  /** Stops inside it with no scheduled service in the window (e.g. summer-only routes): not counted. */
  stopsWithoutService: number;
  /** Coverage rests on a single stop (worth a human look; small villages often have one stop). */
  singleStop: boolean;
}

export interface AreaSummary {
  code: string;
  name: string;
  municipalities: number;
  withTimetable: number;
  withLive: number;
  withLiveTripUpdates: number;
  withDisruptions: number;
  withFares: number;
  withoutData: number;
}

export interface Inventory {
  municipalities: MunicipalityCoverage[];
  provinces: AreaSummary[];
  comarques: Array<AreaSummary & { province: string }>;
  totals: Omit<AreaSummary, "code" | "name">;
  operators: Array<OperatorCapability & { usableStops: number; municipalities: number; stopsOutsideBoundaries: number }>;
  excluded: Record<Exclude<StopStatus, "usable">, number>;
  implausibleStops: Array<{ stopId: string; operators: string[]; lat: number; lon: number; hops: number }>;
  stopsOutsideBoundaries: Array<{ operator: string; stops: number }>;
}

const LIVE_RANK: Record<LiveLevel | "none", number> = { "live-trip-updates": 3, "live-stop-level-with-user-key": 2, "scheduled-only": 1, none: 0 };
const ALERT_RANK: Record<AlertLevel, number> = { live: 2, partial: 1, unavailable: 0 };

/** Live level one route gets from its operator (e.g. Renfe's replacement buses carry no trip updates). */
export function liveFrom(cap: OperatorCapability, routeType: number): LiveLevel {
  if (cap.live !== "live-trip-updates") return cap.live;
  return cap.liveRouteTypes === "all" || cap.liveRouteTypes.includes(routeType) ? "live-trip-updates" : "scheduled-only";
}

const operatorsOf = (s: StopFacts) => [...new Set(s.routes.map((r) => r.operator))];

export function buildInventory(bounds: MunicipalityBoundary[], stops: StopFacts[], capabilities: OperatorCapability[]): Inventory {
  const caps = new Map(capabilities.map((c) => [c.key, c]));
  const capOf = (k: string): OperatorCapability => {
    const c = caps.get(k);
    if (!c) throw new Error(`no capability for operator '${k}'`);
    return c;
  };
  const excluded: Inventory["excluded"] = { "invalid-coordinates": 0, "outside-boundaries": 0, "implausible-position": 0, "no-scheduled-service": 0 };
  const implausibleStops: Inventory["implausibleStops"] = [];
  const outside = new Map<string, number>();
  const perMuni = new Map<string, StopFacts[]>();
  const withoutService = new Map<string, number>();
  const opUsable = new Map<string, number>();
  const opMunis = new Map<string, Set<string>>();
  const seenIds = new Set<string>();
  for (const s of stops) {
    if (seenIds.has(s.stopId)) throw new Error(`stop id '${s.stopId}' appears twice: namespaces collide`);
    seenIds.add(s.stopId);
    const placement = locate(bounds, s.lat, s.lon);
    const status = stopStatus(s, placement);
    const ops = operatorsOf(s);
    if (status === "outside-boundaries") for (const o of ops.length ? ops : ["(no service)"]) outside.set(o, (outside.get(o) ?? 0) + 1);
    if (status === "no-scheduled-service") withoutService.set(placement.code!, (withoutService.get(placement.code!) ?? 0) + 1);
    if (status !== "usable") {
      excluded[status]++;
      if (status === "implausible-position") implausibleStops.push({ stopId: s.stopId, operators: ops, lat: s.lat, lon: s.lon, hops: s.hops });
      continue;
    }
    const code = placement.code!;
    perMuni.set(code, [...(perMuni.get(code) ?? []), s]);
    for (const o of ops) {
      opUsable.set(o, (opUsable.get(o) ?? 0) + 1);
      opMunis.set(o, (opMunis.get(o) ?? new Set()).add(code));
    }
  }

  const municipalities = bounds.map((m): MunicipalityCoverage => {
    const ss = perMuni.get(m.code) ?? [];
    let live: LiveLevel | "none" = "none";
    let alerts: AlertLevel = "unavailable";
    const liveOps = new Set<string>();
    const alertOps = new Set<string>();
    for (const s of ss) {
      for (const r of s.routes) {
        const c = capOf(r.operator);
        const l = liveFrom(c, r.routeType);
        if (LIVE_RANK[l] > LIVE_RANK[live]) live = l;
        if (l !== "scheduled-only") liveOps.add(c.name);
        if (ALERT_RANK[c.alerts] > ALERT_RANK[alerts]) alerts = c.alerts;
        if (c.alerts !== "unavailable") alertOps.add(c.name);
      }
    }
    if (ss.length && live === "none") live = "scheduled-only";
    return {
      code: m.code,
      name: m.name,
      comarca: m.comarca,
      province: m.province,
      stops: ss.length,
      routes: new Set(ss.flatMap((s) => s.routes.map((r) => r.routeId))).size,
      operators: [...new Set(ss.flatMap((s) => s.routes.map((r) => capOf(r.operator).name)))].sort(),
      timetable: ss.length > 0,
      live,
      liveOperators: [...liveOps].sort(),
      disruptions: alerts,
      disruptionOperators: [...alertOps].sort(),
      fares: ss.some((s) => s.fareZone) ? "supported" : "unknown",
      stopsWithoutService: withoutService.get(m.code) ?? 0,
      singleStop: ss.length === 1,
    };
  });

  const summarize = (code: string, name: string, ms: MunicipalityCoverage[]): AreaSummary => ({
    code,
    name,
    municipalities: ms.length,
    withTimetable: ms.filter((m) => m.timetable).length,
    withLive: ms.filter((m) => m.live === "live-trip-updates" || m.live === "live-stop-level-with-user-key").length,
    withLiveTripUpdates: ms.filter((m) => m.live === "live-trip-updates").length,
    withDisruptions: ms.filter((m) => m.disruptions !== "unavailable").length,
    withFares: ms.filter((m) => m.fares === "supported").length,
    withoutData: ms.filter((m) => !m.timetable).length,
  });
  const group = <K extends string>(key: (b: MunicipalityBoundary) => [K, string]) => {
    const g = new Map<K, { name: string; ms: MunicipalityCoverage[]; b: MunicipalityBoundary }>();
    bounds.forEach((b, i) => {
      const [k, name] = key(b);
      const e = g.get(k) ?? { name, ms: [], b };
      e.ms.push(municipalities[i]!);
      g.set(k, e);
    });
    return [...g].sort((a, b) => a[1].name.localeCompare(b[1].name, "und"));
  };
  const provinces = group((b) => [b.provinceCode, b.province]).map(([k, e]) => summarize(k, e.name, e.ms));
  const comarques = group((b) => [b.comarcaCode, b.comarca]).map(([k, e]) => ({ ...summarize(k, e.name, e.ms), province: [...new Set(e.ms.map((m) => m.province))].sort((a, b) => a.localeCompare(b, "und")).join(", ") }));
  const { code: _c, name: _n, ...totals } = summarize("", "", municipalities);

  return {
    municipalities,
    provinces,
    comarques,
    totals,
    operators: capabilities
      .map((c) => ({ ...c, usableStops: opUsable.get(c.key) ?? 0, municipalities: opMunis.get(c.key)?.size ?? 0, stopsOutsideBoundaries: outside.get(c.key) ?? 0 }))
      .sort((a, b) => b.usableStops - a.usableStops || a.name.localeCompare(b.name, "und")),
    excluded,
    implausibleStops: implausibleStops.sort((a, b) => (a.stopId < b.stopId ? -1 : 1)),
    stopsOutsideBoundaries: [...outside].map(([k, n]) => ({ operator: caps.get(k)?.name ?? k, stops: n })).sort((a, b) => b.stops - a.stops),
  };
}

