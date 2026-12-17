/**
 * Town of each CRTM bus stop (audit U4, F25), PREPARED, NOT WIRED: nothing in the server reads this file yet, and no
 * output is committed or deployed until the INE licence question is settled (docs/madrid-next-tasks.md, section D).
 *
 *   npx tsx src/regions/madrid-towns.ts <ine-codmun.xlsx> <outDir>
 *
 * Joins CRTM's open ArcGIS stop layers (M8_Red interurban, M9_Red urban, layer 1 "Postes": IDPOSTE, CODIGOPROVINCIA,
 * CODIGOMUNICIPIO) with INE's municipality list (https://www.ine.es/daco/daco42/codmun/26codmun.xlsx, one sheet per
 * province, columns CPRO, CMUN, DC, NOMBRE), and writes `stop-towns.csv`: stop_id (as in CRTM's GTFS: IDPOSTE
 * "8_06149_*" → par_8_06149), town_code (INE, 5 digits), town. Stops whose code INE does not list are counted, never
 * guessed. The xlsx is untrusted input: it is unzipped and its XML read with patterns, never executed.
 *
 * Credits when used: "Powered by CRTM" (stops), and INE's "Fuente: INE" wording with the list's reference date.
 */
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import yauzl from "yauzl";

const ARCGIS = "https://services5.arcgis.com/UxADft6QPcvFyDU1/arcgis/rest/services";
export const STOP_LAYERS = ["M8_Red", "M9_Red"] as const;
const PAGE = 2000;

/** Every entry of a zip, by name (an xlsx is a zip of XML files). */
function unzip(buf: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((ok, fail) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return fail(err ?? new Error("not a zip"));
      const out = new Map<string, Buffer>();
      zip.on("entry", (e: yauzl.Entry) => {
        if (/\/$/.test(e.fileName) || e.uncompressedSize > 50_000_000) return zip.readEntry();
        zip.openReadStream(e, (er, s) => {
          if (er || !s) return fail(er ?? new Error(`cannot read ${e.fileName}`));
          const parts: Buffer[] = [];
          s.on("data", (c: Buffer) => parts.push(c));
          s.on("end", () => {
            out.set(e.fileName, Buffer.concat(parts));
            zip.readEntry();
          });
        });
      });
      zip.on("end", () => ok(out));
      zip.on("error", fail);
      zip.readEntry();
    });
  });
}

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** INE code (CPRO + CMUN, 5 digits) → municipality name, from every sheet that has the CPRO/CMUN/NOMBRE header. */
export async function parseIneMunicipalities(xlsx: Buffer, minimum = 8000): Promise<Map<string, string>> {
  const files = await unzip(xlsx);
  const shared = [...(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    unescape([...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")),
  );
  const out = new Map<string, string>();
  for (const [name, data] of files) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    let cols: { cpro: string; cmun: string; nombre: string } | null = null;
    for (const row of data.toString("utf8").matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = new Map<string, string>();
      for (const c of row[1]!.matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const v = /<v>([\s\S]*?)<\/v>/.exec(c[3] ?? "")?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(c[3] ?? "")?.[1];
        if (v === undefined) continue;
        cells.set(c[1]!, /t="s"/.test(c[2]!) ? (shared[Number(v)] ?? "") : unescape(v));
      }
      const at = (want: string) => [...cells].find(([, v]) => v.trim().toUpperCase() === want)?.[0];
      if (!cols) {
        const [cpro, cmun, nombre] = [at("CPRO"), at("CMUN"), at("NOMBRE")];
        if (cpro && cmun && nombre) cols = { cpro, cmun, nombre };
        continue;
      }
      const [p, m, n] = [cells.get(cols.cpro)?.trim(), cells.get(cols.cmun)?.trim(), cells.get(cols.nombre)?.trim()];
      if (p && m && n && /^\d{1,2}$/.test(p) && /^\d{1,3}$/.test(m)) out.set(p.padStart(2, "0") + m.padStart(3, "0"), n);
    }
  }
  if (out.size < minimum) throw new Error(`INE list has ${out.size} municipalities; expected at least ${minimum} (wrong file?)`);
  return out;
}

export interface StopTowns {
  csv: string;
  counts: { stops: number; withTown: number; unknownCode: number; ended: number };
}

/** Active stops (no FECHAFIN) with their INE town, one row per stop id, sorted. */
export function stopTowns(records: Array<Record<string, unknown>>, ine: Map<string, string>): StopTowns {
  const rows = new Map<string, string>();
  let unknownCode = 0;
  let ended = 0;
  for (const a of records) {
    if (a.FECHAFIN !== null && a.FECHAFIN !== undefined && a.FECHAFIN !== "") {
      ended++;
      continue;
    }
    const id = /^(\d+)_(\w+?)(?:_\*)?$/.exec(String(a.IDPOSTE ?? ""));
    if (!id) throw new Error(`unexpected IDPOSTE '${String(a.IDPOSTE)}'`);
    const code = String(a.CODIGOPROVINCIA ?? "").padStart(2, "0") + String(a.CODIGOMUNICIPIO ?? "").padStart(3, "0");
    const town = ine.get(code);
    if (!town) {
      unknownCode++;
      continue;
    }
    rows.set(`par_${id[1]}_${id[2]}`, `${code},"${town.replace(/"/g, '""')}"`);
  }
  const lines = [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([s, rest]) => `${s},${rest}`);
  return { csv: ["stop_id,town_code,town", ...lines].join("\n") + "\n", counts: { stops: rows.size + unknownCode, withTown: rows.size, unknownCode, ended } };
}

async function fetchLayer(layer: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (let offset = 0; ; offset += PAGE) {
    const q = new URLSearchParams({ where: "1=1", outFields: "IDPOSTE,CODIGOPROVINCIA,CODIGOMUNICIPIO,FECHAFIN", returnGeometry: "false", orderByFields: "IDPOSTE", resultOffset: String(offset), resultRecordCount: String(PAGE), f: "json" });
    const r = await fetch(`${ARCGIS}/${layer}/FeatureServer/1/query?${q}`, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`${layer}: HTTP ${r.status}`);
    const j = (await r.json()) as { features?: Array<{ attributes: Record<string, unknown> }>; exceededTransferLimit?: boolean; error?: unknown };
    if (!j.features) throw new Error(`${layer}: unexpected answer ${JSON.stringify(j.error ?? j).slice(0, 200)}`);
    out.push(...j.features.map((f) => f.attributes));
    if (!j.exceededTransferLimit && j.features.length < PAGE) return out;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [xlsx, outDir] = process.argv.slice(2);
  if (!xlsx || !outDir) {
    console.error("usage: npx tsx src/regions/madrid-towns.ts <ine-codmun.xlsx> <outDir>");
    process.exit(2);
  }
  const ine = await parseIneMunicipalities(readFileSync(resolve(xlsx)));
  const records = (await Promise.all(STOP_LAYERS.map(fetchLayer))).flat();
  const r = stopTowns(records, ine);
  mkdirSync(resolve(outDir), { recursive: true });
  writeFileSync(join(resolve(outDir), "stop-towns.csv"), r.csv);
  process.stdout.write(`stop-towns.csv: ${r.counts.withTown} stops with a town; ${r.counts.unknownCode} with a code INE does not list; ${r.counts.ended} ended stops left out.\n`);
}
