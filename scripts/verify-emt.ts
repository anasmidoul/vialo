/**
 * Verify the EMT Madrid arrivals adapter against REAL keyed responses (server operator only). Until this passes and a
 * maintainer has reviewed the captures, the adapter stays unverified and its answers are never shown as live.
 *
 *   npm run verify:emt                 # default EMT stop 72
 *   npm run verify:emt -- 72 1234      # any EMT stop codes (= EMT stop_id)
 *
 * Credentials come only from the environment (EMT_EMAIL + EMT_PASSWORD, or EMT_CLIENT_ID + EMT_PASS_KEY; optional
 * EMT_API_KEY; `.env` is loaded if present). They and the session token are never printed, logged or written: every
 * output line and every saved file is scrubbed. The login answer is never saved (it names the account): only its
 * code and key names are printed. Raw arrivals answers are saved, scrubbed, OUTSIDE the repository
 * (VIALO_PRIVATE_DIR, default ../vialo-madrid-private/emt/): EMT data is not published with this project.
 *
 * Exit codes: 0 = the documented shape parsed end to end; 1 = failure (auth, shape, parse);
 *             2 = credentials not configured; 3 = network unavailable.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { emtArrivalsAdapter, parseArrivals } from "../src/realtime/adapters/emt-arrivals.js";
import { DEFAULT_MAX_BYTES, readBodyCapped, resolveAuth, RtFetchError } from "../src/realtime/http.js";
import { toLocal } from "../src/core/time.js";
import { getRegion } from "../src/regions/index.js";

const readText = async (res: Response) =>
  new TextDecoder().decode(await readBodyCapped(res, DEFAULT_MAX_BYTES, (e) => new RtFetchError("network", `network error while reading: ${(e as Error)?.name ?? "error"}`)));

/** Arrive keys the adapter reads, and the others the spec lists (reported, never interpreted). */
const READ_KEYS = ["line", "stop", "destination", "estimateArrive"];
const SPEC_KEYS = [...READ_KEYS, "bus", "isHead", "geometry", "DistanceBus", "positionTypeBus", "deviation"];

const region = getRegion("madrid");
const feed = region.realtimeFeeds.find((f) => f.adapter === "emt-arrivals");
if (!feed || feed.transport.kind !== "rest") {
  console.error("The Madrid region has no EMT arrivals feed configured.");
  process.exit(1);
}
const auth = resolveAuth(feed.auth, process.env);
if (!auth.login) {
  console.error("EMT credentials not configured: set EMT_EMAIL and EMT_PASSWORD (or EMT_CLIENT_ID and EMT_PASS_KEY) in .env or the server environment.");
  console.error("See docs/emt-credentials.md.");
  process.exit(2);
}
const secrets = new Set(Object.values(auth.login).filter((v) => v.length >= 4));
const scrub = (s: string) => [...secrets].reduce((acc, v) => acc.split(v).join("REDACTED"), s);
const say = (s: string) => console.log(scrub(s));

const stops = process.argv.slice(2).filter((a) => /^\d{1,6}$/.test(a));
if (stops.length === 0) stops.push("72");
const outDir = resolve(process.env.VIALO_PRIVATE_DIR ?? join("..", "vialo-madrid-private"), "emt");
mkdirSync(outDir, { recursive: true });
const base = feed.transport.baseUrl.replace(/\/+$/, "");
let failures = 0;
say(`EMT MobilityLabs verification — ${new Date().toISOString()} — stops: ${stops.join(", ")}`);

