# rider-board — SYNTHETIC feed (not real data)

Hand-written, ATM-shaped GTFS used only by `test/stops/rider-answers.test.ts`. Every name, time and
coordinate is invented or approximate; only the id SHAPES follow the real ATM feed, because the
behaviour under test depends on them:

- one pole published by two operators with the same stop code (`AMB_000286` + `TMB_2.286.693860`,
  `AMB_000276` + `TMB_2.276.691697`), and the same code at an unrelated stop elsewhere
  (`CAS_13198`, `TCC_13746`);
- AMB line `N24` next to TMB line `24` at the same pole;
- an FGC station (`FGC_PE`) with trips that do and do not stop later at "Cornellà Riera";
- one bus published twice (`GEN_N62_1` and `SAG_N62_1`, same pole, same minute), and a later `GEN_N62_2` (22:58): two operators run a line named N62 here;
- stop identity edge cases: the same code at two different stops 20 m apart (`SAB_9500`/`GEN_PF9500`,
  unrelated names: not merged), the same code and name 25 m apart (`SAB_9600`/`GEN_PF9600`: merged),
  different codes 2 m apart (`SAB_9700`/`GEN_PF9700`), a platform sharing a bus stop's code
  (`FGC_PE1`/`TMB_2.7001.1`: never merged), codes equal up to leading zeros at different places
  (`SSI_15746` "0370" vs `AMB_000370` "370"), and one bare id used by two operators (`001500`).

Service `WD` runs every day of 2027. The test builds its GTFS-RT in code.
