/**
 * Audit (not part of the build): would another static GTFS feed add timetable data where the
 * ingested store has none?
 *
 *   npx tsx scripts/audit-feed-gaps.ts <unzipped GTFS dir> <boundary geojson> [docs/coverage/catalonia-municipalities.json]
 *
 * Uses the same service window and the same municipality assignment as `npm run coverage:geo`
 * (the window is read from the inventory). For each municipality the inventory leaves without a
 * usable timetable, prints how many of the feed's stops lie inside it, and how many of those have
 * service in the window. The feed is untrusted input: it is parsed, never executed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import { locate, parseBoundaries } from "../src/coverage/geography.js";

const [feedDir, boundsPath, invPath = "docs/coverage/catalonia-municipalities.json"] = process.argv.slice(2);
if (!feedDir || !boundsPath) {
  console.error("usage: npx tsx scripts/audit-feed-gaps.ts <unzipped GTFS dir> <boundary geojson> [inventory json]");
  process.exit(2);
}
const csv = (f: string): Record<string, string>[] => {
  try {
    return parse(readFileSync(join(feedDir, f), "utf8"), { columns: true, bom: true, skip_empty_lines: true, trim: true, max_record_size: 1 << 20 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
};

const inv = JSON.parse(readFileSync(invPath, "utf8")) as {
  window: { firstServiceDate: string; days: number };
  municipalities: Array<{ code: string; name: string; timetable: boolean }>;
};
const { firstServiceDate, days: windowDays } = inv.window;
const DOW = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const start = Date.UTC(+firstServiceDate.slice(0, 4), +firstServiceDate.slice(4, 6) - 1, +firstServiceDate.slice(6, 8));
const window = Array.from({ length: windowDays }, (_, i) => {
  const d = new Date(start + i * 86_400_000);
  return { ymd: d.toISOString().slice(0, 10).replaceAll("-", ""), dow: DOW[d.getUTCDay()]! };
});

const active = new Set<string>();
const calendar = csv("calendar.txt");
const exceptions = csv("calendar_dates.txt");
for (const { ymd, dow } of window) {
  for (const c of calendar) if (c.start_date! <= ymd && ymd <= c.end_date! && c[dow] === "1") active.add(c.service_id!);
  for (const e of exceptions) if (e.date === ymd && e.exception_type === "1") active.add(e.service_id!);
  for (const e of exceptions) if (e.date === ymd && e.exception_type === "2") active.delete(e.service_id!);
}
const trips = new Set(csv("trips.txt").filter((t) => active.has(t.service_id!)).map((t) => t.trip_id!));
const served = new Set<string>();
for (const st of csv("stop_times.txt")) if (trips.has(st.trip_id!)) served.add(st.stop_id!);

const bounds = parseBoundaries(JSON.parse(readFileSync(boundsPath, "utf8")));
const missing = new Map(inv.municipalities.filter((m) => !m.timetable).map((m) => [m.code, m.name]));
const inside = new Map<string, { stops: number; served: number }>();
let servedInBoundaries = 0;
for (const s of csv("stops.txt")) {
  if (s.location_type && s.location_type !== "0") continue;
  const p = locate(bounds, Number(s.stop_lat), Number(s.stop_lon));
  if (p.code === null) continue;
  if (served.has(s.stop_id!)) servedInBoundaries++;
  if (!missing.has(p.code)) continue;
  const h = inside.get(p.code) ?? { stops: 0, served: 0 };
  h.stops++;
  if (served.has(s.stop_id!)) h.served++;
  inside.set(p.code, h);
}
console.log(
  JSON.stringify(
    {
      window: { firstServiceDate, days: windowDays },
      activeServices: active.size,
      activeTrips: trips.size,
      servedStops: served.size,
      servedStopsInBoundaries: servedInBoundaries,
      municipalitiesWithoutData: missing.size,
      feedStopsInThem: [...inside].map(([code, h]) => ({ municipality: missing.get(code), stops: h.stops, servedInWindow: h.served })),
    },
    null,
    1,
  ),
);
