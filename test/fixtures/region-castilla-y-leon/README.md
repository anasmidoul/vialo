# region-castilla-y-leon — SYNTHETIC feed in the Salamanca de Transportes GTFS format

Every id, line, time and coordinate here is **invented**. No row comes from the real feed. Only the street names are real,
because the region's aliases point to them ("Plaza Mayor" → "Gran Vía"); their house numbers are invented.

`salamanca/` follows the **format** of the official file, so the region config is exercised as with real data:

- UTF-8 with a byte-order mark;
- bare numeric ids, and stops signed with an address ("Pº. Estación s/n", "C/mno. Las Aguas 908"), without `stop_code`;
- one route per direction with the same short name (`9010011` and `9010022` are both line 901), without `direction_id`;
- one service per date, in `calendar_dates.txt` only (Monday 2027-01-11 and Tuesday 2027-01-12);
- `stop_times.txt` grouped by `stop_sequence`, not by trip;
- a line without any trip (903), as Salamanca's special services are published.
