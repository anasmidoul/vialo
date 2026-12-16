import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compare } from "../../scripts/golden-answers.js";

const dir = mkdtempSync(join(tmpdir(), "golden-"));
const file = (name: string, data: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(data));
  return p;
};
const answer = (id: string, text: string, structured: unknown) => ({ id, tool: "t", args: {}, isError: false, text, structured });
const base = file("base.json", [
  answer("a", "at REN_1", { regionId: "madrid", attribution: [{ id: "x" }] }),
  answer("b", "same", { n: 1 }),
]);

describe("golden-answers --compare expectations", () => {
  afterEach(() => vi.restoreAllMocks());
  const run = (branch: unknown[], exp: unknown) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    return compare(base, file("branch.json", branch), file("exp.json", exp));
  };

  it("renames and region-wide keys that only add entries are not differences", () => {
    const branch = [answer("a", "at ROD_1", { regionId: "spain", attribution: [{ id: "w" }, { id: "x" }] }), answer("b", "same", { n: 1 })];
    const renames = [{ from: "\\bREN_", to: "ROD_", reason: "r" }, { from: "madrid", to: "spain", reason: "r" }];
    expect(run(branch, { renames, regionWide: { attribution: "r" } })).toBe(0);
    // A region-wide list that loses a base entry still differs.
    expect(run([answer("a", "at ROD_1", { regionId: "spain", attribution: [{ id: "w" }] }), branch[1]], { renames, regionWide: { attribution: "r" } })).toBe(1);
  });

  it("an unlisted difference fails; a listed one passes; a listed but identical answer is stale unless ifChanged", () => {
    const branch = [answer("a", "at REN_1", { regionId: "madrid", attribution: [{ id: "x" }] }), answer("b", "other", { n: 2 })];
    expect(run(branch, {})).toBe(1);
    expect(run(branch, { answers: { b: "intended" } })).toBe(0);
    expect(run(branch, { answers: { a: "stale", b: "intended" } })).toBe(1);
    expect(run(branch, { answers: { a: { reason: "lands with another PR", ifChanged: true }, b: "intended" } })).toBe(0);
  });
});
