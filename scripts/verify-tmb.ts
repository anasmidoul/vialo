/**
 * Verify the TMB integrations against REAL keyed responses (server operator only): iTransit bus
 * arrivals, i-Metro arrivals and metro/bus service alerts, each end to end through the server.
 *
 *   npm run verify:tmb                # default bus stop 108 (Pl. Espanya), metro station 122 (Espanya L1)
 *   npm run verify:tmb -- 108 <code>  # any TMB bus stop codes (TMB_2.<code>.<n>)
 *
 * Keys come only from the environment (TMB_APP_ID, TMB_APP_KEY; `.env` is loaded if present).
 * They are never printed, logged or written: every output line and the saved sample are scrubbed.
 * The redacted raw response is saved under <data dir>/verify/tmb/ (git-ignored) for review.
 *
 * Exit codes: 0 = verified (official shape, parsed end to end); 1 = failure (auth, shape, parse);
 *             2 = credentials not configured; 3 = network unavailable.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmbIbusAdapter } from "../src/realtime/adapters/tmb-ibus.js";
import { DEFAULT_MAX_BYTES, readBodyCapped, redactUrl, resolveAuth, RtFetchError, withQuery } from "../src/realtime/http.js";
import { RealtimeService } from "../src/realtime/service.js";
import type { RtSnapshot } from "../src/realtime/types.js";
import { DEFAULT_REGION_ID, getRegion } from "../src/regions/index.js";
import { openCurrentStore } from "../src/store/index.js";

/** The body as text, read with the adapters' size cap: an oversized response is never read whole. */
const readText = async (res: Response) =>
  new TextDecoder().decode(await readBodyCapped(res, DEFAULT_MAX_BYTES, (e) => new RtFetchError("network", `network error while reading: ${(e as Error)?.name ?? "error"}`)));

const SPEC_KEYS = {
  top: ["timestamp", "parades"],
  parada: ["codi_parada", "nom_parada", "linies_trajectes"],
  linia: ["id_operador", "transit_namespace", "codi_linia", "nom_linia", "id_sentit", "codi_trajecte", "desti_trajecte", "propers_busos"],
  bus: ["temps_arribada", "id_bus"],
};
/**
 * Fields seen in real responses (2026-12-12) that the official spec does not document. Tolerated and
 * NOT interpreted (info_bus.accessibilitat.estat_rampa: ramp status, meaning unspecified, never exposed).
 */
const KNOWN_UNDOCUMENTED: Record<string, string[]> = { bus: ["info_bus"] };
const METRO_STATION = "122";

const region = getRegion(process.env.TRANSIT_MCP_REGION ?? DEFAULT_REGION_ID);
const feed = region.realtimeFeeds.find((f) => f.adapter === "tmb-ibus");
if (!feed || feed.transport.kind !== "rest") {
  console.error(`Region ${region.id} has no TMB iTransit feed configured.`);
  process.exit(1);
}
const auth = resolveAuth(feed.auth, process.env);
if (auth.missing.length > 0) {
  console.error(`TMB credentials not configured: set ${auth.missing.join(" and ")} in .env or the server environment.`);
  console.error("Register a free app at https://developer.tmb.cat (see docs/tmb-credentials.md).");
  process.exit(2);
}
const secrets = [...new Set(auth.query.flatMap(([, v]) => [v, encodeURIComponent(v)]))].filter((v) => v.length >= 4);
const scrub = (s: string) => secrets.reduce((acc, v) => acc.split(v).join("REDACTED"), s);
const say = (s: string) => console.log(scrub(s));

const stops = process.argv.slice(2).filter((a) => /^\d{1,6}$/.test(a));
if (stops.length === 0) stops.push("108");
const outDir = join(process.env.TRANSIT_MCP_DATA_DIR ?? "data", "verify", "tmb");
mkdirSync(outDir, { recursive: true });

const extra = (o: unknown, expected: string[]) =>
  o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o).filter((k) => !expected.includes(k)) : [];
const missingKeys = (o: unknown, expected: string[]) =>
  o && typeof o === "object" && !Array.isArray(o) ? expected.filter((k) => !(k in o)) : expected;

let failures = 0;
let networkDown = 0;
const base = feed.transport.baseUrl.replace(/\/+$/, "");
say(`TMB iTransit verification — ${new Date().toISOString()} — stops: ${stops.join(", ")}`);

