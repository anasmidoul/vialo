# region-castilla-y-leon — SYNTHETIC feeds in the formats of the region's sources

Every id, line, time and coordinate here is **invented**. No row comes from a real feed. Only the street names are real,
because the region's aliases point to them ("Plaza Mayor" → "Gran Vía"); their house numbers are invented.

`salamanca/` follows the **format** of the official file, so the region config is exercised as with real data:

- UTF-8 with a byte-order mark;
- bare numeric ids, and stops signed with an address ("Pº. Estación s/n", "C/mno. Las Aguas 908"), without `stop_code`;
- one route per direction with the same short name (`9010011` and `9010022` are both line 901), without `direction_id`;
- one service per date, in `calendar_dates.txt` only (Monday 2027-01-11 and Tuesday 2027-01-12);
- `stop_times.txt` grouped by `stop_sequence`, not by trip;
- a line without any trip (903), as Salamanca's special services are published.

The other folders are small feeds in the format of each source:

- `valladolid/` (AUVASA): numeric ids with a `stop_code`, a `calendar.txt` with only its header, and one service per date;
- `avila/` and `soria/` (Avanza): numeric ids, weekly calendars;
- `viagon/` (**expired on purpose**, 2026-12-31), `autos-alvarez/` and `ancebus/`: place names with spaces as ids;
- `renfe/`: names padded with spaces, and a second núcleo (`10T…`) that the region must leave out.

The live payloads are written inside `test/regions/castilla-y-leon.test.ts` and invented too.
