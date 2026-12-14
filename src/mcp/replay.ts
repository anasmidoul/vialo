/**
 * Real-time REPLAY mode — for verification transcripts only.
 *
 * When TRANSIT_MCP_RT_REPLAY_DIR is set, real-time fetches are served from recorded GTFS-RT
 * snapshots in that directory instead of the network. Every feed's source label is suffixed with
 * "[REPLAY of recorded snapshot]" and marked `replayActive`, so replayed data can never be mistaken
 * for current data (coverage notes and coverage_report say REPLAY). Use together with
 * TRANSIT_MCP_NOW_EPOCH_MS set near the recording time (otherwise the feed is correctly stale).
 *
 * Config-driven: a feed is replayable when its RealtimeFeedConfig has `replayFilePrefix`; the
 * lexicographically last `<prefix>*.pb` file in the directory is served for it. No operator or URL
 * is hard-coded here.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RealtimeFeedConfig, RegionConfig } from "../config/types.js";
import { opendatasoftRecordsUrl } from "../realtime/adapters/gtfs-rt.js";
import { listRegions } from "../regions/index.js";

export const REPLAY_LABEL = " [REPLAY of recorded snapshot]";

export function replayRegion(region: RegionConfig): RegionConfig {
  return {
    ...region,
    realtimeFeeds: region.realtimeFeeds.map((f) => ({ ...f, sourceLabel: f.sourceLabel + REPLAY_LABEL, replayActive: true })),
  };
}

/** URL a replayed Opendatasoft dataset's records API points its file at. */
function replayFileUrl(portal: string, dataset: string): string {
  return `${new URL(portal).origin}/api/explore/v2.1/catalog/datasets/${dataset}/files/replay`;
}

/** URL → file prefix, plus records-API URL → JSON body, for every replayable feed of `regions`. */
function routes(regions: RegionConfig[]): { files: Map<string, string>; records: Map<string, string> } {
  const files = new Map<string, string>();
  const records = new Map<string, string>();
  const feeds: RealtimeFeedConfig[] = regions.flatMap((r) => r.realtimeFeeds);
  for (const f of feeds) {
    if (!f.replayFilePrefix) continue;
    if (f.transport.kind === "gtfs-rt-url") files.set(f.transport.url, f.replayFilePrefix);
    else if (f.transport.kind === "opendatasoft-file") {
      const fileUrl = replayFileUrl(f.transport.portal, f.transport.dataset);
      files.set(fileUrl, f.replayFilePrefix);
      records.set(
        opendatasoftRecordsUrl(f.transport.portal, f.transport.dataset),
        JSON.stringify({ total_count: 1, results: [{ file: { url: fileUrl } }] }),
      );
    }
  }
  return { files, records };
}

export function replayFetch(dir: string, regions: RegionConfig[] = listRegions()): typeof fetch {
  const pb = readdirSync(dir).filter((f) => f.endsWith(".pb")).sort();
  const latest = (prefix: string) => [...pb].reverse().find((f) => f.startsWith(prefix));
  const { files, records } = routes(regions);
  const impl = (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = records.get(url);
    if (body) return Promise.resolve(new Response(body, { status: 200, headers: { "content-type": "application/json" } }));
    const prefix = files.get(url);
    const f = prefix ? latest(prefix) : undefined;
    if (!f) return Promise.resolve(new Response("not recorded", { status: 404 }));
    return Promise.resolve(
      new Response(readFileSync(join(dir, f)), { status: 200, headers: { "content-type": "application/octet-stream" } }),
    );
  };
  return impl as typeof fetch;
}
