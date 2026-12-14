/**
 * Verify the TRAM Open Data API (https://opendata.tram.cat, manual: https://opendata.tram.cat/manual_en.pdf)
 * against REAL authenticated responses. Server operator only, after registering at
 * https://opendata.tram.cat/ (see docs/tram-access-request.md).
 *
 *   npm run verify:tram
 *
 * Credentials come only from the environment (TRAM_CLIENT_ID, TRAM_CLIENT_SECRET; `.env` is loaded if
 * present). Every data request carries the documented Bearer token: this script never calls the API
 * without one. The secret and the token are never printed or saved; output lines and saved captures are
 * scrubbed. Captures go to <data dir>/verify/tram/ (git-ignored) for review.
 *
 * What it reports, per network: which documented endpoints answer, their shape, and how the feed's
 * trip/stop/route ids join the static ATM GTFS (TBX_/TBS_ prefixes). It does NOT switch TRAM to live:
 * that needs an adapter, and real snapshots that pass the region's 90% resolution gate.
 *
 * Exit codes: 0 = every documented call authenticated and parsed; 1 = failure; 2 = credentials not
 * configured; 3 = network unavailable.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeFeed, type DecodedFeed } from "../src/realtime/gtfs-rt-decode.js";
import { fetchBytes, RtFetchError } from "../src/realtime/http.js";
import { ClientCredentialsToken } from "../src/realtime/oauth.js";
import { DEFAULT_REGION_ID, getRegion } from "../src/regions/index.js";
import { openCurrentStore } from "../src/store/index.js";

const HOST = "https://opendata.tram.cat";
const API = `${HOST}/api/v1`;
/** Fields of an active vehicle as the manual documents them. */
const VEHICLE_KEYS = ["vehicleId", "vehicleStatus", "lineId", "lineName", "originStopCode", "originStopName", "nextStopCode", "nextStopName", "vehiclePosition", "inStop", "destinationStopName", "delay", "courseDirection"];

const clientId = process.env.TRAM_CLIENT_ID?.trim() ?? "";
const clientSecret = process.env.TRAM_CLIENT_SECRET?.trim() ?? "";
const missing = [!clientId && "TRAM_CLIENT_ID", !clientSecret && "TRAM_CLIENT_SECRET"].filter(Boolean);
if (missing.length > 0) {
  console.error(`TRAM credentials not configured: set ${missing.join(" and ")} in .env or the server environment.`);
  console.error("Register at https://opendata.tram.cat/ yourself (see docs/tram-access-request.md).");
  process.exit(2);
}

const secrets = new Set<string>([clientSecret, encodeURIComponent(clientSecret)]);
const scrub = (s: string) => [...secrets].filter((v) => v.length >= 4).reduce((acc, v) => acc.split(v).join("REDACTED"), s);
const say = (s: string) => console.log(scrub(s));

const outDir = join(process.env.TRANSIT_MCP_DATA_DIR ?? "data", "verify", "tram");
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "");

let failures = 0;
let networkErrors = 0;
let calls = 0;
// Every token issued, including a renewal mid-run, is scrubbed from output and from saved captures.
const tokens = new ClientCredentialsToken({ tokenUrl: `${HOST}/connect/token`, clientId, clientSecret }, fetch, Date.now, (t) => secrets.add(t));

say(`TRAM Open Data verification — ${new Date().toISOString()}`);
say(`\n== token: POST ${HOST}/connect/token (client_credentials)`);
try {
  await tokens.get();
  say("PASS     Bearer token issued (value withheld)");
} catch (e) {
  const err = e as RtFetchError;
  say(`FAIL     ${err.message}`);
  if (err.kind === "network" || err.kind === "timeout") {
    console.error("\nTRAM VERIFY: network unavailable — nothing verified.");
    process.exit(3);
  }
  console.error("\nTRAM VERIFY: credentials rejected — check TRAM_CLIENT_ID / TRAM_CLIENT_SECRET.");
  process.exit(1);
}

