/**
 * Watch Madrid's CRTM sources for the change Vialo waits on: a valid Metro de Madrid GTFS (coverage audit B1, F2, U3).
 * Reads public ArcGIS metadata only (item search and item descriptions): it never downloads a feed and needs no login.
 *
 *   npm run check:madrid-sources            # human-readable report
 *   npm run check:madrid-sources -- --json  # the same as JSON
 *
 * It reports:
 * - whether CRTM's expired Metro GTFS item is public again, or a new GTFS item names Metro (not Metro Ligero);
 * - for each CRTM GTFS item the Madrid region downloads, when CRTM last modified it.
 * NAP dataset 933 is not checked: its API needs an account, and none is created for this.
 *
 * Exit codes: 0 = checked, no Metro timetable yet; 2 = a Metro GTFS candidate appeared (follow docs/madrid.md,
 * "When CRTM republishes a valid Metro GTFS"); 3 = network or API error.
 */
import { pathToFileURL } from "node:url";
import { getRegion } from "../src/regions/index.js";

export const OWNER = "ConsorcioRegional";
/** The Metro GTFS item that expired on 2026-05-27 and has answered 403 since 2026-12-17. */
export const EXPIRED_METRO_ITEM = "5c7f2951962540d69ffe8f640d94c246";
const SEARCH = "https://www.arcgis.com/sharing/rest/search";
const ITEM = (id: string) => `https://www.arcgis.com/sharing/rest/content/items/${id}?f=json`;

export interface ArcgisItem {
  id: string;
  title: string;
  type: string;
  modified: number;
}

export interface SourceReport {
  checkedAt: string;
  expiredMetroItem: "private" | "public" | "missing";
  /** GTFS items whose title names Metro but not Metro Ligero (a republished Metro timetable). */
  metroCandidates: ArcgisItem[];
  /** The CRTM GTFS items the region downloads: id, title and last modification (ISO), or missing from the owner's items. */
  configured: Array<{ feedId: string; itemId: string; title: string | null; modified: string | null }>;
  /** Every GTFS item of the owner, for the record. */
  gtfsItems: ArcgisItem[];
}

const isGtfs = (i: ArcgisItem) => /\bgtfs\b/i.test(i.title);
/** "GTFS Red de Metro", "Metro de Madrid GTFS"…: Metro, but not Metro Ligero. */
export const namesMetro = (title: string) => /\bmetro\b/i.test(title) && !/\bmetro\s+ligero\b/i.test(title);

/** The item ids of the region's feeds downloaded from ArcGIS items (…/items/<id>/data). */
export function configuredItems(feeds: Array<{ id: string; sources: Array<{ kind: string; url?: string }> }>): Array<{ feedId: string; itemId: string }> {
  return feeds.flatMap((f) =>
    f.sources.flatMap((s) => {
      const m = s.kind === "url" && s.url ? /arcgis\.com\/sharing\/rest\/content\/items\/([0-9a-f]{32})\/data/.exec(s.url) : null;
      return m ? [{ feedId: f.id, itemId: m[1]! }] : [];
    }),
  );
}

export function assess(
  items: ArcgisItem[],
  expired: SourceReport["expiredMetroItem"],
  configured: Array<{ feedId: string; itemId: string }>,
  now: Date,
): SourceReport {
  const gtfsItems = items.filter(isGtfs);
  const byId = new Map(items.map((i) => [i.id, i]));
  return {
    checkedAt: now.toISOString(),
    expiredMetroItem: expired,
    metroCandidates: gtfsItems.filter((i) => namesMetro(i.title)),
    configured: configured.map((c) => {
      const i = byId.get(c.itemId);
      return { ...c, title: i?.title ?? null, modified: i ? new Date(i.modified).toISOString() : null };
    }),
    gtfsItems,
  };
}

/** 2 when Metro may be back (a candidate item, or the expired item public again), else 0. */
export const exitCodeOf = (r: SourceReport) => (r.metroCandidates.length > 0 || r.expiredMetroItem === "public" ? 2 : 0);

export function describe(r: SourceReport): string[] {
  const lines = [`CRTM sources checked ${r.checkedAt} (public ArcGIS metadata of owner ${OWNER}).`];
  lines.push(
    r.expiredMetroItem === "private"
      ? `- Expired Metro GTFS item ${EXPIRED_METRO_ITEM}: still private (403).`
      : r.expiredMetroItem === "public"
        ? `- ACTION: the expired Metro GTFS item ${EXPIRED_METRO_ITEM} is public again: check its validity dates.`
        : `- Expired Metro GTFS item ${EXPIRED_METRO_ITEM}: no longer exists.`,
  );
  lines.push(
    r.metroCandidates.length
      ? `- ACTION: GTFS item(s) naming Metro: ${r.metroCandidates.map((i) => `"${i.title}" (${i.id}, modified ${new Date(i.modified).toISOString().slice(0, 10)})`).join(", ")}. Follow docs/madrid.md, "When CRTM republishes a valid Metro GTFS".`
      : `- No GTFS item names Metro de Madrid (${r.gtfsItems.length} GTFS item(s): ${r.gtfsItems.map((i) => i.title).join(", ")}).`,
  );
  for (const c of r.configured) {
    lines.push(c.title ? `- ${c.feedId}: "${c.title}" last modified ${c.modified}.` : `- ACTION: ${c.feedId}: item ${c.itemId} is no longer among the owner's public items.`);
  }
  return lines;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split("?")[0]}`);
  return res.json();
}

async function ownerItems(): Promise<ArcgisItem[]> {
  const out: ArcgisItem[] = [];
  for (let start = 1; start > 0 && out.length < 1000; ) {
    const d = (await getJson(`${SEARCH}?q=${encodeURIComponent(`owner:${OWNER}`)}&num=100&start=${start}&f=json`)) as { results?: ArcgisItem[]; nextStart?: number };
    if (!Array.isArray(d.results)) throw new Error("unexpected search answer (no results array)");
    out.push(...d.results.map(({ id, title, type, modified }) => ({ id, title, type, modified })));
    start = d.nextStart ?? -1;
  }
  return out;
}

async function expiredItemStatus(): Promise<SourceReport["expiredMetroItem"]> {
  const d = (await getJson(ITEM(EXPIRED_METRO_ITEM))) as { error?: { code?: number }; id?: string };
  if (d.error?.code === 403) return "private";
  if (d.error) return "missing";
  return d.id === EXPIRED_METRO_ITEM ? "public" : "missing";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const region = getRegion("madrid");
    const report = assess(await ownerItems(), await expiredItemStatus(), configuredItems(region.staticFeeds), new Date());
    console.log(process.argv.includes("--json") ? JSON.stringify(report, null, 2) : describe(report).join("\n"));
    process.exitCode = exitCodeOf(report);
  } catch (e) {
    console.error(`check:madrid-sources: ${(e as Error).message}`);
    process.exitCode = 3;
  }
}
