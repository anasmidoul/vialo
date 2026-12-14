/**
 * Geographic coverage of Catalonia, regenerated from the ingested store:
 *
 *   npm run coverage:geo -- [--fetch] [--data DIR] [--boundaries FILE] [--out DIR] [--check]
 *
 * --fetch       download the official municipal boundaries (ICGC WFS, CC BY 4.0) into
 *               DIR/downloads/geo/ (needed once; the file is not committed)
 * --check       regenerate and fail if the committed docs/coverage/ files differ
 *
 * Writes docs/coverage/catalonia-municipalities.json (machine-readable) and
 * docs/coverage/catalonia-coverage.md (report). The window is the 7 service days from the store's
 * ingest date, so the output depends only on the store and the boundary file, not on today's date.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toLocal } from "../src/core/time.js";
import { buildInventory, MIN_HOP_SECONDS, PLAUSIBLE_ANY_SPEED_M, parseBoundaries, type Inventory } from "../src/coverage/geography.js";
import { readStoreFacts, type AlertQuality } from "../src/coverage/store-facts.js";
import { getRegion } from "../src/regions/index.js";
import { openCurrentStore } from "../src/store/index.js";

const args = process.argv.slice(2);
const arg = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const DATA_DIR = arg("data", process.env.TRANSIT_MCP_DATA_DIR ?? "data");
const BOUNDARIES = arg("boundaries", join(DATA_DIR, "downloads", "geo", "icgc-municipis-50000.geojson"));
const OUT = arg("out", fileURLToPath(new URL("../docs/coverage/", import.meta.url)));
const CHECK = args.includes("--check");
const WINDOW_DAYS = 7;

const WFS_URL =
  "https://geoserveis.icgc.cat/servei/catalunya/divisions-administratives/wfs?service=WFS&version=2.0.0&request=GetFeature" +
  "&typeNames=divisions_administratives_wfs:divisions_administratives_municipis_50000&outputFormat=GEOJSON&srsName=EPSG:4326";
const MAX_BOUNDARY_BYTES = 64 * 1024 * 1024;

/**
 * Alert quality of the Catalonia operators that publish alerts, from the measurements documented in
 * README.md and docs/entity-resolution.md. An operator with an alerts feed and no entry here fails the run.
 */
const ALERT_QUALITY: AlertQuality = {
  fgc: { level: "live", note: "live GTFS-RT alerts; 100% of their selectors matched the timetable (2026-12-11)." },
  "renfe-rodalies": { level: "partial", note: "live GTFS-RT alerts, but Renfe publishes every notice as UNKNOWN_EFFECT and names whole lines, so whether a given trip is affected stays unknown." },
  amb: { level: "partial", note: "live GTFS-RT alerts, found stale when checked on 2026-12-12 and 2026-12-13 (the server labels them stale when they are)." },
  tmb: { level: "partial", note: "only with the user's own TMB key; metro alerts are used when a snapshot passes the 90% matching check, bus alerts did not pass it (measured 2026-12-12 and 2026-12-13) and are not used as live." },
};

