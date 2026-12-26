/**
 * Runtime verification: drive the BUILT server (dist/src/index.js) over stdio with the official MCP
 * client, call every tool with realistic scenarios (incl. negative/honesty paths), and write a
 * Markdown transcript. Requires `npm run build` and an ingested store.
 *
 *   npx tsx scripts/mcp-transcripts.ts replay   # recorded real feeds of 2026-12-11 21:45 local, fixed clock
 *   npx tsx scripts/mcp-transcripts.ts live     # current time, live public Renfe/FGC/AMB feeds (no credentials)
 *   npx tsx scripts/mcp-transcripts.ts first-use # the canonical first conversation, live, no credentials:
 *                                               # "how do I get to X from here?" → pick → plan → fare → disruptions → board
 *   npx tsx --env-file-if-exists=.env scripts/mcp-transcripts.ts live-tmb
 *                                               # TMB scenarios with the operator's TMB keys (URLs are redacted)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { replayDir } from "../test/realtime/helpers.js";

const mode = ["live", "live-tmb", "first-use"].includes(process.argv[2] ?? "") ? process.argv[2]! : "replay";
const env: Record<string, string> = { ...(process.env as Record<string, string>) };
if (mode === "live-tmb") {
  if (!env.TMB_APP_ID || !env.TMB_APP_KEY) {
    console.error("live-tmb needs TMB_APP_ID and TMB_APP_KEY (see docs/tmb-credentials.md).");
    process.exit(2);
  }
} else {
  env.TMB_APP_ID = "";
  env.TMB_APP_KEY = "";
}
if (mode === "replay") {
  // Renfe snapshots are public; FGC/AMB ones are maintainer-only and included when present.
  env.TRANSIT_MCP_RT_REPLAY_DIR = replayDir();
  env.TRANSIT_MCP_NOW_EPOCH_MS = String((1797021903 + 30) * 1000); // 30 s after the Renfe recording
}

const transport = new StdioClientTransport({ command: process.execPath, args: ["dist/src/index.js"], env, stderr: "pipe" });
const client = new Client({ name: "transcript", version: "1" });
await client.connect(transport);

const out: string[] = [
  `# MCP transcript — ${mode} mode`,
  "",
  `Generated ${new Date().toISOString()} by \`npx tsx scripts/mcp-transcripts.ts ${mode}\` against the built server (\`dist/src/index.js\`) over stdio.`,
  mode === "replay"
    ? "Real-time: recorded real Renfe/FGC GTFS-RT snapshots of 2026-12-11 ~20:45Z, clock fixed 30 s later (the AMB recording of 2026-12-12 is not exercised here; AMB is covered by tests on synthetic AMB feeds); feeds are labelled `[REPLAY of recorded snapshot]` in provenance."
    : mode === "live" || mode === "first-use"
      ? `Real-time: live public Renfe/FGC/AMB feeds at the time of the run. No TMB/ATM credentials configured.${mode === "first-use" ? " Each step uses only what the previous answer returned; the rider's choice among candidates is taken as the first one listed, as a rider near it would." : ""}`
      : "Real-time: live feeds at the time of the run, with the server operator's TMB keys configured (key values are redacted in every URL the server returns). TMB scenarios only; the general scenarios are in live.md.",
  "",
];

type Structured = Record<string, unknown>;
async function call(title: string, name: string, args: Record<string, unknown>): Promise<Structured> {
  const t0 = performance.now();
  const r = await client.callTool({ name, arguments: args });
  const ms = Math.round(performance.now() - t0);
  const s = (r.structuredContent ?? {}) as Structured;
  const text = (r.content as Array<{ text: string }>)[0]?.text.split("\n\n")[0] ?? "";
  const keys = ["coverage", "coverageNote", "status", "error", "realtimeOperators"].filter((k) => k in s);
  out.push(
    `## ${title}`,
    "",
    `\`${name}\` \`${JSON.stringify(args)}\` — ${ms} ms${r.isError ? " — **isError**" : ""}`,
    "",
    "```text",
    text,
    "```",
    "",
  );
  if (keys.length) out.push("```json", JSON.stringify(Object.fromEntries(keys.map((k) => [k, s[k]])), null, 2).slice(0, 2500), "```", "");
  const prov = (s.realtimeProvenance ?? (s.report as Structured | undefined)?.provenance) as unknown[] | undefined;
  if (prov?.length) out.push("Provenance (first 2):", "```json", JSON.stringify(prov.slice(0, 2), null, 2), "```", "");
  return s;
}

/** The canonical first conversation: a shared location, a destination by name, then what a rider asks next. */
async function firstUse(where: string, lat: number, lon: number, toQuery: string): Promise<void> {
  out.push(`# ${where}`, "");
  const asked = await call(`How do I get to ${toQuery} from here? (${where}, location shared with consent)`, "plan_journey", {
    from_lat: lat, from_lon: lon, location_consent: true, to_query: toQuery,
  });
  const cands = (asked.destination as { candidates?: Array<{ stopId: string; name: string }> } | undefined)?.candidates;
  const to = cands?.[0];
  const planned = to
    ? await call(`…the rider picks "${to.name}" [${to.stopId}]`, "plan_journey", { from_lat: lat, from_lon: lon, location_consent: true, to_stop_id: to.stopId })
    : asked;
  const plan = planned.plan as { alternatives: Array<{ itinerary: { legs: Array<Record<string, unknown>> } }>; recommended: number } | undefined;
  const itinerary = plan?.alternatives[plan.recommended]?.itinerary;
  const ride = itinerary?.legs.find((l) => l.mode === "transit") as { fromStopId: string; toStopId: string; routeId: string } | undefined;
  if (!itinerary || !ride) {
    out.push("_No itinerary was returned, so the follow-up questions were not asked._", "");
    return;
  }
  await call("How much does it cost? (first ride of the recommended option)", "fare_quote", { from_stop_id: ride.fromStopId, to_stop_id: ride.toStopId, route_id: ride.routeId });
  await call("Is anything disrupted on that journey?", "check_journey_disruptions", { itinerary });
  await call("When does it leave? (board of the boarding stop)", "stop_board", { stop_id: ride.fromStopId, window_minutes: 40, limit: 6 });
}