// 1. Login, raw (code and key names only).
say(`\n== login: GET ${base}/v3/mobilitylabs/user/login/`);
let token: string | null = null;
try {
  const res = await fetch(`${base}/v3/mobilitylabs/user/login/`, { headers: { ...auth.login, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15000) });
  const text = await readText(res);
  say(`HTTP     ${res.status} ${res.headers.get("content-type") ?? "?"} ${text.length} bytes`);
  const body = JSON.parse(text) as { code?: unknown; description?: unknown; data?: Array<Record<string, unknown>> };
  const d = Array.isArray(body.data) && body.data[0] && typeof body.data[0] === "object" ? body.data[0] : {};
  if (typeof d.accessToken === "string" && d.accessToken.length >= 4) {
    token = d.accessToken;
    secrets.add(token);
  }
  for (const v of [d.email, d.userName, d.idUser]) if (typeof v === "string" && v.length >= 4) secrets.add(v);
  say(`LOGIN    code=${String(body.code)} (documented OK: "00") description=${JSON.stringify(scrub(String(body.description ?? "")).slice(0, 120))}`);
  say(`KEYS     data[0]: ${Object.keys(d).sort().join(", ") || "(none)"}`);
  say(`EXPIRY   tokenSecExpiration=${String(d.tokenSecExpiration)}`);
  const c = d.apiCounter && typeof d.apiCounter === "object" ? (d.apiCounter as Record<string, unknown>) : null;
  say(`COUNTER  ${c ? Object.entries(c).filter(([, v]) => typeof v === "number").map(([k, v]) => `${k}=${String(v)}`).join(" ") + ` (keys: ${Object.keys(c).join(", ")})` : "no apiCounter"}`);
  if (!token) {
    say("FAIL     no accessToken in the login answer");
    process.exit(1);
  }
} catch (e) {
  say(`NETWORK  ${(e as Error).message}`);
  process.exit(3);
}

// 2. Arrivals, raw, then end to end through the adapter.
for (const code of stops) {
  const url = `${base}/v2/transport/busemtmad/stops/${code}/arrives/`;
  say(`\n== stop ${code}: POST ${url}`);
  let body: unknown;
  try {
    const res = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { accessToken: token, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        cultureInfo: "ES",
        Text_StopRequired_YN: "N",
        Text_EstimationsRequired_YN: "Y",
        Text_IncidencesRequired_YN: "N",
        DateTime_Referenced_Incidencies_YYYYMMDD: toLocal(Math.floor(Date.now() / 1000), "Europe/Madrid").date,
      }),
    });
    const text = await readText(res);
    say(`HTTP     ${res.status} ${res.headers.get("content-type") ?? "?"} ${text.length} bytes`);
    body = JSON.parse(text);
  } catch (e) {
    say(`FAIL     ${(e as Error).message}`);
    failures++;
    continue;
  }
  const file = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "")}-arrives-${code}.json`);
  writeFileSync(file, scrub(JSON.stringify(body, null, 2)));
  say(`SAVED    ${file} (scrubbed; outside the repository)`);
  const b = body as { code?: unknown; data?: Array<{ Arrive?: Array<Record<string, unknown>> }> };
  const arrive = (Array.isArray(b.data) ? b.data : []).flatMap((d) => (Array.isArray(d?.Arrive) ? d.Arrive : []));
  const keys = new Set(arrive.flatMap((a) => Object.keys(a)));
  say(`SHAPE    code=${String(b.code)} data=${Array.isArray(b.data) ? b.data.length : "missing"} Arrive=${arrive.length} keys=${[...keys].sort().join(",")}`);
  const unknown = [...keys].filter((k) => !SPEC_KEYS.includes(k));
  const missing = READ_KEYS.filter((k) => arrive.length > 0 && !keys.has(k));
  say(unknown.length || missing.length ? `DRIFT    unexpected: ${unknown.join(",") || "-"}; missing read keys: ${missing.join(",") || "-"}` : "DRIFT    none against the keys the adapter reads");
  for (const a of arrive.slice(0, 5)) say(`         line=${JSON.stringify(a.line)} destination=${JSON.stringify(a.destination)} estimateArrive=${JSON.stringify(a.estimateArrive)} stop=${JSON.stringify(a.stop)}`);
  const parsed = parseArrivals(body, code);
  say(parsed ? `PARSE    arrivals=${parsed.arrivals.length} noEstimate=${parsed.noEstimate} otherStop=${parsed.otherStop}` : "PARSE    not recognized by the adapter");
  const out = await emtArrivalsAdapter.fetch(feed, { fetch, env: process.env, now: () => Date.now(), timeoutMs: 15000, maxBytes: 1024 * 1024 }, { stopCode: code });
  if (!out.ok) {
    say(`FAIL     adapter: ${out.reason} — ${out.detail}`);
    failures++;
  } else if (out.kind === "stop-arrivals") {
    say(`ADAPTER  shape=${out.shape} arrivals=${out.arrivals.length}`);
    if (arrive.length === 0) say("WARN     no buses at this stop right now: run again in service hours or with another stop");
    else say("PASS     (the adapter stays unverified until a maintainer reviews these captures; see docs/emt-credentials.md)");
  }
}
process.exit(failures > 0 ? 1 : 0);
