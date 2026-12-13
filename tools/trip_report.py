#!/usr/bin/env python3
"""Summarise recorded OBD Drive trips (trip-*.jsonl[.gz]) and list the things worth tuning.

Usage: python3 tools/trip_report.py logs/trips/trip-20261213-0905.jsonl.gz [more files] [--json]
Stdlib only. Full trips contain the VIN and GPS track: keep them in logs/ (git-ignored).
"""
from __future__ import annotations

import gzip
import json
import sys
from collections import Counter
from pathlib import Path

LOAD_SAT_PCT, LIGHT_PEDAL_PCT, MOVING_KMH, RUNNING_RPM = 99, 30, 15, 1000
LABEL_TEXT = {"useful": "useful", "false": "FALSE ALARM", "skip": "skipped"}


def read_rows(path: Path) -> list[dict]:
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8") as f:
        rows = []
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                rows.append({"k": "bad", "line": line[:80]})
        return rows


def clock(ms: float | None) -> str:
    if ms is None:
        return "-"
    s = int(ms // 1000)
    return f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"


def analyse(rows: list[dict]) -> dict:
    """Pure: one report dict per trip (header, totals, timeline, anomalies, labels)."""
    hdr = next((r for r in rows if r["k"] == "hdr"), {})
    end = next((r for r in rows if r["k"] == "end"), None)
    kinds = Counter(r["k"] for r in rows)
    values: dict = {}
    load_sat_ms = 0.0
    last_v_m = None
    gear_miss_ms = 0.0
    last_d = None
    timeline, labels_by_ref, alerts = [], {}, []
    for r in rows:
        k = r["k"]
        if k == "v":
            if last_v_m is not None:   # the state held since the previous cycle applies to the elapsed interval
                dt = min(5000, r["m"] - last_v_m)
                if (values.get("ENGINE_LOAD") or 0) >= LOAD_SAT_PCT and (values.get("ACCELERATOR_POS_D") or 100) < LIGHT_PEDAL_PCT:
                    load_sat_ms += dt
            values.update(r["v"])
            last_v_m = r["m"]
        elif k == "d":
            if last_d is not None and r.get("gear") is None and (values.get("SPEED") or 0) > MOVING_KMH and (values.get("RPM") or 0) > RUNNING_RPM:
                gear_miss_ms += min(5000, r["m"] - last_d["m"])
            last_d = r
        elif k == "e":
            e = r.get("e")
            if e == "footer":
                timeline.append((r["m"], f"footer {r.get('level')}: {r.get('title')}"))
            elif e == "alert":
                alerts.append(r)
                timeline.append((r["m"], f"alert {r.get('kind')} at {r.get('distM')} m: {r.get('title')} ({r.get('spoken')})"))
            elif e == "settings":
                patch = {x: y for x, y in r.items() if x not in ("k", "t", "m", "e")}
                timeline.append((r["m"], "settings " + ", ".join(f"{x}={_short(y)}" for x, y in patch.items())))
            elif e == "gap":
                timeline.append((r["m"], f"gap {r.get('ms')} ms ({r.get('vis')})"))
            elif e in ("dtc", "dtc-clear", "view"):
                timeline.append((r["m"], f"{e} {_short({x: y for x, y in r.items() if x not in ('k', 't', 'm', 'e')})}"))
        elif k == "lbl":
            labels_by_ref[r["ref"]] = r["v"]
    labelled = [{"m": a["m"], "title": a.get("title"), "kind": a.get("kind"), "label": labels_by_ref.get(a["m"])} for a in alerts]
    duration_ms = (end or {}).get("m") or last_v_m or 0
    return {
        "app": hdr.get("app"), "build": hdr.get("build"), "schema": hdr.get("schema"), "vin": hdr.get("vin"), "adapter": hdr.get("adapter"),
        "protocol": hdr.get("protocol"), "batch": hdr.get("batch"), "pids": len(hdr.get("pids") or []), "mock": hdr.get("mock", False),
        "start_t": hdr.get("t"), "duration_ms": duration_ms, "rows": len(rows), "kinds": dict(kinds),
        "km": (end or {}).get("km"), "L": (end or {}).get("L"), "kmpl": (end or {}).get("kmpl"), "max_speed": (end or {}).get("maxSpeed"), "reason": (end or {}).get("reason"),
        "settings": {x: hdr.get("settings", {}).get(x) for x in ("fuelCal", "fuelCalNote", "longRunKmpl", "volumetricEff", "displacementL", "tankL")},
        "coolant": (end or {}).get("coolant"), "timeline": timeline, "alerts": labelled,
        "anomalies": {"load_saturated_s": round(load_sat_ms / 1000), "gear_unknown_moving_s": round(gear_miss_ms / 1000),
                      "gaps": sum(1 for _, x in timeline if x.startswith("gap")), "vacuum_warnings": sum(1 for _, x in timeline if "vacuum" in x.lower()),
                      "bad_lines": kinds.get("bad", 0)},
        "fills": [r for r in rows if r["k"] == "fill"], "motion_windows": kinds.get("mo", 0), "mode06": [r for r in rows if r["k"] == "m6"],
    }


def _short(x) -> str:
    s = json.dumps(x, separators=(",", ":"))
    return s if len(s) <= 60 else s[:57] + "..."


def render(path: Path, rep: dict) -> str:
    out = [f"{path.name}"]
    out.append(f"  app {rep['app']} build {rep['build']} · schema {rep['schema']} · {rep['adapter']} · protocol {rep['protocol']} · batch {rep['batch']} · {rep['pids']} PIDs"
               + (" · MOCK" if rep["mock"] else ""))
    out.append(f"  {clock(rep['duration_ms'])} · {rep['km']} km · {rep['L']} L · {rep['kmpl'] or '-'} km/L · max {rep['max_speed']} km/h · ended: {rep['reason']}")
    out.append("  rows: " + ", ".join(f"{k} {n}" for k, n in sorted(rep["kinds"].items())))
    s = rep["settings"]
    out.append(f"  fuel cal ×{s['fuelCal']} ({s['fuelCalNote'] or 'none'}) · long-run {s['longRunKmpl'] or '-'} km/L · VE {s['volumetricEff']} · {s['displacementL']} L · tank {s['tankL']} L")
    c = rep["coolant"] or {}
    if c:
        out.append(f"  coolant: phase {c.get('phase')} · {c.get('sub')} · warnings {c.get('warnings')}")
    a = rep["anomalies"]
    out.append(f"  anomalies: load ≥99 % at light pedal {a['load_saturated_s']} s · no gear while moving {a['gear_unknown_moving_s']} s · gaps {a['gaps']} · vacuum warnings {a['vacuum_warnings']}"
               + (f" · bad lines {a['bad_lines']}" if a["bad_lines"] else ""))
    if rep["alerts"]:
        out.append("  alerts:")
        for al in rep["alerts"]:
            out.append(f"    {clock(al['m']):>8}  {al['title']}  [{LABEL_TEXT.get(al['label'], 'unlabelled')}]")
    if rep["fills"]:
        out.append("  fill-ups: " + "; ".join(f"{f.get('litres')} L" + (f" ₹{f['rupees']}" if f.get("rupees") else "") + (f" @ {f['odoKm']} km" if f.get("odoKm") else "") + (" full" if f.get("full") else " partial") for f in rep["fills"]))
    if rep["motion_windows"]:
        out.append(f"  motion windows: {rep['motion_windows']}")
    for m6 in rep["mode06"]:
        out.append(f"  mode 06: {len(m6.get('tests') or [])} tests" if m6.get("tests") is not None else f"  mode 06: {m6.get('unsupported')}")
    if rep["timeline"]:
        out.append("  timeline:")
        for m, text in rep["timeline"][:80]:
            out.append(f"    {clock(m):>8}  {text}")
        if len(rep["timeline"]) > 80:
            out.append(f"    … {len(rep['timeline']) - 80} more")
    return "\n".join(out)


def main(argv: list[str]) -> int:
    as_json = "--json" in argv
    files = [Path(a) for a in argv if not a.startswith("--")]
    if not files:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    reports = []
    for path in files:
        if not path.exists():
            print(f"{path}: not found", file=sys.stderr)
            return 1
        rep = analyse(read_rows(path))
        reports.append({"file": str(path), **rep})
        if not as_json:
            print(render(path, rep))
    if as_json:
        print(json.dumps(reports, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
