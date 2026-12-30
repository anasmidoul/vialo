/**
 * Static feed sources: a GTFS bundle as a zip (entries streamed with yauzl, never fully extracted)
 * or an extracted directory. Also resolves a feed's configured sources (local env var → URL
 * download) and computes content hashes used as feed versions.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import type { AuthConfig, StaticFeedConfig } from "../config/types.js";
import { readCsv } from "./csv.js";

/** Largest download accepted. The largest real feed (ATM, 2026-12) is 95 MB. */
export const MAX_DOWNLOAD_BYTES = 1024 ** 3;
/** Largest declared uncompressed size of one zip entry. The largest real one (Renfe stop_times) is 276 MB. yauzl checks the bytes read against it. */
export const MAX_ENTRY_BYTES = 2 * 1024 ** 3;
export const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

export interface FeedSource {
  /** Human-readable description of where the bundle came from. */
  readonly description: string;
  /** Path of the zip or directory. */
  readonly path: string;
  /** Last-Modified of the source (HTTP header for downloads, file mtime otherwise), ISO-8601. */
  readonly lastModified: string | null;
  has(fileName: string): boolean;
  open(fileName: string): Promise<Readable>;
  /** sha256 hex of the zip, or of the concatenated per-file hashes of a directory. */
  contentHash(): Promise<string>;
  close(): void;
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(path)
      .on("data", (c) => h.update(c))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

class DirSource implements FeedSource {
  readonly description: string;
  readonly lastModified: string | null;
  private readonly files: Map<string, string>;
  constructor(readonly path: string, description?: string, lastModified?: string | null) {
    this.files = new Map();
    for (const name of readdirSync(path)) {
      if (name.toLowerCase().endsWith(".txt")) this.files.set(name.toLowerCase(), join(path, name));
    }
    this.description = description ?? `directory ${path}`;
    let latest = 0;
    for (const p of this.files.values()) latest = Math.max(latest, statSync(p).mtimeMs);
    this.lastModified = lastModified !== undefined ? lastModified : latest ? new Date(latest).toISOString() : null;
  }
  has(fileName: string): boolean {
    return this.files.has(fileName);
  }
  async open(fileName: string): Promise<Readable> {
    const p = this.files.get(fileName);
    if (!p) throw new Error(`${fileName} not found in ${this.path}`);
    return createReadStream(p, { highWaterMark: 1 << 20 });
  }
  async contentHash(): Promise<string> {
    const h = createHash("sha256");
    for (const name of [...this.files.keys()].sort()) {
      h.update(`${name}\0${await sha256File(this.files.get(name)!)}\n`);
    }
    return h.digest("hex");
  }
  close(): void {}
}

class ZipSource implements FeedSource {
  readonly description: string;
  readonly lastModified: string | null;
  private constructor(
    readonly path: string,
    private readonly zip: yauzl.ZipFile,
    private readonly entries: Map<string, yauzl.Entry>,
    description: string | undefined,
    lastModified: string | null | undefined,
  ) {
    this.description = description ?? `zip ${path}`;
    this.lastModified = lastModified !== undefined ? lastModified : statSync(path).mtime.toISOString();
  }
  static async open(path: string, description?: string, lastModified?: string | null): Promise<ZipSource> {
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
      yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, z) => (err ? reject(err) : resolve(z))),
    );
    const entries = new Map<string, yauzl.Entry>();
    await new Promise<void>((resolve, reject) => {
      zip.on("entry", (e: yauzl.Entry) => {
        // Entries may sit in a sub-folder; key by lower-cased basename. Never trust entry paths.
        if (!e.fileName.endsWith("/")) {
          const name = basename(e.fileName).toLowerCase();
          if (name.endsWith(".txt") && !entries.has(name)) entries.set(name, e);
        }
        zip.readEntry();
      });
      zip.on("end", () => resolve());
      zip.on("error", reject);
      zip.readEntry();
    });
    return new ZipSource(path, zip, entries, description, lastModified);
  }
  has(fileName: string): boolean {
    return this.entries.has(fileName);
  }
  open(fileName: string): Promise<Readable> {
    const e = this.entries.get(fileName);
    if (!e) return Promise.reject(new Error(`${fileName} not found in ${this.path}`));
    if (e.uncompressedSize > MAX_ENTRY_BYTES)
      return Promise.reject(new Error(`${fileName} in ${this.path} is larger than ${MAX_ENTRY_BYTES} bytes uncompressed`));
    return new Promise((resolve, reject) =>
      this.zip.openReadStream(e, (err, s) => (err ? reject(err) : resolve(s))),
    );
  }
  contentHash(): Promise<string> {
    return sha256File(this.path);
  }
  close(): void {
    this.zip.close();
  }
}

/** Open a zip file or an extracted directory as a FeedSource. */
export async function openFeedSource(path: string, description?: string, lastModified?: string | null): Promise<FeedSource> {
  if (!existsSync(path)) throw new Error(`Feed path does not exist: ${path}`);
  if (statSync(path).isDirectory()) return new DirSource(path, description, lastModified);
  return ZipSource.open(path, description, lastModified);
}

function utcStamp(d = new Date()): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function applyAuth(url: string, auth: AuthConfig): { url: string; headers: Record<string, string> } | null {
  const headers: Record<string, string> = {};
  if (auth.kind === "none") return { url, headers };
  if (auth.kind === "query") {
    const u = new URL(url);
    for (const p of auth.params) {
      const v = process.env[p.envVar];
      if (!v) return null;
      u.searchParams.set(p.name, v);
    }
    return { url: u.toString(), headers };
  }
  // A session-token login is an adapter's job (real-time); no static source uses one.
  if (auth.kind === "login") return null;
  const v = process.env[auth.envVar];
  if (!v) return null;
  headers[auth.header] = `${auth.prefix ?? ""}${v}`;
  return { url, headers };
}