for (const code of stops) {
  const url = withQuery(`${base}/itransit/bus/parades/${code}`, auth.query);
  say(`\n== stop ${code}: GET ${redactUrl(url)}`);
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { accept: "application/json" } });
  } catch (e) {
    say(`NETWORK  ${(e as Error).message}`);
    networkDown++;
    continue;
  }
  let text: string;
  try {
    text = await readText(res);
  } catch (e) {
    say(`FAIL     ${(e as Error).message}`);
    failures++;
    continue;
  }
  say(`HTTP     ${res.status} ${res.headers.get("content-type") ?? "?"} ${text.length} bytes`);
  if (res.status === 401 || res.status === 403) {
    say("FAIL     TMB rejected the keys (check TMB_APP_ID / TMB_APP_KEY and that the app is active).");
    failures++;
    continue;
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    say("FAIL     response is not JSON");
    failures++;
    continue;
  }
  const file = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "")}-stop${code}.json`);
  writeFileSync(file, scrub(JSON.stringify(body, null, 2)));
  say(`SAVED    ${file} (redacted)`);

  // Raw shape vs the official spec (drift is reported, never patched over).
  const b = body as { timestamp?: unknown; parades?: unknown[] };
  const drift: string[] = [];
  const known = new Set<string>();
  const note = (where: string, o: unknown, keys: string[]) => {
    const undocumented = KNOWN_UNDOCUMENTED[where] ?? [];
    const x = extra(o, keys).filter((k) => !undocumented.includes(k) || (known.add(`${where}.${k}`), false));
    const m = missingKeys(o, keys).filter((k) => k !== "id_bus"); // id_bus is optional per spec
    if (x.length) drift.push(`${where}: unexpected ${x.join(",")}`);
    if (m.length) drift.push(`${where}: missing ${m.join(",")}`);
  };
  note("top", body, SPEC_KEYS.top);
  const parades = Array.isArray(b.parades) ? b.parades : [];
  const namespaces = new Map<string, number>();
  let buses = 0;
  for (const p of parades) {
    note("parada", p, SPEC_KEYS.parada);
    for (const l of (p as { linies_trajectes?: unknown[] }).linies_trajectes ?? []) {
      note("linia", l, SPEC_KEYS.linia);
      const ns = String((l as { transit_namespace?: unknown }).transit_namespace ?? "missing");
      const pb = (l as { propers_busos?: unknown[] }).propers_busos ?? [];
      namespaces.set(ns, (namespaces.get(ns) ?? 0) + pb.length);
      for (const bus of pb) {
        note("bus", bus, SPEC_KEYS.bus);
        buses++;
      }
    }
  }
  const ts = typeof b.timestamp === "number" ? b.timestamp : null;
  say(`SHAPE    parades=${parades.length} buses=${buses} namespaces=${JSON.stringify(Object.fromEntries(namespaces))} timestamp=${ts !== null ? new Date(ts).toISOString() + ` (age ${Math.round((Date.now() - ts) / 1000)} s)` : "missing"}`);
  say(drift.length ? `DRIFT    ${[...new Set(drift)].join("; ")}` : "DRIFT    none — keys match the official spec");
  if (known.size) say(`KNOWN    undocumented field(s) present, tolerated and not interpreted: ${[...known].join(", ")}`);

  // End to end through the server's adapter.
  const out = await tmbIbusAdapter.fetch(
    feed,
    { fetch, env: process.env, now: () => Date.now(), timeoutMs: 15000, maxBytes: 1024 * 1024 },
    { stopCode: code },
  );
  if (!out.ok) {
    say(`FAIL     adapter: ${out.reason} — ${out.detail}`);
    failures++;
    continue;
  }
  if (out.kind !== "stop-arrivals") {
    say(`FAIL     adapter returned ${out.kind}`);
    failures++;
    continue;
  }
  const foreign = out.arrivals.filter((a) => a.foreignNamespace).length;
  say(`ADAPTER  shape=${out.shape} arrivals=${out.arrivals.length} (TMB ${out.arrivals.length - foreign}, other operators dropped ${foreign})`);
  for (const a of out.arrivals.slice(0, 5)) {
    const when = a.absoluteArrival !== null ? new Date(a.absoluteArrival * 1000).toISOString() : `${a.secondsToArrival}s`;
    say(`         ${a.routeShortName} → ${a.destination ?? "?"} at ${when}${a.foreignNamespace ? ` [${a.foreignNamespace}, dropped]` : ""}`);
  }
  if (out.shape !== "itransit-parades") {
    say("FAIL     primary iTransit shape not recognised (fell back to legacy)");
    failures++;
  } else if (buses === 0) {
    say("WARN     no buses at this stop right now — run again in service hours or with another stop code");
  } else say("PASS");
}

// Raw captures (saved redacted for review / fixtures), then each source end to end through the
// server's RealtimeService and the local static store.
const probes: Array<[string, string]> = [
  ["imetro", `${base}/itransit/metro/estacions?estacions=${METRO_STATION}`],
  ["alerts-metro", `${base}/alerts/metro/channels/WEB`],
  ["alerts-bus", `${base}/alerts/bus/channels/WEB`],
];
for (const [name, rawUrl] of probes) {
  const url = withQuery(rawUrl, auth.query);
  say(`\n== capture ${name}: GET ${redactUrl(url)}`);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { accept: "application/json" } });
    const text = await readText(res);
    say(`HTTP     ${res.status} ${res.headers.get("content-type") ?? "?"} ${text.length} bytes`);
    if (res.status === 401 || res.status === 403) {
      say("FAIL     keys rejected for this API");
      failures++;
      continue;
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      say("NOTE     not JSON; not saved");
      continue;
    }
    const file = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "")}-${name}.json`);
    writeFileSync(file, scrub(JSON.stringify(body, null, 2)));
    say(`SAVED    ${file} (redacted)`);
  } catch (e) {
    const tooLarge = e instanceof RtFetchError && e.kind === "too-large";
    if (tooLarge) failures++;
    say(`${tooLarge ? "FAIL    " : "NETWORK "} ${(e as Error).message}`);
  }
}

