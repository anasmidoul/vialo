/**
 * SYNTHETIC in-memory StaticStore for journey-planner tests. Not real Catalan data: stop, trip and
 * route ids are invented (prefixes "SR_" / "SB_" map to synthetic operators in TEST_REGION).
 */
import type { PlannerConfig } from "../../src/config/types.js";
import type { RealtimeOverlay, TripRealtimeState } from "../../src/core/overlay.js";
import { addDays } from "../../src/core/time.js";
import { formatCents, type FareEngine } from "../../src/fares/index.js";
import type { CsaRegion } from "../../src/journey/csa.js";
import {
  CONN_NO_DROP_OFF,
  CONN_NO_PICKUP,
  type ConnectionBatch,
  type Footpath,
  type RouteRow,
  type StaticStore,
  type StopRow,
  type StopTimeRow,
  type TripRow,
} from "../../src/store/types.js";

export const DATE = "20261211";
export const PREV_DATE = addDays(DATE, -1);

/** "HH:MM" (HH may exceed 23) → seconds. */
export const hm = (s: string): number => {
  const [h, m] = s.split(":").map(Number);
  return h! * 3600 + m! * 60;
};

export const TEST_PLANNER: PlannerConfig = {
  walkSpeedMps: 1.2,
  walkDetourFactor: 1.3,
  footpathRadiusM: 400,
  footpathMaxNeighbours: 24,
  minTransferSeconds: 120,
  accessRadiusM: 800,
  maxTransfers: 4,
  searchWindowSeconds: 3 * 3600,
};

export const TEST_REGION: CsaRegion = {
  timezone: "Europe/Madrid",
  planner: TEST_PLANNER,
  operators: [
    { id: "synthetic-rail", staticIdPrefixes: ["SR_"], noRealtimeReason: null },
    { id: "synthetic-bus", staticIdPrefixes: ["SB_"], noRealtimeReason: "Synthetic bus operator publishes no real-time." },
  ],
};

interface TripDef {
  tripId: string;
  routeId: string;
  serviceDate: string;
  headsign: string | null;
  /** [stopId, arrival "HH:MM", departure "HH:MM"] with stop_sequence = 10, 20, 30... */
  calls: Array<[string, string, string?]>;
  /** Stop sequences whose times are interpolated (GTFS stop_times without published times). */
  interpolated: number[];
  /** GTFS pickup_type / drop_off_type by stop sequence (absent = 0, regular). */
  pickupType: Record<number, number>;
  dropOffType: Record<number, number>;
}

export class FakeNetwork {
  stops: StopRow[] = [];
  routes: RouteRow[] = [];
  trips: TripDef[] = [];
  footpaths: Array<{ from: string; to: string; seconds: number; published: boolean }> = [];

  /** Default coordinates place each stop ~5.5 km from the previous one, so no walk-only option appears. */
  stop(stopId: string, lat = 41 + 0.05 * this.stops.length, lon = 2.17, opts: { parent?: string; station?: boolean } = {}): this {
    this.stops.push({
      stopId,
      stopCode: null,
      name: `Synthetic ${stopId}`,
      lat,
      lon,
      locationType: opts.station ? 1 : 0,
      parentStation: opts.parent ?? null,
      feedId: "synthetic",
    });
    return this;
  }

  trip(
    tripId: string,
    routeId: string,
    calls: TripDef["calls"],
    serviceDate = DATE,
    opts: { agencyId?: string; interpolated?: number[]; pickupType?: Record<number, number>; dropOffType?: Record<number, number> } = {},
  ): this {
    if (!this.routes.some((r) => r.routeId === routeId)) {
      this.routes.push({
        routeId,
        agencyId: opts.agencyId ?? "synthetic",
        agencyName: "Synthetic agency",
        shortName: routeId.replace(/^S[RB]_/, ""),
        longName: null,
        routeType: 2,
        color: null,
        feedId: "synthetic",
      });
    }
    this.trips.push({ tripId, routeId, serviceDate, headsign: `to ${calls[calls.length - 1]![0]}`, calls, interpolated: opts.interpolated ?? [], pickupType: opts.pickupType ?? {}, dropOffType: opts.dropOffType ?? {} });
    return this;
  }

