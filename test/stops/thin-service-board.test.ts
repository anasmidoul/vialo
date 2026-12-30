// The nearly-empty-day note reaches the board's text in the rider's language, nearby and the journey (store/gaps.ts).
import { beforeAll, expect, it } from "vitest";
import { nearby, stopBoard, type NearbyResult } from "../../src/stops/index.js";
import type { StaticStore } from "../../src/store/types.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { makeDeps, NOW } from "./helpers.js";

let store: StaticStore;
beforeAll(async () => {
  const base = (await buildRenfeFixtureStore()).store;
  // Every operator at the stop as if its timetable had ended yesterday.
  const keys = base.routesServingStops(["ROD_71802"]).map((r) => JSON.stringify([r.agencyId, r.routeType]));
  store = new Proxy(base, {
    get: (t, k) => {
      if (k === "thinService") return () => new Map(keys.map((key) => [key, { lastDate: 20200101, dates: new Set<number>() }]));
      const v = Reflect.get(t, k) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}, 120_000);

it("board (es, ca, en) and nearby say the published timetable is nearly empty today", async () => {
  const text = async (language: string) => (await stopBoard(makeDeps(store), { stopId: "ROD_71802", now: NOW, language })).summary;
  expect(await text("es")).toMatch(/Línea R2: el horario publicado tiene hoy poco o ningún servicio/);
  expect(await text("ca")).toMatch(/Línia R2: l'horari publicat té avui poc servei o cap/);
  const en = await stopBoard(makeDeps(store), { stopId: "ROD_71802", now: NOW, language: "en" });
  expect(en.summary).toMatch(/the published timetable has little or no service today/);
  expect(en.notes.join(" ")).toMatch(/little or no service today/);
  const n = (await nearby(makeDeps(store), { lat: 41.3917, lon: 2.1649, consent: true, now: NOW })) as NearbyResult;
  expect(n.summary).toMatch(/little or no service today/);
  // A board asked for one line says nothing of the others.
  expect((await stopBoard(makeDeps(store), { stopId: "ROD_71802", now: NOW, line: "R11" })).summary).not.toMatch(/Lines? [^:]*R2/);
});
