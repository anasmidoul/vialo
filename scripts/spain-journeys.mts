/**
 * Barcelona–Madrid door-to-door journeys on a REAL spain store (docs/spain.md, stage 6), checked against recorded
 * expectations: every leg (operator, line, train number, stops, times) of the best itinerary.
 *
 *   npx tsx scripts/spain-journeys.mts --data-dir <dir with store/spain> [--record]
 *
 * --record rewrites test/golden/spain-journeys-expected.json from this store (after a new feed download the
 * timetables differ: record again, and review the diff). Exit code 1 when an itinerary differs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { CsaPlanner } from "../src/journey/csa.js";
import type { Place, PlanRequest } from "../src/journey/types.js";
import { spain } from "../src/regions/spain.js";
import { openCurrentStore } from "../src/store/sqlite-store.js";

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const FILE = "test/golden/spain-journeys-expected.json";
const DATE = "20261217";
const at = (lat: number, lon: number, label: string): Place => ({ kind: "coord", lat, lon, label });
const JOURNEYS: Array<{ id: string; from: Place; to: Place; depart: string }> = [
  { id: "Sagrada Família → Puerta del Sol", from: at(41.4036, 2.1744, "Sagrada Família"), to: at(40.4168, -3.7038, "Puerta del Sol"), depart: "07:00" },
  { id: "Plaza de Castilla → Plaça de Catalunya", from: at(40.4669, -3.6889, "Plaza de Castilla"), to: at(41.387, 2.17, "Plaça de Catalunya"), depart: "08:00" },
  { id: "Sant Cugat Centre (FGC) → EMT 49", from: { kind: "stop", stopId: "FGC_SC" }, to: { kind: "stop", stopId: "EMT_49" }, depart: "06:30" },
  { id: "Alcalá de Henares (Cercanías) → Girona", from: { kind: "stop", stopId: "ROD_70103" }, to: { kind: "stop", stopId: "ROD_79300" }, depart: "09:00" },
];

const hhmm = (s: number) => `${String(Math.floor(s / 3600) % 24).padStart(2, "0")}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}`;
const store = openCurrentStore(spain.id, opt("data-dir") ?? "data", { stopNameVocabulary: spain.stopNameVocabulary });
const planner = new CsaPlanner(store, spain);
const name = (id: string) => store.getStop(id)?.name ?? id;

const got: Record<string, string[]> = {};
for (const j of JOURNEYS) {
  const [h, m] = j.depart.split(":").map(Number) as [number, number];
  const req: PlanRequest = { from: j.from, to: j.to, date: DATE, departSeconds: h * 3600 + m * 60 };
  const cpu0 = process.cpuUsage();
  const res = await planner.plan(req);
  const cpu = process.cpuUsage(cpu0);
  const it = res.itineraries[0];
  got[j.id] = it
    ? it.legs.map((l) =>
        l.mode === "transit"
          ? `${hhmm(l.scheduledDepartureSeconds)} ${l.operatorId} ${l.routeShortName ?? l.routeId}${l.tripShortName ? ` ${l.tripShortName}` : ""} ${name(l.fromStopId)} → ${name(l.toStopId)} ${hhmm(l.scheduledArrivalSeconds)}`
          : `walk ${Math.round(l.durationSeconds / 60)} min`,
      )
    : ["no itinerary"];
  console.log(`${j.id} (${DATE} ${j.depart}; ${Math.round((cpu.user + cpu.system) / 1000)} ms CPU, ${res.stats.connectionsFetched} connections)`);
  for (const l of got[j.id]!) console.log(`  ${l}`);
}

if (args.includes("--record")) {
  writeFileSync(FILE, JSON.stringify({ _comment: `Best itineraries on the spain store, ${DATE} (scripts/spain-journeys.mts).`, store: store.provenance().feeds.map((f) => `${f.feedId} ${f.version}`), journeys: got }, null, 2) + "\n");
  console.log(`recorded → ${FILE}`);
} else {
  const want = (JSON.parse(readFileSync(FILE, "utf8")) as { journeys: Record<string, string[]> }).journeys;
  const bad = JOURNEYS.filter((j) => JSON.stringify(want[j.id]) !== JSON.stringify(got[j.id]));
  for (const j of bad) console.log(`DIFFERS  ${j.id}\n  expected: ${want[j.id]?.join(" | ")}\n  got:      ${got[j.id]!.join(" | ")}`);
  console.log(`${JOURNEYS.length - bad.length}/${JOURNEYS.length} journeys as recorded`);
  process.exitCode = bad.length ? 1 : 0;
}