/** GET with the Bearer token. Returns the bytes, or null after reporting the failure. */
async function get(name: string, path: string, accept: string): Promise<Uint8Array | null> {
  calls++;
  say(`\n== ${name}: GET ${API}/${path}`);
  try {
    const bytes = await fetchBytes(fetch, `${API}/${path}`, {
      timeoutMs: 15_000,
      maxBytes: 4 * 1024 * 1024,
      headers: { authorization: `Bearer ${await tokens.get()}`, accept },
    });
    say(`HTTP     200 ${bytes.byteLength} bytes`);
    return bytes;
  } catch (e) {
    const err = e as RtFetchError;
    say(`FAIL     ${err.message}${err.status === 401 ? " — token not accepted" : ""}`);
    if (err.kind === "network" || err.kind === "timeout") networkErrors++;
    failures++;
    return null;
  }
}

function save(name: string, bytes: Uint8Array, ext: "json" | "pb"): void {
  const buf = Buffer.from(bytes);
  if ([...secrets].some((s) => s.length >= 4 && buf.includes(s))) {
    say("NOTE     response contains a credential; not saved");
    return;
  }
  const file = join(outDir, `${stamp}-${name}.${ext}`);
  writeFileSync(file, ext === "json" ? scrub(buf.toString("utf8")) : buf);
  say(`SAVED    ${file}`);
}

function json(name: string, bytes: Uint8Array | null): unknown {
  if (!bytes) return undefined;
  try {
    const v = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
    save(name, bytes, "json");
    return v;
  } catch {
    say("FAIL     not valid JSON");
    failures++;
    return undefined;
  }
}

function gtfsRt(name: string, bytes: Uint8Array | null): DecodedFeed | null {
  if (!bytes) return null;
  save(name, bytes, "pb");
  try {
    const f = decodeFeed(bytes);
    const age = f.timestamp !== null ? Math.round(Date.now() / 1000 - f.timestamp) : null;
    say(`GTFS-RT  version ${f.gtfsRealtimeVersion ?? "?"}; header age ${age ?? "?"} s; ${f.entityCount} entities: ${f.tripUpdates.length} trip updates, ${f.vehiclePositions.length} vehicle positions, ${f.alerts.length} alerts`);
    return f;
  } catch (e) {
    say(`FAIL     ${(e as Error).message}`);
    failures++;
    return null;
  }
}

const region = getRegion(process.env.TRANSIT_MCP_REGION ?? DEFAULT_REGION_ID);
let store: ReturnType<typeof openCurrentStore> | null = null;
try {
  store = openCurrentStore(region.id, process.env.TRANSIT_MCP_DATA_DIR ?? "data", { stopNameVocabulary: region.stopNameVocabulary ?? null });
} catch (e) {
  say(`\nNOTE     no static store (${(e as Error).message}): id joins skipped; run \`npm run ingest\` first.`);
}

