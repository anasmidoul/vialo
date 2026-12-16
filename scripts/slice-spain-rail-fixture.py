import json, os, sys, csv, io, shutil
# Rebuilds test/fixtures/spain-rail from full Renfe downloads (see test/fixtures/README.md):
#   python3 -I scripts/slice-spain-rail-fixture.py <work dir with feeds/{ld,cer}/, feeds/estaciones.csv, rt/*.pb, rt-trips.json> test/fixtures/spain-rail
# rt-trips.json: {feed name: [trip ids]} decoded from the five snapshots, plus "alert_routes": [route ids the alerts name].
S, OUT = sys.argv[1], sys.argv[2]
rt = json.load(open(f"{S}/rt-trips.json"))
def rows(path):
    with open(path, encoding="utf-8", newline="") as f:
        for line in f:
            yield line.rstrip("\r\n").rstrip(" ")
def write(path, lines):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write("\n".join(lines) + "\n")
def split(l): return next(csv.reader([l]))
def slice_feed(src, dst, keep_trip, extra_routes=frozenset()):
    it = rows(f"{src}/trips.txt"); hdr = next(it); H = split(hdr)
    trips, routes, services = [hdr], set(), set(); tids = set()
    for l in it:
        r = {k.strip(): v.strip() for k, v in zip(H, split(l))}
        if keep_trip(r):
            trips.append(l); tids.add(r["trip_id"]); routes.add(r["route_id"]); services.add(r["service_id"])
    st = rows(f"{src}/stop_times.txt"); sh = next(st); SH = split(sh); ti = SH.index("trip_id"); si = SH.index("stop_id")
    out, stops = [sh], set()
    for l in st:
        c = l.split(",")
        if c[ti].strip() in tids: out.append(l); stops.add(c[si].strip())
    write(f"{dst}/trips.txt", trips); write(f"{dst}/stop_times.txt", out)
    def filt(name, col, keep):
        p = f"{src}/{name}"
        if not os.path.exists(p): return
        it = rows(p); h = next(it); i = split(h).index(col)
        write(f"{dst}/{name}", [h] + [l for l in it if split(l)[i].strip() in keep])
    filt("routes.txt", "route_id", routes | extra_routes); filt("calendar.txt", "service_id", services)
    filt("calendar_dates.txt", "service_id", services); filt("stops.txt", "stop_id", stops)
    shutil.copy(f"{src}/agency.txt", f"{dst}/agency.txt")
    print(dst, len(trips) - 1, "trips", len(out) - 1, "stop_times", len(stops), "stops")
    return stops
# LD: every trip in the snapshot, plus same-number trips whose service period touches 15–17 Dec 2026.
ld_ids = set(rt["trip_updates_LD"]) | set(rt["vehicle_positions_LD"])
ld_nums = {t[:5] for t in ld_ids}
def keep_ld(r):
    if r["trip_id"] in ld_ids: return True
    sid = r["service_id"]; start, end = sid[0:10].replace("-", ""), sid[10:20].replace("-", "")
    return r["trip_short_name"].strip() in ld_nums and start <= "20261217" and end >= "20261215"
s1 = slice_feed(f"{S}/feeds/ld", f"{OUT}/renfe-ld", keep_ld)
cer_ids = set(rt["trip_updates"]) | set(rt["vehicle_positions"]) | set(rt["alerts"])
# Routes the alerts name, without their trips: lets alerts resolve as on the full store.
s2 = slice_feed(f"{S}/feeds/cer", f"{OUT}/renfe-cercanias", lambda r: r["trip_id"] in cer_ids, set(rt.get("alert_routes", [])))
codes = {s.strip().zfill(5) for s in s1 | s2}
with open(f"{S}/feeds/estaciones.csv", "rb") as f: raw = f.read().split(b"\n")
keep = [raw[0]] + [l for l in raw[1:] if l[1:6].decode("latin-1") in codes]
open(f"{OUT}/estaciones.csv", "wb").write(b"\n".join(keep) + b"\n")
print("estaciones", len(keep) - 1)
os.makedirs(f"{OUT}/rt", exist_ok=True)
for n in ["trip_updates_LD", "vehicle_positions_LD", "trip_updates", "vehicle_positions", "alerts"]:
    shutil.copy(f"{S}/rt/{n}.pb", f"{OUT}/rt/{n}_20261216T174013Z.pb")