async function fetchBoundaries(): Promise<void> {
  mkdirSync(dirname(BOUNDARIES), { recursive: true });
  const res = await fetch(WFS_URL, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`ICGC WFS answered HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BOUNDARY_BYTES) throw new Error(`boundary download is ${buf.length} bytes, over the ${MAX_BOUNDARY_BYTES} limit`);
  parseBoundaries(JSON.parse(buf.toString("utf8"))); // validate before keeping it
  writeFileSync(BOUNDARIES, buf);
  writeFileSync(`${BOUNDARIES}.meta.json`, JSON.stringify({ url: WFS_URL, retrievedAt: new Date().toISOString(), bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") }, null, 2) + "\n");
  console.error(`boundaries saved: ${BOUNDARIES}`);
}

if (args.includes("--fetch")) await fetchBoundaries();
if (!existsSync(BOUNDARIES)) {
  console.error(`No boundary file at ${BOUNDARIES}. Run once with --fetch (downloads the ICGC municipal boundaries, CC BY 4.0).`);
  process.exit(2);
}
const raw = readFileSync(BOUNDARIES);
if (raw.length > MAX_BOUNDARY_BYTES) throw new Error("boundary file too large");
const bounds = parseBoundaries(JSON.parse(raw.toString("utf8")));
const boundaryMeta = existsSync(`${BOUNDARIES}.meta.json`) ? (JSON.parse(readFileSync(`${BOUNDARIES}.meta.json`, "utf8")) as { retrievedAt?: string }) : {};

const region = getRegion(process.env.TRANSIT_MCP_REGION ?? "catalonia");
const store = openCurrentStore(region.id, DATA_DIR, { stopNameVocabulary: region.stopNameVocabulary ?? null });
const prov = store.provenance();
const windowStart = toLocal(Math.floor(Date.parse(prov.ingestedAt) / 1000), region.timezone).date;
const { stops, capabilities } = readStoreFacts({ db: store.database, activeServices: (d) => store.activeServices(d), region, windowStart, windowDays: WINDOW_DAYS }, ALERT_QUALITY);
const inv = buildInventory(bounds, stops, capabilities);

const meta = {
  description: "Geographic coverage of Catalonia by the Vialo data: per municipality, whether the ingested timetable has usable stops, and what live, disruption and fare support they have. Generated by scripts/geo-coverage.ts; do not edit by hand.",
  boundaries: {
    source: "Institut Cartogràfic i Geològic de Catalunya (ICGC), Divisions administratives, municipis 1:50.000",
    url: WFS_URL,
    licence: "CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/); attribution: Institut Cartogràfic i Geològic de Catalunya (ICGC)",
    sha256: createHash("sha256").update(raw).digest("hex"),
    retrievedAt: boundaryMeta.retrievedAt ?? null,
    municipalities: bounds.length,
  },
  store: { regionId: prov.regionId, storeVersion: prov.storeVersion, ingestedAt: prov.ingestedAt, feeds: prov.feeds },
  window: { firstServiceDate: windowStart, days: WINDOW_DAYS },
  method: {
    stop: "A boarding point (GTFS location_type 0) counts for a municipality when its coordinates are valid, it lies inside the municipality (no snapping: a stop just across a boundary, coastal or on land, is outside), it has scheduled service in the window, and at least one of its timetable hops has a believable speed.",
    plausibility: `A hop is believable if it is at most ${PLAUSIBLE_ANY_SPEED_M} m, or its average speed (time at least ${MIN_HOP_SECONDS} s) is at most 350 km/h for rail, 120 km/h for metro/tram/funicular and 130 km/h for road vehicles. A hop timed at zero minutes is no evidence either way. A stop none of whose hops is believable is listed as implausible-position and not counted.`,
    timetable: "true when the municipality has at least one counted stop.",
    live: "Best level among the routes at its counted stops: live-trip-updates (an operator whose GTFS-RT trip updates were measured, for the route types that carried live data), live-stop-level-with-user-key (TMB, only with the user's own key), scheduled-only. Live data covers part of an operator's trips (see README), never all.",
    disruptions: "Best alert level among the operators at its counted stops: live, partial (alerts exist but with documented gaps) or unavailable.",
    fares: "supported when a counted stop is in an ATM integrated fare zone used by the fare rules and is served by a route of the integrated network (STI_Barcelona); otherwise unknown.",
    caveats: [
      "A municipality with a counted stop may still have parts (other villages, hamlets) without any stop.",
      "Municipalities without data may have no public transport at all, or service that no ingested dataset publishes: the store cannot tell these apart.",
      "Position checks catch stops placed far from their route, not small offsets: a stop a few hundred metres off can still be counted in a neighbouring municipality.",
    ],
  },
};

const json = JSON.stringify({ ...meta, totals: inv.totals, provinces: inv.provinces, comarques: inv.comarques, operators: inv.operators, excludedStops: inv.excluded, stopsOutsideBoundaries: inv.stopsOutsideBoundaries, implausibleStops: inv.implausibleStops, municipalities: inv.municipalities }, null, 1) + "\n";
const md = renderMarkdown(inv, meta);

const files: Array<[string, string]> = [
  [join(OUT, "catalonia-municipalities.json"), json],
  [join(OUT, "catalonia-coverage.md"), md],
];
if (CHECK) {
  const diff = files.filter(([p, c]) => !existsSync(p) || readFileSync(p, "utf8") !== c).map(([p]) => p);
  if (diff.length) {
    console.error(`coverage:geo --check: differs from the committed output: ${diff.join(", ")}`);
    process.exit(1);
  }
  console.error("coverage:geo --check: committed output matches the store and boundary file.");
} else {
  mkdirSync(OUT, { recursive: true });
  for (const [p, c] of files) writeFileSync(p, c);
  console.error(`wrote ${files.map(([p]) => p).join(", ")}`);
}
console.error(JSON.stringify(inv.totals));

function pct(n: number, d: number): string {
  return d ? `${((100 * n) / d).toFixed(1)}%` : "–";
}

function renderMarkdown(i: Inventory, m: typeof meta): string {
  const t = i.totals;
  const row = (a: { name: string; municipalities: number; withTimetable: number; withLiveTripUpdates: number; withLive: number; withDisruptions: number; withFares: number; withoutData: number }) =>
    `| ${a.name} | ${a.municipalities} | ${a.withTimetable} (${pct(a.withTimetable, a.municipalities)}) | ${a.withLiveTripUpdates} | ${a.withLive} | ${a.withDisruptions} | ${a.withFares} | ${a.withoutData} |`;
  const head = "| | Municipalities | With timetable | Live trip updates | Any live data¹ | Disruption alerts² | Integrated fares | No usable data |\n|---|---:|---:|---:|---:|---:|---:|---:|";
  const missing = i.municipalities.filter((x) => !x.timetable);
  const byComarca = new Map<string, string[]>();
  for (const x of missing) {
    const label = x.stopsWithoutService ? `${x.name} (${x.stopsWithoutService} stop(s) with no service in the window, e.g. seasonal routes)` : x.name;
    byComarca.set(`${x.comarca} (${x.province})`, [...(byComarca.get(`${x.comarca} (${x.province})`) ?? []), label]);
  }
  const live = (l: string) => ({ "live-trip-updates": "live trip updates", "live-stop-level-with-user-key": "stop-level, user key", "scheduled-only": "timetable only" })[l] ?? l;
  return [
    "# Geographic coverage of Catalonia",
    "",
    "Generated by `npm run coverage:geo` from the ingested store and the official municipal boundaries; do not edit by hand. Machine-readable version: [`catalonia-municipalities.json`](catalonia-municipalities.json).",
    "",
    `- **Store:** \`${m.store.storeVersion}\`, ingested ${m.store.ingestedAt}; feeds ${m.store.feeds.map((f) => `\`${f.feedId}\` (${f.version.slice(0, 12)}, source date ${f.sourceLastModified ?? "unknown"})`).join(", ")}.`,
    `- **Service window:** ${m.window.days} days from ${m.window.firstServiceDate}.`,
    `- **Boundaries:** ${m.boundaries.source}, ${m.boundaries.municipalities} municipalities, retrieved ${m.boundaries.retrievedAt ?? "(date not recorded)"}; ${m.boundaries.licence}.`,
    "",
    "## What the numbers mean",
    "",
    `The denominator is the **${i.totals.municipalities} municipalities** of the official ICGC layer. A municipality counts as having data when at least one stop inside it is in the timetable with service in the window and a believable position. That says **nothing about how much of the municipality is served**, and a municipality without data may simply have no public transport. These are not percentages of Catalonia's area or population.`,
    "",
    `¹ Live trip updates, or TMB stop-level arrivals (only with the user's own TMB key). ² Live or partial alert coverage; see the operator table for what "partial" means per operator.`,
    "",
    "## Catalonia",
    "",
    head,
    row({ name: "**Catalonia**", ...t }),
    "",
    "## By province",
    "",
    head,
    ...i.provinces.map(row),
    "",
    "## By comarca",
    "",
    head.replace("| |", "| Comarca (province) |"),
    ...i.comarques.map((c) => row({ ...c, name: `${c.name} (${c.province})` })),
    "",
    "## Operators",
    "",
    "| Operator | Counted stops | Municipalities | Live | Alerts | Stops outside Catalonia | Notes |",
    "|---|---:|---:|---|---|---:|---|",
    ...i.operators.filter((o) => o.usableStops > 0 || o.stopsOutsideBoundaries > 0).map((o) => `| ${o.operatorId ? o.name : `agency \`${o.name}\``} | ${o.usableStops} | ${o.municipalities} | ${live(o.live)} | ${o.alerts} | ${o.stopsOutsideBoundaries} | ${o.note} |`),
    "",
    "## Stops not counted",
    "",
    `| Reason | Stops |\n|---|---:|\n${Object.entries(i.excluded).map(([k, n]) => `| ${k} | ${n} |`).join("\n")}`,
    "",
    i.stopsOutsideBoundaries.length ? `Stops outside Catalonia, by operator: ${i.stopsOutsideBoundaries.map((o) => `${o.operator} ${o.stops}`).join("; ")}.` : "",
    "",
    i.implausibleStops.length ? `Implausible positions (no timetable hop at a believable speed; listed for a human check): ${i.implausibleStops.map((s) => `\`${s.stopId}\` (${s.lat.toFixed(4)}, ${s.lon.toFixed(4)})`).join(", ")}.` : "No stop has an implausible position.",
    "",
    `## Municipalities without usable data (${missing.length})`,
    "",
    ...[...byComarca].sort((a, b) => a[0].localeCompare(b[0], "und")).map(([c, ns]) => `- **${c}** (${ns.length}): ${ns.sort((a, b) => a.localeCompare(b, "und")).join(", ")}`),
    "",
    "## Method",
    "",
    ...Object.entries(m.method).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `- ${x}`) : [`- **${k}:** ${v}`])),
    "",
  ].join("\n");
}
