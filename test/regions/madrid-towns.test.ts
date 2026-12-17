/** Town of each CRTM bus stop (prepared, not wired): INE xlsx parsing and the join. Invented workbook and records. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseIneMunicipalities, stopTowns } from "../../src/regions/madrid-towns.js";

const XLSX = readFileSync(new URL("../fixtures/region-madrid/ine/codmun-invented.xlsx", import.meta.url));

describe("madrid-towns (prepared; no output committed until the INE licence is settled)", () => {
  it("reads every sheet with a CPRO/CMUN/NOMBRE header: shared, inline and numeric cells, codes padded to 5 digits", async () => {
    const ine = await parseIneMunicipalities(XLSX, 1);
    expect([...ine]).toEqual([
      ["28901", "Villaprueba"],
      ["28902", "Río & Sierra"],
      ["45007", "Otra Provincia"],
    ]);
  });
  it("refuses a list that is too short (a wrong file is never used)", async () => {
    await expect(parseIneMunicipalities(XLSX)).rejects.toThrow(/expected at least 8000/);
  });
  it("joins active stops to their town by INE code; unknown codes and ended stops are counted, never guessed", async () => {
    const ine = await parseIneMunicipalities(XLSX, 1);
    const r = stopTowns(
      [
        { IDPOSTE: "8_99101_*", CODIGOPROVINCIA: "28", CODIGOMUNICIPIO: "901", FECHAFIN: null },
        { IDPOSTE: "8_99101_*", CODIGOPROVINCIA: "28", CODIGOMUNICIPIO: "901", FECHAFIN: null },
        { IDPOSTE: "9_99201", CODIGOPROVINCIA: "28", CODIGOMUNICIPIO: "902", FECHAFIN: null },
        { IDPOSTE: "8_99102_*", CODIGOPROVINCIA: "45", CODIGOMUNICIPIO: "7", FECHAFIN: null },
        { IDPOSTE: "8_99103_*", CODIGOPROVINCIA: "28", CODIGOMUNICIPIO: "999", FECHAFIN: null },
        { IDPOSTE: "8_99104_*", CODIGOPROVINCIA: "28", CODIGOMUNICIPIO: "901", FECHAFIN: 1700000000000 },
      ],
      ine,
    );
    expect(r.csv).toBe('stop_id,town_code,town\npar_8_99101,28901,"Villaprueba"\npar_8_99102,45007,"Otra Provincia"\npar_9_99201,28902,"Río & Sierra"\n');
    expect(r.counts).toEqual({ stops: 4, withTown: 3, unknownCode: 1, ended: 1 });
    expect(() => stopTowns([{ IDPOSTE: "x", FECHAFIN: null }], ine)).toThrow(/unexpected IDPOSTE/);
  });
});
