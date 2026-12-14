/**
 * GTFS-RT protobuf → small, typed, defensively-validated plain objects.
 * Downloaded bytes are untrusted: we decode with the generated protobufjs reader only, then copy
 * fields one by one with type checks. A field absent on the wire stays null (never a default 0).
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { stripUnsafe } from "./text.js";

const { transit_realtime } = GtfsRealtimeBindings;

export interface RawStopTimeEvent {
  delay: number | null;
  time: number | null;
}
export interface RawStopTimeUpdate {
  stopSequence: number | null;
  stopId: string | null;
  arrival: RawStopTimeEvent | null;
  departure: RawStopTimeEvent | null;
  scheduleRelationship: string;
}
export interface RawTripDescriptor {
  tripId: string | null;
  routeId: string | null;
  startDate: string | null;
  startTime: string | null;
  scheduleRelationship: string;
}
export interface RawTripUpdate {
  entityId: string;
  trip: RawTripDescriptor;
  vehicleId: string | null;
  vehicleLabel: string | null;
  stopTimeUpdates: RawStopTimeUpdate[];
  timestamp: number | null;
  delay: number | null;
}
export interface RawEntitySelector {
  agencyId: string | null;
  routeId: string | null;
  stopId: string | null;
  trip: RawTripDescriptor | null;
}
export interface RawAlert {
  entityId: string;
  cause: string;
  effect: string;
  header: Record<string, string>;
  description: Record<string, string>;
  url: Record<string, string>;
  activePeriods: Array<{ start: number | null; end: number | null }>;
  informedEntities: RawEntitySelector[];
}
export interface RawVehiclePosition {
  entityId: string;
  trip: RawTripDescriptor | null;
  lat: number | null;
  lon: number | null;
  stopId: string | null;
  currentStatus: string | null;
  timestamp: number | null;
  vehicleId: string | null;
  vehicleLabel: string | null;
}
export interface DecodedFeed {
  gtfsRealtimeVersion: string | null;
  /** FeedHeader.timestamp, epoch seconds; null if absent. */
  timestamp: number | null;
  tripUpdates: RawTripUpdate[];
  alerts: RawAlert[];
  vehiclePositions: RawVehiclePosition[];
  entityCount: number;
}

export class FeedDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedDecodeError";
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const en = (v: unknown, dflt: string): string => (typeof v === "string" && v.length > 0 ? v : dflt);
/** Bound strings from untrusted payloads so a malicious feed cannot bloat answers. */
const MAX_TEXT = 4000;
const clip = (s: string | null): string | null => (s === null ? null : s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s);

function event(v: unknown): RawStopTimeEvent | null {
  if (!isObj(v)) return null;
  const e = { delay: num(v.delay), time: num(v.time) };
  return e.delay === null && e.time === null ? null : e;
}

function tripDescriptor(v: unknown): RawTripDescriptor | null {
  if (!isObj(v)) return null;
  return {
    tripId: str(v.tripId),
    routeId: str(v.routeId),
    startDate: str(v.startDate),
    startTime: str(v.startTime),
    scheduleRelationship: en(v.scheduleRelationship, "SCHEDULED"),
  };
}

function translations(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(v)) return out;
  for (const t of arr(v.translation)) {
    if (!isObj(t)) continue;
    const text = clip(str(t.text));
    if (text === null) continue;
    const lang = stripUnsafe(str(t.language) ?? "").slice(0, 35); // BCP 47 tags are short
    if (!Object.hasOwn(out, lang)) out[lang] = text;
  }
  return out;
}

export function decodeFeed(bytes: Uint8Array): DecodedFeed {
  let o: Obj;
  try {
    const msg = transit_realtime.FeedMessage.decode(bytes);
    o = transit_realtime.FeedMessage.toObject(msg, { longs: Number, enums: String, defaults: false }) as Obj;
  } catch (e) {
    throw new FeedDecodeError(`not a valid GTFS-RT FeedMessage: ${(e as Error)?.message ?? String(e)}`);
  }
  const header = isObj(o.header) ? o.header : {};
  const feed: DecodedFeed = {
    gtfsRealtimeVersion: str(header.gtfsRealtimeVersion),
    timestamp: num(header.timestamp),
    tripUpdates: [],
    alerts: [],
    vehiclePositions: [],
    entityCount: 0,
  };
  for (const ent of arr(o.entity)) {
    if (!isObj(ent)) continue;
    feed.entityCount++;
    const entityId = str(ent.id) ?? "";
    if (ent.isDeleted === true) continue;
    if (isObj(ent.tripUpdate)) {
      const tu = ent.tripUpdate;
      const trip = tripDescriptor(tu.trip) ?? {
        tripId: null,
        routeId: null,
        startDate: null,
        startTime: null,
        scheduleRelationship: "SCHEDULED",
      };
      const vehicle = isObj(tu.vehicle) ? tu.vehicle : {};
      feed.tripUpdates.push({
        entityId,
        trip,
        vehicleId: str(vehicle.id),
        vehicleLabel: str(vehicle.label),
        timestamp: num(tu.timestamp),
        delay: num(tu.delay),
        stopTimeUpdates: arr(tu.stopTimeUpdate)
          .filter(isObj)
          .map((s) => ({
            stopSequence: num(s.stopSequence),
            stopId: str(s.stopId),
            arrival: event(s.arrival),
            departure: event(s.departure),
            scheduleRelationship: en(s.scheduleRelationship, "SCHEDULED"),
          })),
      });
    }
    if (isObj(ent.alert)) {
      const a = ent.alert;
      feed.alerts.push({
        entityId,
        cause: en(a.cause, "UNKNOWN_CAUSE"),
        effect: en(a.effect, "UNKNOWN_EFFECT"),
        header: translations(a.headerText),
        description: translations(a.descriptionText),
        url: translations(a.url),
        activePeriods: arr(a.activePeriod)
          .filter(isObj)
          .map((p) => ({ start: num(p.start), end: num(p.end) })),
        informedEntities: arr(a.informedEntity)
          .filter(isObj)
          .map((s) => ({
            agencyId: str(s.agencyId),
            routeId: str(s.routeId),
            stopId: str(s.stopId),
            trip: tripDescriptor(s.trip),
          })),
      });
    }
    if (isObj(ent.vehicle)) {
      const v = ent.vehicle;
      const pos = isObj(v.position) ? v.position : {};
      const desc = isObj(v.vehicle) ? v.vehicle : {};
      feed.vehiclePositions.push({
        entityId,
        trip: tripDescriptor(v.trip),
        lat: num(pos.latitude),
        lon: num(pos.longitude),
        stopId: str(v.stopId),
        currentStatus: str(v.currentStatus),
        timestamp: num(v.timestamp),
        vehicleId: str(desc.id),
        vehicleLabel: str(desc.label),
      });
    }
  }
  return feed;
}

/**
 * Informal platform hint from a vehicle label, using an OPERATOR-CONFIGURED pattern
 * (RealtimeFeedConfig.vehicleLabelPlatformPattern, one capture group). Not part of GTFS-RT;
 * null when no pattern is configured or it does not match.
 */
export function parsePlatformHint(label: string | null, pattern: RegExp | null): string | null {
  if (!label || !pattern) return null;
  const m = pattern.exec(label.slice(0, 200));
  return m?.[1]?.trim().slice(0, 16) || null;
}