let store: ReturnType<typeof openCurrentStore> | null = null;
try {
  store = openCurrentStore(region.id, process.env.TRANSIT_MCP_DATA_DIR ?? "data", { stopNameVocabulary: region.stopNameVocabulary ?? null });
} catch (e) {
  say(`\nSKIP     end-to-end checks: no static store (${(e as Error).message}); run \`npm run ingest\` first.`);
  failures++;
}
if (store) {
  const svc = new RealtimeService(region, store, { env: { ...process.env, TRANSIT_MCP_OFFLINE: undefined }, offline: false });
  const show = (snap: RtSnapshot<unknown>) => {
    say(`COVERAGE ${snap.coverage}${snap.note.reason ? ` (${snap.note.reason})` : ""} — ${snap.note.detail}`);
    if (snap.sourceUrl) say(`URL      ${snap.sourceUrl}`);
  };

  const metroStop = store.findStopsByCode(METRO_STATION).find((s) => s.stopId.startsWith("TMB_1."));
  say(`\n== end to end: metro arrivals, station ${METRO_STATION} (${metroStop?.stopId ?? "no static TMB_1 stop"})`);
  const m = await svc.stopArrivals("tmb", METRO_STATION, metroStop?.stopId);
  show(m);
  for (const a of m.items.slice(0, 6)) {
    say(`         ${a.routeShortName} dir ${a.directionId ?? "?"} → ${a.destination ?? "?"} at ${a.predictedArrival !== null ? new Date(a.predictedArrival * 1000).toISOString() : "?"} [${a.stopId ?? "unresolved"}]`);
  }
  if (m.coverage !== "live" || m.feedId !== "tmb-metro-arrivals") {
    say("FAIL     metro arrivals not live through the server");
    failures++;
  } else if (m.items.length === 0) say("WARN     no trains listed right now — run again in service hours");
  else if (m.items.some((a) => a.stopId !== metroStop?.stopId)) {
    say("FAIL     a metro prediction was not attached to the station's static platform");
    failures++;
  } else say("PASS     metro arrivals");

  // Metro and bus alerts are independent feeds, each with its own resolution gate and coverage label.
  for (const feedId of ["tmb-alerts-metro", "tmb-alerts-bus"]) {
    say(`\n== end to end: service alerts, feed ${feedId} (channel WEB)`);
    const al = await svc.alerts("tmb", feedId);
    show(al);
    const r = al.resolution;
    if (r) {
      say(`RESOLVE  ${al.items.length} alert(s); selectors ${r.informedEntitiesResolved}/${r.informedEntitiesTotal} matched static entities; unresolved ${JSON.stringify(r.unresolvedReasons)}`);
    }
    const ents = al.items.flatMap((a) => a.informedEntities);
    const viaShared = ents.filter((e) => e.stopId?.startsWith("AMB_")).length;
    const unlocated = ents.filter((e) => e.unlocatedRouteId).length;
    if (viaShared || unlocated) say(`CROSSWALK ${viaShared} stop(s) resolved through the shared TMB/AMB stop-code registry (same code + identical name + served by the alert's line); ${unlocated} selector(s) on a known line with a stop not located`);
    const effects = new Map<string, number>();
    for (const a of al.items) effects.set(a.effect, (effects.get(a.effect) ?? 0) + 1);
    say(`EFFECTS  ${JSON.stringify(Object.fromEntries(effects))}`);
    if (al.coverage === "no-data") {
      say(`FAIL     ${feedId} not parsed end to end`);
      failures++;
    } else if (al.coverage === "live") say(`PASS     ${feedId} (live)`);
    else say(`PASS     ${feedId} parsed end to end; NOT used as live (${al.note.reason}) — see COVERAGE above`);
  }
  store.close();
}

if (networkDown === stops.length) {
  console.error("\nTMB VERIFY: network unavailable — nothing verified.");
  process.exit(3);
}
console.log(failures ? `\nTMB VERIFY: ${failures} failure(s).` : "\nTMB VERIFY: OK — keys are redacted in all output above.");
process.exit(failures ? 1 : 0);