/** How a feed's ids join the static GTFS: as-is, or with the network's TBX_/TBS_ prefix. */
function joinReport(label: string, ids: Array<string | null>, prefix: string, has: (id: string) => boolean): void {
  const distinct = [...new Set(ids.filter((v): v is string => v !== null && v !== ""))];
  if (distinct.length === 0 || !store) return;
  const raw = distinct.filter(has).length;
  const prefixed = distinct.filter((id) => has(`${prefix}${id}`)).length;
  const neither = distinct.filter((id) => !has(id) && !has(`${prefix}${id}`));
  const pct = (n: number) => `${((100 * n) / distinct.length).toFixed(1)}%`;
  say(`JOIN     ${label}: ${distinct.length} distinct; as-is ${raw} (${pct(raw)}), with ${prefix} ${prefixed} (${pct(prefixed)}); unmatched e.g. ${JSON.stringify(neither.slice(0, 5))}`);
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
const networksRaw = json("networks", await get("networks", "networks?page=0", "application/json"));
const networks = (Array.isArray(networksRaw) ? networksRaw : []).filter(
  (n): n is { id: number; name: string } => !!n && typeof n === "object" && typeof (n as { id?: unknown }).id === "number" && typeof (n as { name?: unknown }).name === "string",
);
for (const n of networks) say(`NETWORK  id ${n.id} = ${n.name.trim()}`);
if (networks.length === 0 && networksRaw !== undefined) {
  say("FAIL     no networks in the documented shape [{name, id}]");
  failures++;
}
const known = networks.filter((n) => /TRAMBAIX|TRAMBESOS/.test(fold(n.name)));
if (networks.length > 0 && known.length !== 2) say("WARN     expected the two documented networks TRAMBAIX and TRAMBESÒS");

for (const n of known) {
  const prefix = fold(n.name).includes("BAIX") ? "TBX_" : "TBS_";
  const tag = prefix === "TBX_" ? "tbx" : "tbs";

  const rt = gtfsRt(`${tag}-gtfsrealtime`, await get(`${n.name.trim()} GTFS-RT`, `gtfsrealtime?networkId=${n.id}`, "application/x-protobuf"));
  if (rt && store) {
    const s = store;
    joinReport("trip_id", [...rt.tripUpdates.map((t) => t.trip.tripId), ...rt.vehiclePositions.map((v) => v.trip?.tripId ?? null)], prefix, (id) => s.getTrip(id) !== undefined);
    joinReport("stop_id", [...rt.tripUpdates.flatMap((t) => t.stopTimeUpdates.map((u) => u.stopId)), ...rt.vehiclePositions.map((v) => v.stopId)], prefix, (id) => s.getStop(id) !== undefined);
    joinReport("route_id", [...rt.tripUpdates.map((t) => t.trip.routeId), ...rt.vehiclePositions.map((v) => v.trip?.routeId ?? null)], prefix, (id) => s.getRoute(id) !== undefined);
    if (prefix === "TBX_" && rt.vehiclePositions.length > 0) say("NOTE     vehicle positions present on Trambaix (the manual says Trambesòs only)");
  }

  const al = gtfsRt(`${tag}-alerts`, await get(`${n.name.trim()} GTFS-RT alerts`, `GtfsRealtimeAlerts?networkId=${n.id}`, "application/x-protobuf"));
  if (al && store) {
    const s = store;
    const ents = al.alerts.flatMap((a) => a.informedEntities);
    joinReport("alert route_id", ents.map((e) => e.routeId), prefix, (id) => s.getRoute(id) !== undefined);
    joinReport("alert stop_id", ents.map((e) => e.stopId), prefix, (id) => s.getStop(id) !== undefined);
  }

  const veh = json(`${tag}-activevehicles`, await get(`${n.name.trim()} active vehicles`, `activevehicles?networkId=${n.id}`, "application/json"));
  if (Array.isArray(veh)) {
    const missingKeys = VEHICLE_KEYS.filter((k) => veh.length > 0 && veh.some((v) => !v || typeof v !== "object" || !(k in v)));
    const delays = veh.map((v) => (v as { delay?: unknown })?.delay).filter((d): d is number => typeof d === "number");
    say(`VEHICLES ${veh.length}; documented fields missing: ${JSON.stringify(missingKeys)}; delay s min ${delays.length ? Math.min(...delays) : "?"} max ${delays.length ? Math.max(...delays) : "?"}`);
  } else if (veh !== undefined) {
    say("FAIL     active vehicles: not an array");
    failures++;
  }

  const occ = json(`${tag}-occupancy`, await get(`${n.name.trim()} occupancy`, `Occupancy/${n.id}`, "application/json"));
  if (occ !== undefined) say(`OCCUPANCY ${Array.isArray(occ) ? `${occ.length} item(s)` : "non-array response (see capture)"}`);
}

const alt = json("alterations", await get("alterations", "Alterations", "application/json"));
if (alt !== undefined) say(`ALTERATIONS ${Array.isArray(alt) ? `${alt.length} item(s)` : "non-array response (see capture)"}`);

const stopsRaw = json("stops", await get("stops", "stops?page=0", "application/json"));
if (Array.isArray(stopsRaw) && store) {
  const s = store;
  const codes = stopsRaw.map((x) => (x as { gtfsCode?: unknown })?.gtfsCode).filter((c): c is string => typeof c === "string");
  const byCode = codes.filter((c) => s.findStopsByCode(c).some((r) => r.stopId.startsWith("TBX_") || r.stopId.startsWith("TBS_"))).length;
  say(`STOPS    ${stopsRaw.length}; gtfsCode equal to a static TBX_/TBS_ stop_code: ${byCode}/${codes.length}`);
}
store?.close();

if (networkErrors > 0 && networkErrors === calls) {
  console.error("\nTRAM VERIFY: network unavailable — nothing verified.");
  process.exit(3);
}
console.log(failures ? `\nTRAM VERIFY: ${failures} failure(s).` : "\nTRAM VERIFY: OK — every documented call authenticated and parsed; credentials are redacted above. TRAM stays scheduled-only until an adapter passes the 90% gate on real snapshots.");
process.exit(failures ? 1 : 0);
