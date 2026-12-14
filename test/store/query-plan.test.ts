/**
 * Regression guard: every hot query must be index-backed. A plan step that SCANs one of the large
 * tables (instead of SEARCHing it via an index / the R*Tree / FTS) fails this test.
 * The same check runs against the real store in test/perf/store.perf.test.ts.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { HOT_QUERIES, type SqliteStore } from "../../src/store/sqlite-store.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { largeTableScans, PLAN_PARAMS } from "../store/plan-guard.js";

let sqlite: SqliteStore;
beforeAll(async () => {
  ({ sqlite } = await buildRenfeFixtureStore());
});

describe("query plans", () => {
  for (const name of Object.keys(HOT_QUERIES) as Array<keyof typeof HOT_QUERIES>) {
    it(`${name} does not scan a large table`, () => {
      const { scans, plan } = largeTableScans(sqlite.database, name);
      expect(scans, plan.join("\n")).toEqual([]);
    });
  }

  it("covers every hot query", () => {
    expect(Object.keys(PLAN_PARAMS).sort()).toEqual(Object.keys(HOT_QUERIES).sort());
  });
});
