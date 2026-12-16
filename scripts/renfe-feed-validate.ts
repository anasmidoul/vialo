/**
 * Renfe feed validation: samples the spain-rail live feeds (Renfe's public GTFS-RT, no key) N times
 * and records, per sample and feed, what the integration depends on: HTTP status, header age and
 * clock offset against the HTTP Date, entity counts, repeated entity ids, per-vehicle timestamps,
 * published stop times, trip match rate against the local store; then what the train pipeline makes
 * of the same bytes (coverage, corrections, unmatched, leftovers, position classes).
 * One JSON line per sample; a summary over all samples at the end. Measures only what it saw.
 *
 *   npx tsx scripts/renfe-feed-validate.ts [--samples 10] [--interval 30] [--out validate.jsonl] [--data-dir data]
 *
 * Needs a built spain-rail store (npm run ingest -- --region spain-rail). Each sample fetches the
 * five public feeds once; keep the interval ≥ 20 s (their refresh cadence).
 */
import { appendFileSync } from "node:fs";
import { decodeFeed } from "../src/realtime/gtfs-rt-decode.js";
import { RealtimeService } from "../src/realtime/service.js";
import { spainRail } from "../src/regions/spain-rail.js";
import { openCurrentStore } from "../src/store/sqlite-store.js";
import { TrainService } from "../src/trains/service.js";

const arg = (name: string, dflt: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : dflt;
};
const samples = Math.max(1, Number(arg("samples", "10")));
const intervalS = Math.max(20, Number(arg("interval", "30")));
const out = arg("out", "");
const store = openCurrentStore(spainRail.id, arg("data-dir", "data"), { stopNameVocabulary: spainRail.stopNameVocabulary ?? null });
const prefixOf = (opId: string) => spainRail.operators.find((o) => o.id === opId)!.staticIdPrefixes[0] ?? "";

type FeedSample = Record<string, number | string | null>;

async function sample(): Promise<{ at: string; feeds: Record<string, FeedSample>; pipeline: unknown }> {
  const bodies = new Map<string, { bytes: Uint8Array; status: number; date: string | null }>();
  const feeds: Record<string, FeedSample> = {};
  const at = Date.now();
  await Promise.all(
    spainRail.realtimeFeeds.map(async (f) => {
      if (f.transport.kind !== "gtfs-rt-url") return;
      const url = f.transport.url;
      const t0 = performance.now();
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        const bytes = new Uint8Array(await res.arrayBuffer());
        bodies.set(url, { bytes, status: res.status, date: res.headers.get("date") });
        const d = decodeFeed(bytes);
        const httpDate = res.headers.get("date") ? Date.parse(res.headers.get("date")!) / 1000 : at / 1000;
        const ids = [...d.tripUpdates.map((x) => x.entityId), ...d.vehiclePositions.map((x) => x.entityId), ...d.alerts.map((x) => x.entityId)];
        const trips = new Set([...d.tripUpdates.map((x) => x.trip.tripId), ...d.vehiclePositions.map((x) => x.trip?.tripId)].filter((x): x is string => !!x));
        const matched = [...trips].filter((t) => store.getTrip(`${prefixOf(f.operatorId)}${t}`)).length;
        const stus = d.tripUpdates.flatMap((x) => x.stopTimeUpdates);
        feeds[f.id] = {
          status: res.status,
          ms: Math.round(performance.now() - t0),
          bytes: bytes.length,
          entities: d.entityCount,
          headerAgeS: d.timestamp === null ? null : Math.round(at / 1000 - d.timestamp),
          clockOffsetS: d.timestamp === null ? null : Math.round(httpDate - d.timestamp),
          repeatedIds: ids.length - new Set(ids).size,
          vehiclesWithTimestamp: d.vehiclePositions.filter((v) => v.timestamp !== null).length,
          vehicles: d.vehiclePositions.length,
          stopTimesWithTime: stus.filter((s) => s.arrival?.time != null || s.departure?.time != null).length,
          stopTimes: stus.length,
          trips: trips.size,
          tripMatchRate: trips.size ? Math.round((matched / trips.size) * 1000) / 1000 : null,
          cancelled: d.tripUpdates.filter((x) => x.trip.scheduleRelationship === "CANCELED").length,
          added: d.tripUpdates.filter((x) => x.trip.scheduleRelationship === "ADDED").length,
        };
      } catch (e) {
        feeds[f.id] = { status: null, error: (e as Error).message.slice(0, 200) };
      }
    }),
  );
  // The same bytes through the real pipeline (no second fetch).
  const replay = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const b = bodies.get(url);
    return b ? new Response(b.bytes, { status: b.status, headers: b.date ? { date: b.date } : {} }) : new Response("", { status: 503 });
  };
  const now = () => at;
  const realtime = new RealtimeService(spainRail, store, { fetch: replay as typeof fetch, env: {}, now });
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  const snap = await new TrainService(spainRail, store, realtime, now).snapshot();
  const cpu = process.cpuUsage(cpu0);
  const leftovers = snap.trains.filter((t) => t.noteCodes.some((n) => n.code === "leftover")).length;
  return {
    at: new Date(at).toISOString(),
    feeds,
    pipeline: {
      snapshotMs: Math.round(performance.now() - t0),
      snapshotCpuMs: Math.round((cpu.user + cpu.system) / 1000),
      counts: snap.counts,
      leftovers,
      operators: snap.feeds.map((f) => ({
        operatorId: f.operatorId,
        tripUpdates: f.tripUpdates.coverage,
        vehiclePositions: f.vehiclePositions.coverage,
        reasons: [f.tripUpdates.reason, f.vehiclePositions.reason].filter(Boolean),
        unmatchedTripUpdates: f.unmatchedTripUpdates,
        unmatchedVehiclePositions: f.unmatchedVehiclePositions,
        corrections: f.corrections,
      })),
    },
  };
}

const all: Awaited<ReturnType<typeof sample>>[] = [];
for (let i = 0; i < samples; i++) {
  if (i > 0) await new Promise((r) => setTimeout(r, intervalS * 1000));
  const s = await sample();
  all.push(s);
  const line = JSON.stringify(s);
  if (out) appendFileSync(out, line + "\n");
  else console.log(line);
  console.error(`[validate] sample ${i + 1}/${samples} at ${s.at}`);
}

// Summary: min / median / max per feed metric over the samples that answered.
const stat = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length ? { min: v[0], median: v[Math.floor(v.length / 2)], max: v[v.length - 1] } : null;
};
const summary: Record<string, Record<string, unknown>> = {};
for (const f of spainRail.realtimeFeeds) {
  const ok = all.map((s) => s.feeds[f.id]).filter((x): x is FeedSample => !!x && x.status === 200);
  const m: Record<string, unknown> = { answered: `${ok.length}/${all.length}` };
  for (const k of ["headerAgeS", "clockOffsetS", "entities", "repeatedIds", "vehiclesWithTimestamp", "stopTimesWithTime", "tripMatchRate", "ms"]) {
    const xs = ok.map((x) => x[k]).filter((x): x is number => typeof x === "number");
    if (xs.length) m[k] = stat(xs);
  }
  summary[f.id] = m;
}
console.error(JSON.stringify({ samples: all.length, intervalS, from: all[0]?.at, to: all.at(-1)?.at, summary }, null, 2));
