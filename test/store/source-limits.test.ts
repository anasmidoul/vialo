// Size and time limits on untrusted feed input (security review, M2).
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MAX_CSV_RECORD_CHARS, readCsv } from "../../src/store/csv.js";
import { MAX_ENTRY_BYTES, openFeedSource, resolveFeedSource, thinTimetable } from "../../src/store/source.js";
import type { StaticFeedConfig } from "../../src/config/types.js";

/** A deflated zip; each entry's headers declare `declared` uncompressed bytes. */
function zipOf(entries: Array<{ name: string; raw: Buffer; declared?: number }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, raw, declared = raw.length } of entries) {
    const n = Buffer.from(name);
    const crc = crc32(raw);
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(declared, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const storedZip = (name: string, raw: Buffer, declared = raw.length): Buffer => zipOf([{ name, raw, declared }]);

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

const URL_ = "https://example.invalid/feed.zip";
/** A fetch that serves `chunks`, then ends the body or, with `stall`, keeps it open until aborted. */
function fakeFetch(chunks: Uint8Array[], stall = false, headers: Record<string, string> = {}): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(ch);
        if (!stall) c.close();
        init?.signal?.addEventListener("abort", () => c.error(init.signal!.reason));
      },
    });
    return new Response(body, { status: 200, headers });
  }) as typeof fetch;
}

const feed = (url: string): StaticFeedConfig => ({ id: "t", sources: [{ kind: "url", url, auth: { kind: "none" } }] }) as unknown as StaticFeedConfig;

describe("feed input limits (security review, M2)", () => {
  it("rejects a CSV record longer than the cap instead of buffering it", async () => {
    const csv = `stop_id,stop_name\n1,"${"x".repeat(MAX_CSV_RECORD_CHARS + 10)}"\n`;
    const rows = async () => {
      for await (const r of readCsv(Readable.from([csv]), { trimFields: true })) void r;
    };
    await expect(rows()).rejects.toThrow(/max_record_size|record/i);
  });

  it("refuses to open a zip entry that declares more than the cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    const p = join(dir, "feed.zip");
    writeFileSync(p, storedZip("stops.txt", Buffer.from("stop_id\n1\n"), MAX_ENTRY_BYTES + 1));
    const src = await openFeedSource(p);
    await expect(src.open("stops.txt")).rejects.toThrow(/stops\.txt.*larger than/);
    src.close();
  });

  it("still opens a normal zip entry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    const p = join(dir, "feed.zip");
    writeFileSync(p, storedZip("stops.txt", Buffer.from("stop_id\n1\n")));
    const src = await openFeedSource(p);
    const chunks: Buffer[] = [];
    for await (const c of await src.open("stops.txt")) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("stop_id\n1\n");
    src.close();
  });

  it("aborts a download larger than the byte cap", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "dl-"));
    const fetchImpl = fakeFetch([new Uint8Array(600), new Uint8Array(600)]);
    await expect(resolveFeedSource(feed(URL_), { dataDir, offline: false, fetchImpl, maxDownloadBytes: 1000 })).rejects.toThrow(/larger than 1000 bytes/);
  });

  it("aborts a download that takes longer than the timeout", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "dl-"));
    const fetchImpl = fakeFetch([new Uint8Array(2)], true);
    await expect(resolveFeedSource(feed(URL_), { dataDir, offline: false, fetchImpl, downloadTimeoutMs: 200 })).rejects.toThrow(/timed out|abort/i);
  });

  it("an unparseable Last-Modified header does not discard a completed download (security review, L3)", async () => {
    const zip = storedZip("stops.txt", Buffer.from("stop_id\n1\n"));
    for (const [lm, want] of [
      ["not-a-date", null],
      ["Tue, 01 Dec 2026 10:00:00 GMT", "2026-12-01T10:00:00.000Z"],
    ] as const) {
      const src = await resolveFeedSource(feed(URL_), { dataDir: mkdtempSync(join(tmpdir(), "dl-")), offline: false, fetchImpl: fakeFetch([zip], false, { "last-modified": lm }) });
      expect(src.lastModified).toBe(want);
      src.close();
    }
  });

  it("downloads a feed within the limits", async () => {
    const zip = storedZip("stops.txt", Buffer.from("stop_id\n1\n"));
    const dataDir = mkdtempSync(join(tmpdir(), "dl-"));
    const src = await resolveFeedSource(feed(URL_), { dataDir, offline: false, fetchImpl: fakeFetch([zip]) });
    expect(readFileSync(src.path)).toEqual(zip);
    src.close();
  });
});

// EMT Madrid's file of 2026-12-30 had Sunday service only: Production would have said "no departures" all week.
describe("a download with an incomplete timetable (minDayShare)", () => {
  const ymd = (d: Date): string => d.toISOString().slice(0, 10).replace(/-/g, "");
  const inDays = (n: number): string => ymd(new Date(Date.now() + n * 86_400_000));
  /** `weekday` trips from Monday to Saturday and 10 on Sundays; `dates` adds calendar_dates rows. */
  const timetable = (weekday: number, dates = ""): Buffer =>
    zipOf(
      Object.entries({
        "trips.txt": `route_id,service_id,trip_id\n${[...Array(weekday).keys()].map((i) => `r,wk,w${i}\n`).join("")}${[...Array(10).keys()].map((i) => `r,su,s${i}\n`).join("")}`,
        "calendar.txt": `service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nwk,1,1,1,1,1,1,0,${inDays(-5)},${inDays(300)}\nsu,0,0,0,0,0,0,1,${inDays(-5)},${inDays(300)}\n`,
        "calendar_dates.txt": `service_id,date,exception_type\n${dates}`,
      }).map(([name, text]) => ({ name, raw: Buffer.from(text) })),
    );
  const two: StaticFeedConfig = { ...feed("https://example.invalid/a.zip"), minDayShare: 0.25 };
  two.sources = [...two.sources, { kind: "url", url: "https://example.invalid/b.zip", auth: { kind: "none" } }];
  const serve = (a: Buffer, b: Buffer): typeof fetch => ((url: string) => fakeFetch([String(url).includes("/a.zip") ? a : b])(url)) as typeof fetch;
  const resolve = (a: Buffer, b: Buffer, f = two) => resolveFeedSource(f, { dataDir: mkdtempSync(join(tmpdir(), "dl-")), offline: false, fetchImpl: serve(a, b) });

  it("is skipped for the next source; a normal one is used", async () => {
    const other = await resolve(timetable(1), timetable(20));
    expect(other.description).toContain("/b.zip");
    other.close();
    const first = await resolve(timetable(20), timetable(20));
    expect(first.description).toContain("/a.zip");
    first.close();
  });

  it("fails the ingest when no source is complete, so the last good data stays", async () => {
    await expect(resolve(timetable(1), timetable(0))).rejects.toThrow(/a\.zip failed: incomplete timetable: 1 trips on .*b\.zip failed: incomplete/s);
  });

  it("is not checked for feeds that do not ask for it", async () => {
    const src = await resolve(timetable(1), timetable(20), feed("https://example.invalid/a.zip"));
    expect(src.description).toContain("/a.zip");
    src.close();
  });

  it("counts calendar_dates: a day whose service is removed is an incomplete one", async () => {
    const p = join(mkdtempSync(join(tmpdir(), "zip-")), "feed.zip");
    writeFileSync(p, timetable(20, `wk,${inDays(3)},2\nsu,${inDays(3)},2\n`));
    const src = await openFeedSource(p);
    expect(await thinTimetable(src, 0.25)).toMatch(new RegExp(`0 trips on ${inDays(3)}`));
    src.close();
  });
});
