// Size and time limits on untrusted feed input (security review, M2).
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MAX_CSV_RECORD_CHARS, readCsv } from "../../src/store/csv.js";
import { MAX_ENTRY_BYTES, openFeedSource, resolveFeedSource } from "../../src/store/source.js";
import type { StaticFeedConfig } from "../../src/config/types.js";

/** A one-entry deflated zip whose headers declare `declared` uncompressed bytes. */
function storedZip(name: string, raw: Buffer, declared = raw.length): Buffer {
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
  const cdOffset = 30 + n.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12);
  end.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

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