if (mode === "first-use") {
  await firstUse("Barcelona, near Sants", 41.3795, 2.1404, "Plaça Catalunya");
  await firstUse("Lleida, city centre", 41.6176, 0.62, "Balaguer");
} else if (mode === "live-tmb") {
  await call("TMB coverage as reported by the server", "coverage_report", {});
  await call("Next bus at TMB stop 108 (live iTransit)", "stop_board", { stop_id: "TMB_2.108.698907", window_minutes: 30, limit: 6 });
  await call("Next metro at Espanya L1 (live i-Metro)", "stop_board", { stop_id: "TMB_1.122", window_minutes: 30, limit: 6 });
  await call("TMB service alerts near Pl. Espanya (metro feed live, bus feed scheduled-only)", "service_alerts", { lat: 41.375, lon: 2.149, location_consent: true });
  await call("Metro journey disruption check, L1 → L5 via Plaça de Sants (live metro alerts; no trip-level live data)", "check_journey_disruptions", { from_stop_id: "TMB_1.111", to_stop_id: "TMB_1.519" });
} else {
await call("What can this server tell me? (coverage)", "coverage_report", {});
await call("How do I top up my Burgos bus card? (its web top-up is out of service: says so)", "transport_card", { card: "burgos-bonobur" });
await call("Ambiguous stop code → candidates", "resolve_stop", { query: "324" });
await call("Stop code disambiguated by operator", "resolve_stop", { query: "324", operator_id: "tmb" });
await call("Unknown stop code → not-found, no guess", "resolve_stop", { query: "999999" });
await call("Lines at FGC Catalunya", "lines_at_stop", { stop_id: "FGC_PC" });
await call("When is the next train at Passeig de Gràcia? (Rodalies)", "stop_board", { stop_id: "ROD_71802", window_minutes: 40, limit: 8 });
const near = await call("What public transport is closest to me? (Pl. Catalunya, consented)", "nearby", { lat: 41.387, lon: 2.17, location_consent: true, limit: 5 });
const busStop = JSON.stringify(near).match(/"(TMB_2\.[^"]+)"/)?.[1];
if (busStop) await call("When is the next bus at this stop? (TMB, no credentials)", "stop_board", { stop_id: busStop, window_minutes: 30, limit: 5 });
await call("Location withheld → asks for a place instead", "nearby", { lat: 41.387, lon: 2.17, location_consent: false });
await call("Is there a disruption affecting services near me?", "service_alerts", { lat: 41.387, lon: 2.17, location_consent: true });
// H2 (release audit): a name found in several towns is asked, never chosen by proximity to the other end.
await call("How do I get to Plaça Catalunya from here? (from Sants, consented; the name exists in several towns → asks)", "plan_journey", {
  from_lat: 41.3795, from_lon: 2.1404, location_consent: true, to_query: "Plaça Catalunya", ...(mode === "replay" ? { date: "2026-12-11", time: "21:50" } : {}),
});
await call("…after the rider picks Plaça de Catalunya (Rodalies, Barcelona)", "plan_journey", {
  from_lat: 41.3795, from_lon: 2.1404, location_consent: true, to_stop_id: "ROD_78805", ...(mode === "replay" ? { date: "2026-12-11", time: "21:50" } : {}),
});
await call("City name shared with a Barcelona metro station → asks (Girona → Barcelona Sants)", "plan_journey", {
  from_query: "Girona", to_query: "Barcelona Sants", ...(mode === "replay" ? { date: "2026-12-11", time: "21:46" } : {}),
});
await call("City name shared with a Barcelona metro station → asks (Barcelona Sants → Tarragona)", "plan_journey", {
  from_query: "Barcelona Sants", to_query: "Tarragona", ...(mode === "replay" ? { date: "2026-12-11", time: "21:46" } : {}),
});
await call("Multimodal FGC + metro with fares (Sant Cugat → Sants)", "plan_journey", {
  from_stop_id: "FGC_SC", to_stop_id: "TMB_1.518", ...(mode === "replay" ? { date: "2026-12-11", time: "21:46" } : {}),
});
await call("Coordinates without consent → refused", "plan_journey", { from_lat: 41.387, from_lon: 2.17, to_stop_id: "ROD_71802" });
await call("Fare between two stops (metro → FGC, 3 zones)", "fare_quote", { from_stop_id: "TMB_1.111", to_stop_id: "FGC_AB" });
await call("Cheapest title, eligibility not asked (44 trips, 1 zone)", "recommend_fare_title", { trips_per_month: 44, zones: 1 });
await call("Cheapest title, under-30 confirmed (44 trips, 1 zone)", "recommend_fare_title", { trips_per_month: 44, zones: 1, rider_categories: ["menors_30"] });
await call("Over-30, 3 days/week (26 trips, 1 zone), no category", "recommend_fare_title", { trips_per_month: 26, zones: 1, rider_categories: [] });
await call("Under-30 crossing zones 1↔3", "recommend_fare_title", { trips_per_month: 44, zones: 3, rider_categories: ["menors_30"] });
}

