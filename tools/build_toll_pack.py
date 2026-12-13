#!/usr/bin/env python3
"""Convert an NHAI toll-plaza CSV into the tolls JSON embedded in a region pack.

Expected CSV columns (header names are matched case-insensitively, extra columns ignored):
  name, lat, lon, nh, car_single, car_return, car_monthly
Sources: NHAI Toll Information System (tis.nhai.gov.in, per-plaza fee pages) or the data.gov.in toll plaza datasets.
Usage: python3 tools/build_toll_pack.py plazas.csv --out tolls-hr-dl-rj.json
"""
import argparse, csv, json, sys

WANTED = ["name", "lat", "lon", "nh", "car_single", "car_return", "car_monthly"]

def num(x):
    try: return float(str(x).replace(",", "").replace("₹", "").strip())
    except ValueError: return None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("csv"); ap.add_argument("--out", required=True)
    a = ap.parse_args()
    rows, skipped = [], 0
    with open(a.csv, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            r = {k.strip().lower(): v for k, v in r.items()}
            lat, lon = num(r.get("lat")), num(r.get("lon"))
            if lat is None or lon is None or not r.get("name"):
                skipped += 1; continue
            rows.append({"name": r["name"].strip(), "lat": lat, "lon": lon, "nh": (r.get("nh") or "").strip() or None,
                         "car_single": num(r.get("car_single")), "car_return": num(r.get("car_return")), "car_monthly": num(r.get("car_monthly"))})
    json.dump(rows, open(a.out, "w"), indent=0)
    print(f"{len(rows)} plazas written, {skipped} rows skipped", file=sys.stderr)

if __name__ == "__main__":
    main()
