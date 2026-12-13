#!/usr/bin/env python3
"""Build an offline region pack (roads + cameras + breakers + toll booths) from OpenStreetMap via Overpass.

Usage: python3 tools/build_region_pack.py --regions IN-HR IN-DL IN-RJ --out web/packs/hr-dl-rj.json.gz
Roads are limited to motorway/trunk/primary/secondary (+links) to keep the pack small enough for a phone.
"""
import argparse, gzip, json, subprocess, sys, time
from datetime import date

# The public mirrors were serving database errors on 2026-12-13; the main instance is first and is retried most.
import os
ENDPOINTS = os.environ.get("OVERPASS_ENDPOINTS", "https://overpass-api.de/api/interpreter,https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter").split(",")
# Roads are fetched in three class groups per state: large single replies get cut off on flaky connections.
ROAD_GROUPS = [r"^(motorway|trunk)(_link)?$", r"^primary(_link)?$", r"^secondary(_link)?$"]

def query(regions, what, group=None):
    areas = "".join(f'area["ISO3166-2"="{r}"]->.a{i};' for i, r in enumerate(regions))
    union = "(" + "".join(f".a{i};" for i in range(len(regions))) + ")->.all;"
    body = {
        "roads": f'way(area.all)["highway"~"{group}"];out geom qt;',
        "nodes": ('(node(area.all)["highway"="speed_camera"];'
                  'node(area.all)["man_made"="surveillance"]["surveillance:zone"="traffic"];'
                  'node(area.all)["man_made"="surveillance"]["surveillance:type"="ALPR"];'
                  'node(area.all)["traffic_calming"];'
                  'node(area.all)["barrier"="toll_booth"];);out body qt;'),
    }[what]
    return f"[out:json][timeout:900][maxsize:1073741824];{areas}{union}{body}"

CACHE_DIR = "/tmp/overpass-cache"

def fetch(ql):
    """POST to Overpass with curl, rotating mirrors on failure. Successful replies are cached on disk by query hash so a
    failed later step never forces an earlier (slow) query to be repeated."""
    import hashlib, os, tempfile
    os.makedirs(CACHE_DIR, exist_ok=True)
    cache = os.path.join(CACHE_DIR, hashlib.sha1(ql.encode()).hexdigest() + ".json")
    if os.path.exists(cache):
        print(f"  (cached) {cache}", file=sys.stderr)
        return json.load(open(cache))
    data = _fetch_uncached(ql)
    json.dump(data, open(cache, "w"))
    return data

def _fetch_uncached(ql):
    import tempfile
    with tempfile.NamedTemporaryFile("w", suffix=".ql", delete=False) as f:
        f.write(ql); qfile = f.name
    for attempt in range(6):
        url = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            out = subprocess.run(["curl", "-sS", "--fail", "--compressed", "--retry", "2", "--retry-delay", "15", "--max-time", "1500",
                                  "-A", "obd-drive-pack-builder", "--data-urlencode", f"data@{qfile}", url], check=True, capture_output=True).stdout
            data = json.loads(out)
            if "elements" not in data:
                raise ValueError(data.get("remark", "no elements in reply"))
            if data.get("remark"):
                raise ValueError(f"incomplete result: {data['remark']}")
            return data
        except (subprocess.CalledProcessError, json.JSONDecodeError, ValueError) as e:
            msg = str(e)
            if isinstance(e, json.JSONDecodeError):
                import re
                text = re.sub(r"<[^>]+>", " ", out.decode("utf-8", "replace"))
                msg = "non-JSON reply: " + " ".join(text.split())[:600]
            print(f"overpass attempt {attempt + 1} ({url}) failed: {msg}", file=sys.stderr)
            time.sleep(20)
    raise SystemExit("Overpass failed on every mirror")

CALMING = {"bump": 20, "hump": 20, "table": 30, "cushion": 30, "chicane": 30, "choker": 30, "rumble_strip": 40, "island": 30}

def parse_maxspeed(v):
    if not v:
        return None
    v = v.strip().lower()
    if v.endswith("mph"):
        try: return round(float(v[:-3]) * 1.609344)
        except ValueError: return None
    try: return round(float(v.split()[0]))
    except ValueError: return None

