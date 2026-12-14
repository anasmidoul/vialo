/**
 * Release gate. Fails (exit 1) if any required regression evidence is missing, altered, skipped or failing.
 *
 *   npm run release:check     # full: evidence manifest, typecheck, lint, tests, build, and the perf suite
 *                             # with TRANSIT_MCP_REQUIRE_STORE=1 (needs `npm run ingest` first)
 *   npm run test:evidence     # CI: evidence manifest + the full test suite with the same strict checks
 *
 * Checks (test/fixtures/evidence-manifest.json; and test/maintainer/evidence-manifest.json when present —
 * the maintainer-only real captures and real-store recordings, which the public tree does not carry):
 *  - every evidence file exists with its recorded SHA-256 (real captures are byte-identical to the capture);
 *  - the test suite has 0 failed and 0 skipped/todo tests, and every required test file ran at least
 *    minTests tests, all passed;
 *  - (full mode) the perf suite has 0 failures, the real-store perf tests actually ran (minPassed), and the
 *    only skip is the "store required" guard, which is skipped precisely because a store is present;
 *  - (full mode) the realStoreTests re-run on the real local store (TRANSIT_MCP_REAL_STORE=1) with 0 failed,
 *    0 skipped and minTests each: their assertions hold on live store calls, not only on the replay.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

interface Manifest {
  files: Array<{ path: string; sha256: string; kind: string }>;
  requiredTests: Array<{ file: string; minTests: number }>;
  perf: { file: string; minPassed: number; allowedSkips: string[] };
}
interface MaintainerManifest {
  files: Manifest["files"];
  requiredTests: Manifest["requiredTests"];
  realStoreTests: { files: string[] };
}
const MAINTAINER_MANIFEST = "test/maintainer/evidence-manifest.json";
const MAINTAINER_CONFIG = "vitest.maintainer.config.ts";
interface VitestJson {
  numFailedTests: number;
  testResults: Array<{ name: string; status: string; message?: string; assertionResults: Array<{ fullName: string; status: string }> }>;
}

const ci = process.argv.includes("--ci");
const manifest = JSON.parse(readFileSync("test/fixtures/evidence-manifest.json", "utf8")) as Manifest;
const maintainer = existsSync(MAINTAINER_MANIFEST) ? (JSON.parse(readFileSync(MAINTAINER_MANIFEST, "utf8")) as MaintainerManifest) : null;
const results: Array<[string, boolean, string]> = [];
const record = (name: string, ok: boolean, detail: string) => {
  results.push([name, ok, detail]);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};
const tmp = mkdtempSync(join(tmpdir(), "release-check-"));

function run(name: string, cmd: string, args: string[], env: Record<string, string> = {}): boolean {
  const r = spawnSync(cmd, args, { stdio: "inherit", env: { ...process.env, ...env } });
  record(name, r.status === 0, r.status === 0 ? "" : `exit ${r.status ?? r.signal}`);
  return r.status === 0;
}

function vitest(name: string, args: string[], env: Record<string, string> = {}): VitestJson | null {
  const out = join(tmp, `${name}.json`);
  spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", ...args, "--reporter=default", "--reporter=json", `--outputFile.json=${out}`], {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (!existsSync(out)) {
    record(name, false, "no JSON report produced");
    return null;
  }
  return JSON.parse(readFileSync(out, "utf8")) as VitestJson;
}

// 1. Evidence files: present and unaltered.
const evidenceFiles = [...manifest.files, ...(maintainer?.files ?? [])];
const bad = evidenceFiles.filter((f) => !existsSync(f.path) || createHash("sha256").update(readFileSync(f.path)).digest("hex") !== f.sha256);
record("evidence files present and unaltered (SHA-256)", bad.length === 0, bad.length ? bad.map((f) => (existsSync(f.path) ? `${f.path}: hash differs` : `${f.path}: missing`)).join("; ") : `${evidenceFiles.length} files`);
if (!maintainer) console.log(`NOTE  maintainer evidence not in this tree (${MAINTAINER_MANIFEST} absent): real TMB/AMB captures and real-store recordings are maintainer-only; their tests were not run.`);

if (!ci) {
  run("typecheck", "npm", ["run", "typecheck"]);
  run("lint", "npm", ["run", "lint"]);
}

// 2. Test suites: nothing failed, nothing skipped, required files complete.
function checkSuite(label: string, suite: VitestJson | null, required: Manifest["requiredTests"]): void {
  if (!suite) return;
  const all = suite.testResults.flatMap((t) => t.assertionResults.map((a) => ({ file: relative(process.cwd(), t.name), ...a })));
  // A file can fail without a failed test (load error, or a beforeAll hook that throws: its tests then report "skipped").
  const loadErrors = suite.testResults.filter((t) => t.status === "failed").map((t) => relative(process.cwd(), t.name));
  const failed = all.filter((a) => a.status === "failed");
  const skipped = all.filter((a) => a.status !== "passed" && a.status !== "failed");
  record(`${label}: 0 failed`, failed.length === 0 && loadErrors.length === 0 && suite.numFailedTests === 0, `${all.length} tests, ${failed.length} failed${loadErrors.length ? `, failed files: ${loadErrors.join(", ")}` : ""}`);
  record(`${label}: 0 skipped/todo`, skipped.length === 0, skipped.length ? skipped.map((a) => `${a.file} > ${a.fullName} (${a.status})`).join("; ") : "");
  for (const req of required) {
    const mine = all.filter((a) => a.file === req.file);
    const passed = mine.filter((a) => a.status === "passed").length;
    record(`required: ${req.file}`, mine.length >= req.minTests && passed === mine.length, `${passed}/${mine.length} passed (min ${req.minTests})`);
  }
}
checkSuite("test suite", vitest("tests", []), manifest.requiredTests);
if (maintainer) checkSuite("maintainer suite", vitest("maintainer", ["--config", MAINTAINER_CONFIG]), maintainer.requiredTests);

if (!ci) {
  run("build", "npm", ["run", "build"]);
  // 3. Perf suite on the REAL store: a missing store fails instead of skipping.
  const perf = vitest("perf", ["--config", "vitest.perf.config.ts"], { TRANSIT_MCP_REQUIRE_STORE: "1" });
  if (perf) {
    const all = perf.testResults.flatMap((t) => t.assertionResults.map((a) => ({ file: relative(process.cwd(), t.name), ...a })));
    const failed = all.filter((a) => a.status === "failed");
    const skipped = all.filter((a) => a.status !== "passed" && a.status !== "failed");
    const unexpected = skipped.filter((a) => !manifest.perf.allowedSkips.includes(a.fullName));
    const storePassed = all.filter((a) => a.file === manifest.perf.file && a.status === "passed").length;
    record("perf: 0 failed, real-store tests ran", failed.length === 0 && perf.numFailedTests === 0 && storePassed >= manifest.perf.minPassed, `${failed.length} failed; ${storePassed} real-store perf tests passed (min ${manifest.perf.minPassed})`);
    record("perf: no unexpected skips", unexpected.length === 0, unexpected.map((a) => a.fullName).join("; "));
  }
  // 4. Real-data evidence on the REAL store instead of its replay: a changed code path then fails the
  //    assertions themselves (status, re-plan, clarification), not an unrecorded-call check.
  const real = maintainer && vitest("real-store evidence", ["--config", MAINTAINER_CONFIG, ...maintainer.realStoreTests.files], { TRANSIT_MCP_REAL_STORE: "1" });
  if (maintainer && real) {
    const all = real.testResults.flatMap((t) => t.assertionResults.map((a) => ({ file: relative(process.cwd(), t.name), ...a })));
    const loadErrors = real.testResults.filter((t) => t.status === "failed").map((t) => relative(process.cwd(), t.name));
    for (const file of maintainer.realStoreTests.files) {
      const min = maintainer.requiredTests.find((r) => r.file === file)?.minTests ?? 1;
      const mine = all.filter((a) => a.file === file);
      const passed = mine.filter((a) => a.status === "passed").length;
      record(`real store: ${file}`, !loadErrors.includes(file) && mine.length >= min && passed === mine.length, `${passed}/${mine.length} passed on the real store (min ${min})`);
    }
  }
}

const failures = results.filter(([, ok]) => !ok);
console.log(`\nRELEASE CHECK (${ci ? "ci" : "full"}): ${failures.length === 0 ? "PASSED" : `FAILED — ${failures.map(([n]) => n).join("; ")}`}`);
process.exit(failures.length === 0 ? 0 : 1);