if (mode === "replay") {
  const sched = await call("Scheduled plan Bellvitge → Sant Andreu (real-time ignored)", "plan_journey", {
    from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46", apply_realtime: false,
  });
  const plan = sched.plan as { alternatives: Array<{ itinerary: unknown }>; recommended: number };
  await call("Disruption check of that planned journey (canceled R2 in the real feed)", "check_journey_disruptions", {
    itinerary: plan.alternatives[plan.recommended]!.itinerary,
  });
  await call("Same query with real-time applied", "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" });
  // H1 (release audit): Renfe attaches effect-less notices about other lines' works to R1; an on-time R1 is not at-risk.
  await call("On-time R1 Sants → Plaça de Catalunya named by Renfe line notices with no effect (H1: partially-unknown, not at-risk)", "check_journey_disruptions", {
    from_stop_id: "ROD_71801", to_stop_id: "ROD_78805", date: "2026-12-11", time: "21:46",
  });
  await call("Metro-only journey → cannot assess (no TMB live data)", "check_journey_disruptions", {
    from_stop_id: "TMB_1.111", to_stop_id: "TMB_1.518", date: "2026-12-11", time: "21:46",
  });
  // N1 + M4: FGC alerts name a STATION (FGC_PE) and ONE trip; legs and departures use platforms (FGC_PE3/PE4).
  await call("R5 Pl. Espanya → Monistrol on the train named by the rack-railway notice (N1: station alert reaches the platform leg)", "check_journey_disruptions", {
    from_stop_id: "FGC_PE", to_stop_id: "FGC_MO", date: "2026-12-11", time: "08:50",
  });
  await call("A later R5 on the same line and station (M4: another train's notice does not apply)", "check_journey_disruptions", {
    from_stop_id: "FGC_PE", to_stop_id: "FGC_MO", date: "2026-12-11", time: "22:20",
  });
  await call("Pl. Espanya FGC board: only notices of listed departures, labelled per train (M4)", "stop_board", { stop_id: "FGC_PE", window_minutes: 240, limit: 20 });
  await call("Same R5 train id on 2026-12-07 (another day's run): the notice dated 2026-12-11 does not apply", "check_journey_disruptions", {
    from_stop_id: "FGC_PE", to_stop_id: "FGC_MO", date: "2026-12-07", time: "08:50",
  });
}

const pid = transport.pid;
const rssKb = pid ? Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim()) : NaN;
out.push("## Server memory at rest", "", `Server RSS after the calls above: ${Math.round(rssKb / 1024)} MB (\`ps -o rss\`).`, "");
await client.close();
mkdirSync("docs/transcripts", { recursive: true });
writeFileSync(`docs/transcripts/${mode}.md`, out.join("\n"));
console.log(`wrote docs/transcripts/${mode}.md; server RSS ${Math.round(rssKb / 1024)} MB`);