export interface ResolveOptions {
  dataDir: string;
  offline: boolean;
  /** Explicit path override (CLI --feed id=path); takes precedence over configured sources. */
  overridePath?: string;
  log?: (msg: string) => void;
  fetchImpl?: typeof fetch;
  maxDownloadBytes?: number;
  downloadTimeoutMs?: number;
}

/** Pass bytes through, failing once more than `max` have gone by. */
function capBytes(max: number): Transform {
  let n = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      n += chunk.length;
      cb(n > max ? new Error(`download larger than ${max} bytes`) : null, chunk);
    },
  });
}

const THIN_CHECK_DAYS = 14;
const WEEKDAY_COLUMNS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * Why a bundle's timetable is not credible for the coming days, or null: one of the next 14 days (from `today`) has
 * fewer than `minShare` of the trips of the busiest of them. Trips are counted as published, before any route filter.
 */
export async function thinTimetable(src: FeedSource, minShare: number, today = new Date()): Promise<string | null> {
  const rows = async function* (name: string) {
    if (src.has(name)) yield* readCsv(await src.open(name), { trimFields: true });
  };
  const trips = new Map<string, number>();
  for await (const r of rows("trips.txt")) trips.set(r.get("service_id"), (trips.get(r.get("service_id")) ?? 0) + 1);
  const days = Array.from({ length: THIN_CHECK_DAYS }, (_, i) => {
    const d = new Date(today.getTime() + i * 86_400_000);
    return { date: d.toISOString().slice(0, 10).replace(/-/g, ""), weekday: WEEKDAY_COLUMNS[d.getUTCDay()]!, services: new Set<string>() };
  });
  for await (const r of rows("calendar.txt")) {
    for (const d of days) if (r.get(d.weekday) === "1" && r.get("start_date") <= d.date && d.date <= r.get("end_date")) d.services.add(r.get("service_id"));
  }
  for await (const r of rows("calendar_dates.txt")) {
    const d = days.find((x) => x.date === r.get("date"));
    if (r.get("exception_type") === "1") d?.services.add(r.get("service_id"));
    else d?.services.delete(r.get("service_id"));
  }
  const counts = days.map((d) => ({ date: d.date, n: [...d.services].reduce((a, s) => a + (trips.get(s) ?? 0), 0) }));
  const most = counts.reduce((a, b) => (b.n > a.n ? b : a));
  const least = counts.reduce((a, b) => (b.n < a.n ? b : a));
  if (most.n > 0 && least.n >= most.n * minShare) return null;
  return `incomplete timetable: ${least.n} trips on ${least.date}, ${most.n} on ${most.date}`;
}

/**
 * Resolve a feed's bundle: explicit override, then each configured source in order
 * (local-env first, then url; a download with an incomplete timetable is skipped, see minDayShare). Downloads go to <dataDir>/downloads/<feedId>/<UTC-stamp>/.
 */
export async function resolveFeedSource(feed: StaticFeedConfig, opts: ResolveOptions): Promise<FeedSource> {
  const log = opts.log ?? (() => {});
  if (opts.overridePath) return openFeedSource(opts.overridePath, `override ${opts.overridePath}`);
  const tried: string[] = [];
  for (const src of feed.sources) {
    if (src.kind === "local-env") {
      const p = process.env[src.envVar];
      if (p && existsSync(p)) return openFeedSource(p, `local ${src.envVar}=${p}`);
      tried.push(`${src.envVar} ${p ? "points to a missing path" : "unset"}`);
      continue;
    }
    if (opts.offline) {
      tried.push(`${src.url} skipped (offline)`);
      continue;
    }
    const authed = applyAuth(src.url, src.auth);
    if (!authed) {
      tried.push(`${src.url} skipped (missing credentials)`);
      continue;
    }
    try {
      const dir = join(opts.dataDir, "downloads", feed.id, utcStamp());
      mkdirSync(dir, { recursive: true });
      const dest = join(dir, "feed.zip");
      log(`[${feed.id}] downloading ${src.url} → ${dest}`);
      const timeoutMs = opts.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS;
      const signal = AbortSignal.timeout(timeoutMs);
      // A keyed request never follows a redirect: the key would go to wherever it points.
      const keyed = src.auth.kind !== "none";
      const res = await (opts.fetchImpl ?? fetch)(authed.url, { headers: authed.headers, redirect: keyed ? "error" : "follow", signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const lm = res.headers.get("last-modified");
      await pipeline(
        Readable.fromWeb(res.body as import("node:stream/web").ReadableStream),
        capBytes(opts.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES),
        createWriteStream(dest),
      ).catch((err: Error) => {
        throw signal.aborted ? new Error(`download timed out after ${timeoutMs} ms`) : err;
      });
      // An unparseable Last-Modified header is no reason to discard a completed download.
      const lmDate = lm ? new Date(lm) : null;
      const opened = await openFeedSource(dest, `url ${src.url}`, lmDate && !Number.isNaN(lmDate.getTime()) ? lmDate.toISOString() : null);
      const thin = feed.minDayShare === undefined ? null : await thinTimetable(opened, feed.minDayShare);
      if (thin === null) return opened;
      opened.close();
      throw new Error(thin);
    } catch (err) {
      const why = `${src.url} failed: ${(err as Error).message}`;
      log(`[${feed.id}] ${why}`);
      tried.push(why);
    }
  }
  throw new Error(`No usable source for feed '${feed.id}': ${tried.join("; ")}`);
}