def hazard(el):
    t = el.get("tags", {})
    base = {"id": f"n{el['id']}", "lat": el["lat"], "lon": el["lon"], "source": "osm"}
    d = t.get("direction", "")
    bearing = float(d) % 360 if d.replace(".", "", 1).isdigit() else None
    if t.get("highway") == "speed_camera":
        return {**base, "kind": "camera", "bearing": bearing, "confidence": 0.8, "data": {"limit": parse_maxspeed(t.get("maxspeed"))}}
    if t.get("man_made") == "surveillance":
        return {**base, "kind": "anpr", "bearing": bearing, "confidence": 0.5, "data": {"limit": None}}
    if t.get("traffic_calming") in CALMING:
        return {**base, "kind": "breaker", "confidence": 0.75, "data": {"slowTo": CALMING[t["traffic_calming"]], "type": t["traffic_calming"]}}
    if t.get("barrier") == "toll_booth":
        return {**base, "kind": "toll", "confidence": 0.8, "data": {"name": t.get("name"), "operator": t.get("operator")}}
    return None

def way(el):
    t = el.get("tags", {})
    rev = t.get("oneway") == "-1"
    nodes = el.get("nodes", [])
    points = [{"lat": round(g["lat"], 6), "lon": round(g["lon"], 6)} for g in el.get("geometry", [])]
    if len(points) < 2:
        return None
    return {"id": el["id"], "highway": t.get("highway"), "ref": t.get("ref"), "name": t.get("name"), "maxspeed": t.get("maxspeed"),
            "oneway": rev or t.get("oneway") in ("yes", "1", "true") or t.get("junction") == "roundabout",
            "nodes": nodes[::-1] if rev else nodes, "points": points[::-1] if rev else points}

def merge(paths, out, name, tolls):
    """Combine per-state packs (built separately when Overpass is flaky) into one, de-duplicated by id."""
    ways, hazards, seen_w, seen_h, regions = [], [], set(), set(), []
    for path in paths:
        pk = json.load(gzip.open(path, "rt", encoding="utf-8"))
        regions += pk["meta"].get("regions", [])
        for w in pk["ways"]:
            if w["id"] not in seen_w: ways.append(w); seen_w.add(w["id"])
        for h in pk["hazards"]:
            if h["id"] not in seen_h: hazards.append(h); seen_h.add(h["id"])
    write_pack(out, name or " + ".join(regions), regions, ways, hazards, tolls)

def write_pack(out, name, regions, ways, hazards, tolls):
    pack = {"meta": {"id": out.split("/")[-1].split(".")[0], "name": name, "regions": regions, "built": date.today().isoformat(),
                     "counts": {"ways": len(ways), "hazards": len(hazards), "tolls": len(tolls)}},
            "ways": ways, "hazards": hazards, "tolls": tolls}
    with gzip.open(out, "wt", encoding="utf-8") as f:
        json.dump(pack, f, separators=(",", ":"))
    print(json.dumps(pack["meta"]), file=sys.stderr)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--regions", nargs="+", help="ISO3166-2 codes, e.g. IN-HR IN-DL IN-RJ")
    ap.add_argument("--merge", nargs="+", help="existing .json.gz packs to combine instead of querying Overpass")
    ap.add_argument("--out", required=True)
    ap.add_argument("--name", default=None)
    ap.add_argument("--tolls", default=None, help="optional tolls JSON (from build_toll_pack.py) to embed")
    a = ap.parse_args()
    tolls = json.load(open(a.tolls)) if a.tolls else []
    if a.merge:
        merge(a.merge, a.out, a.name, tolls); return
    if not a.regions:
        ap.error("--regions or --merge is required")
    roads, hazards, seen_w, seen_h = [], [], set(), set()
    for region in a.regions:                       # one state per request keeps each Overpass job small
        for group in ROAD_GROUPS:
            print(f"{region}: fetching roads {group}…", file=sys.stderr)
            for e in fetch(query([region], "roads", group)).get("elements", []):
                if e["type"] == "way" and e["id"] not in seen_w:
                    w = way(e)
                    if w: roads.append(w); seen_w.add(e["id"])
            time.sleep(5)
        print(f"{region}: {len(roads)} ways so far; fetching hazards…", file=sys.stderr)
        for e in fetch(query([region], "nodes")).get("elements", []):
            if e["type"] == "node" and e["id"] not in seen_h:
                h = hazard(e)
                if h: hazards.append(h); seen_h.add(e["id"])
        print(f"{region}: {len(hazards)} hazards so far", file=sys.stderr)
        time.sleep(10)
    write_pack(a.out, a.name or " + ".join(a.regions), a.regions, roads, hazards, tolls)

if __name__ == "__main__":
    main()
