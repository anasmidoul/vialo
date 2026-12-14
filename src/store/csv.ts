/**
 * Streaming CSV reader for GTFS files. Rows are yielded one at a time; a file is never held in
 * memory. Feed data is untrusted: headers are always trimmed (e.g. ATM's
 * "nonconsecutive_transfers_allowed "), a BOM is stripped, ragged rows are tolerated, and values
 * are optionally trimmed (Renfe pads every field with spaces).
 */
import type { Readable } from "node:stream";
import { parse } from "csv-parse";

export interface CsvRow {
  /** Value of a column, or "" when the column is absent or empty. */
  get(column: string): string;
  /** Value of a column, or null when absent or empty. */
  opt(column: string): string | null;
}

export interface CsvOptions {
  trimFields: boolean;
}

class Row implements CsvRow {
  constructor(
    private readonly index: Map<string, number>,
    public values: string[],
  ) {}
  get(column: string): string {
    const i = this.index.get(column);
    if (i === undefined) return "";
    return this.values[i] ?? "";
  }
  opt(column: string): string | null {
    const v = this.get(column);
    return v === "" ? null : v;
  }
}

/** Longest CSV record accepted, in characters: far above any real GTFS row, low enough that a runaway quoted field cannot exhaust memory. */
export const MAX_CSV_RECORD_CHARS = 1 << 20;

/** Yield rows of a GTFS CSV stream. The same Row object is reused between iterations. */
export async function* readCsv(stream: Readable, opts: CsvOptions): AsyncGenerator<CsvRow> {
  const parser = stream.pipe(
    parse({
      bom: true,
      trim: opts.trimFields,
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
      max_record_size: MAX_CSV_RECORD_CHARS,
    }),
  );
  stream.on("error", (err) => parser.destroy(err));
  let row: Row | null = null;
  for await (const rec of parser as AsyncIterable<string[]>) {
    if (row === null) {
      const index = new Map<string, number>();
      rec.forEach((h, i) => index.set(h.replace(/^\uFEFF/, "").trim(), i));
      row = new Row(index, []);
      continue;
    }
    // A fully blank line padded with spaces parses as [""] — skip it.
    if (rec.length === 1 && (rec[0] ?? "").trim() === "") continue;
    row.values = rec;
    yield row;
  }
}