  /** published: the seconds stand for an operator min_transfer_time rather than a walking estimate. */
  walk(from: string, to: string, seconds: number, published = false): this {
    this.footpaths.push({ from, to, seconds, published }, { from: to, to: from, seconds, published });
    return this;
  }

  build(): FakeStore {
    return new FakeStore(this);
  }
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

export class FakeStore implements StaticStore {
  readonly regionId = "synthetic";
  private stopIdx = new Map<string, number>();
  private tripIdx = new Map<string, number>();
  /** Calls to connectionsInWindow, for asserting the scanned window. */
  windowCalls: Array<{ date: string; from: number; to: number }> = [];

  constructor(private readonly net: FakeNetwork) {
    net.stops.forEach((s, i) => this.stopIdx.set(s.stopId, i));
    net.trips.forEach((t, i) => this.tripIdx.set(t.tripId, i));
  }

  provenance() {
    return { regionId: "synthetic", feeds: [], storeVersion: "synthetic", ingestedAt: "1970-01-01T00:00:00Z" };
  }
  getStop(stopId: string) {
    return this.net.stops.find((s) => s.stopId === stopId);
  }
  findStopsByCode(): StopRow[] {
    return [];
  }
  searchStopsByName(): StopRow[] {
    return [];
  }
  nearbyStops(lat: number, lon: number, radiusM: number, limit: number) {
    return this.net.stops
      .map((s) => ({ ...s, distanceM: haversineM(lat, lon, s.lat, s.lon) }))
      .filter((s) => s.distanceM <= radiusM)
      .sort((a, b) => a.distanceM - b.distanceM)
      .slice(0, limit);
  }
  childStops(parentStopId: string) {
    return this.net.stops.filter((s) => s.parentStation === parentStopId);
  }
  getRoute(routeId: string) {
    return this.net.routes.find((r) => r.routeId === routeId);
  }
  routesServingStops(): RouteRow[] {
    return [];
  }
  getTrip(tripId: string): TripRow | undefined {
    const t = this.net.trips.find((x) => x.tripId === tripId);
    return t && { tripId, routeId: t.routeId, serviceId: "synthetic", headsign: t.headsign, directionId: null, feedId: "synthetic" };
  }
  tripStopTimes(tripId: string): StopTimeRow[] {
    const t = this.net.trips.find((x) => x.tripId === tripId);
    if (!t) return [];
    return t.calls.map(([stopId, arr, dep], i) => ({
      tripId,
      stopId,
      stopSequence: (i + 1) * 10,
      arrivalSeconds: hm(arr),
      departureSeconds: hm(dep ?? arr),
      interpolated: t.interpolated.includes((i + 1) * 10),
      ...(t.pickupType[(i + 1) * 10] ? { pickupType: t.pickupType[(i + 1) * 10] } : {}),
      ...(t.dropOffType[(i + 1) * 10] ? { dropOffType: t.dropOffType[(i + 1) * 10] } : {}),
    }));
  }
  isServiceActive(): boolean {
    return true;
  }
  departuresAtStops() {
    return [];
  }
  stopCount(): number {
    return this.net.stops.length;
  }
  stopIndexOf(stopId: string) {
    return this.stopIdx.get(stopId);
  }
  stopIdOf(index: number): string {
    return this.net.stops[index]!.stopId;
  }
  tripIdOf(index: number): string {
    return this.net.trips[index]!.tripId;
  }
  tripIndexOf(tripId: string) {
    return this.tripIdx.get(tripId);
  }
  connectionsInWindow(date: string, fromSeconds: number, toSeconds: number): ConnectionBatch {
    this.windowCalls.push({ date, from: fromSeconds, to: toSeconds });
    const rows: Array<[number, number, number, number, number, number, number]> = [];
    const serviceDateOfTrip = new Map<number, string>();
    this.net.trips.forEach((t, ti) => {
      let offset: number;
      if (t.serviceDate === date) offset = 0;
      else if (t.serviceDate === addDays(date, -1)) offset = -86400;
      else return;
      const st = this.tripStopTimes(t.tripId);
      for (let i = 0; i + 1 < st.length; i++) {
        const a = st[i]!;
        const b = st[i + 1]!;
        const dep = a.departureSeconds + offset;
        if (dep < fromSeconds || dep > toSeconds) continue;
        const pd = (a.pickupType === 1 ? CONN_NO_PICKUP : 0) | (b.dropOffType === 1 ? CONN_NO_DROP_OFF : 0);
        rows.push([this.stopIdx.get(a.stopId)!, this.stopIdx.get(b.stopId)!, dep, b.arrivalSeconds + offset, ti, a.stopSequence, pd]);
        serviceDateOfTrip.set(ti, t.serviceDate);
      }
    });
    rows.sort((x, y) => x[2] - y[2]);
    const col = (k: number) => Int32Array.from(rows.map((r) => r[k]!));
    return {
      length: rows.length,
      depStop: col(0),
      arrStop: col(1),
      depTime: col(2),
      arrTime: col(3),
      trip: col(4),
      depSeq: col(5),
      pd: Uint8Array.from(rows.map((r) => r[6])),
      serviceDateOfTrip,
    };
  }
  footpathsFrom(stopIndex: number): Footpath[] {
    const id = this.stopIdOf(stopIndex);
    return this.net.footpaths.filter((f) => f.from === id).map((f) => ({ toStop: this.stopIdx.get(f.to)!, seconds: f.seconds, published: f.published }));
  }
  fareTables(): never {
    throw new Error("not used by journey tests");
  }
  close(): void {}
}

/** Synthetic overlay from a list of trip states. */
export function overlayOf(states: Array<Partial<TripRealtimeState> & { tripId: string }>): RealtimeOverlay {
  const full: TripRealtimeState[] = states.map((s) => ({
    serviceDate: DATE,
    canceled: false,
    delays: [],
    skippedStopSequences: [],
    operatorId: "synthetic-rail",
    feedId: "synthetic-trip-updates",
    feedTimestamp: "2026-12-11T07:00:00Z",
    ...s,
  }));
  return {
    get: (tripId, serviceDate) => full.find((s) => s.tripId === tripId && s.serviceDate === serviceDate),
    operators: () => [{ operatorId: "synthetic-rail", coverage: "live", reason: null }],
  };
}

/** SYNTHETIC engine: one "Synthetic single" title priced as the sum of per-route prices. */
export function stubFareEngine(priceByRoute: Record<string, number>, currency = "EUR"): FareEngine {
  return {
    riderCategories: () => [],
    legOptions: (legs: Array<{ routeId: string; fromStopId: string; toStopId: string }>) => {
      // A route without a price: the fare is unknown with a reason, as the engine reports it.
      const unpriced = legs.find((l) => priceByRoute[l.routeId] === undefined);
      if (unpriced) {
        const reason = `route ${unpriced.routeId} is not in the integrated fare system`;
        return {
          status: "unknown",
          rawLegs: [],
          effectiveLegs: [{ legIndexes: legs.map((_, i) => i), fromStopId: legs[0]!.fromStopId, toStopId: legs.at(-1)!.toStopId, match: null, status: "unknown", reason }],
          transfers: [],
          titles: [{ title: "Synthetic single", kind: "single", status: "unknown", riderCategoryId: null, cost: null, description: "Synthetic single: fare unknown", reason }],
          eligibility: { riderCategoryIds: null, asked: false, withheldCategoryIds: [] },
          notes: [],
          outOfScope: [],
        };
      }
      const cents = legs.reduce((s, l) => s + priceByRoute[l.routeId]!, 0);
      return {
        status: "complete",
        rawLegs: [],
        effectiveLegs: [{ legIndexes: legs.map((_, i) => i), fromStopId: legs[0]!.fromStopId, toStopId: legs.at(-1)!.toStopId, match: null, status: "priced", reason: null }],
        transfers: [],
        titles: [
          { title: "Synthetic single", kind: "single", status: "priced", riderCategoryId: null, cost: { cents, currency, display: formatCents(cents, currency) }, description: "synthetic" },
        ],
        eligibility: { riderCategoryIds: null, asked: false, withheldCategoryIds: [] },
        notes: [],
        outOfScope: [],
      };
    },
  } as unknown as FareEngine;
}
