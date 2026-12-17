/**
 * connection_blocks (schema.ts): a window read from the hourly blocks is exactly the connections a row-by-row filter
 * finds, at block edges, across midnight from the previous service day, and with a negative start.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addDays } from "../../src/core/time.js";
import type { SqliteStore } from "../../src/store/sqlite-store.js";
import { buildRenfeFixtureStore, SLICE_DATE } from "../helpers/store-fixture.js";

let store: SqliteStore;
let rows: number[][];
beforeAll(async () => {
  store = (await buildRenfeFixtureStore()).sqlite;
  rows = store.database.prepare("SELECT service_idx, dep_time, arr_time, dep_stop_idx, arr_stop_idx, trip_idx, dep_seq, pd FROM connections").raw(true).all() as number[][];
});

const key = (c: number[]) => c.join(",");

describe("connection blocks", () => {
  it("hold every connection once", () => {
    expect(rows.length).toBe(store.meta.totals.connections);
    expect(new Set(rows.map(key)).size).toBe(rows.length);
  });

  for (const [from, to] of [
    [8 * 3600, 9 * 3600 - 1],
    [8 * 3600 + 1234, 10 * 3600 + 17],
    [-1800, 6 * 3600 + 600],
    [23 * 3600 + 30 * 60, 25 * 3600],
  ] as const) {
    it(`window ${from}..${to} s equals a row filter`, () => {
      const b = store.connectionsInWindow(SLICE_DATE, from, to);
      const got = Array.from({ length: b.length }, (_, i) => key([b.depTime[i]!, b.arrTime[i]!, b.depStop[i]!, b.arrStop[i]!, b.trip[i]!, b.depSeq[i]!, b.pd![i]!]));
      const want: string[] = [];
      for (const [date, shift] of [[SLICE_DATE, 0], [addDays(SLICE_DATE, -1), 86_400]] as const) {
        const active = store.activeServices(date);
        for (const [svc, dep, arr, ...rest] of rows) {
          if (active.has(svc!) && dep! - shift >= from && dep! - shift <= to) want.push(key([dep! - shift, arr! - shift, ...rest]));
        }
      }
      expect(want.length).toBeGreaterThan(0);
      expect(got.sort()).toEqual(want.sort());
      // Sorted by departure.
      for (let i = 1; i < b.length; i++) expect(b.depTime[i]!).toBeGreaterThanOrEqual(b.depTime[i - 1]!);
    });
  }
});
