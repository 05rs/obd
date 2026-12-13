#!/usr/bin/env python3
"""Convert a bridge-recorded trip folder (data logging v2) into one table per stream.

  python3 tools/ingest.py logs/trips/trip-20261213-0905 [--out logs/parquet/trip-20261213-0905] [--csv]

Reads manifest.json, every seg-NNNN.jsonl.gz (rows {"s": stream, "ns": ...}) and seg-NNNN.imu.bin.gz (binary blocks,
see decode_imu), joins the web app's rows onto the bridge clock through the `sync` rows (performance.now() → ns), and
writes Parquet per stream when pyarrow is installed, else CSV. Stdlib only for the CSV path.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import struct
import sys
from pathlib import Path

IMU_MAGIC = 0x31554D49
IMU_HEADER = struct.Struct("<IBBHqfffI")       # magic, version, stream, count, ns_first, acc, gyro, quat, reserved
IMU_SAMPLE = struct.Struct("<ihhhhhhhhhh")      # dns, ax ay az, gx gy gz, qx qy qz qw
IMU_COLUMNS = ["ns", "ax", "ay", "az", "gx", "gy", "gz", "qx", "qy", "qz", "qw"]


def decode_imu(data: bytes) -> list[tuple]:
    """Binary motion blocks → rows of (ns, ax, ay, az [m/s²], gx, gy, gz [rad/s], qx, qy, qz, qw)."""
    rows, off = [], 0
    while off + IMU_HEADER.size <= len(data):
        magic, version, stream, count, ns_first, acc, gyro, quat, _ = IMU_HEADER.unpack_from(data, off)
        if magic != IMU_MAGIC:
            raise ValueError(f"bad IMU block magic at offset {off}: {magic:#x}")
        off += IMU_HEADER.size
        for _ in range(count):
            if off + IMU_SAMPLE.size > len(data):
                return rows   # truncated final block: keep what decoded
            dns, ax, ay, az, gx, gy, gz, qx, qy, qz, qw = IMU_SAMPLE.unpack_from(data, off)
            off += IMU_SAMPLE.size
            rows.append((ns_first + dns, ax * acc, ay * acc, az * acc, gx * gyro, gy * gyro, gz * gyro, qx * quat, qy * quat, qz * quat, qw * quat))
    return rows


def read_rows(folder: Path) -> list[dict]:
    rows = []
    for seg in sorted(folder.glob("seg-*.jsonl.gz")):
        with gzip.open(seg, "rt", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        rows.append(json.loads(line))
                    except json.JSONDecodeError:
                        rows.append({"s": "bad", "ns": None, "line": line[:120]})
    return rows


def read_imu(folder: Path) -> list[tuple]:
    out = []
    for seg in sorted(folder.glob("seg-*.imu.bin.gz")):
        with gzip.open(seg, "rb") as f:
            out.extend(decode_imu(f.read()))
    return out


def clock_fit(sync_rows: list[dict]) -> tuple[float, float] | None:
    """ns ≈ a·perf + b from the lowest-round-trip pong per minute (least squares; two points minimum)."""
    best: dict[int, dict] = {}
    for r in sync_rows:
        if r.get("perf") is None or r.get("rtt_ns") is None:
            continue
        minute = int(r["ns"] // 60_000_000_000)
        if minute not in best or r["rtt_ns"] < best[minute]["rtt_ns"]:
            best[minute] = r
    pts = [(float(r["perf"]), r["ns"] + r["rtt_ns"] / 2) for r in best.values()]   # the pong left the web mid-round-trip
    if not pts:
        return None
    if len(pts) == 1:
        return 1e6, pts[0][1] - pts[0][0] * 1e6          # 1 ms per perf unit
    n = len(pts)
    mx = sum(p for p, _ in pts) / n
    my = sum(y for _, y in pts) / n
    sxx = sum((p - mx) ** 2 for p, _ in pts)
    a = sum((p - mx) * (y - my) for p, y in pts) / sxx if sxx else 1e6
    return a, my - a * mx


def web_ns(row: dict, fit: tuple[float, float] | None, perf_at_begin: float | None) -> int | None:
    """Map a web row's `m` (ms since the web trip began) onto the bridge clock."""
    if fit is None or perf_at_begin is None or row.get("m") is None:
        return None
    a, b = fit
    return int(a * (perf_at_begin + row["m"]) + b)


def split_streams(rows: list[dict], manifest: dict) -> dict[str, list[dict]]:
    fit = clock_fit([r for r in rows if r.get("s") == "sync"])
    perf0 = manifest.get("web_perf_at_begin")
    streams: dict[str, list[dict]] = {}
    for r in rows:
        s = r.get("s", "unknown")
        if s == "web":
            r = {**r, "ns_est": web_ns(r, fit, perf0)}
            s = "web_" + str(r.get("k", "row"))
        streams.setdefault(s, []).append(r)
    return streams


def write_table(path_base: Path, rows: list[dict], want_csv: bool) -> Path:
    cols: list[str] = []
    for r in rows:
        for k in r:
            if k not in cols:
                cols.append(k)
    flat = [{c: (json.dumps(r[c]) if isinstance(r.get(c), (dict, list)) else r.get(c)) for c in cols} for r in rows]
    if not want_csv:
        try:
            import pyarrow as pa  # type: ignore
            import pyarrow.parquet as pq  # type: ignore
            table = pa.Table.from_pylist(flat)
            out = path_base.with_suffix(".parquet")
            pq.write_table(table, out)
            return out
        except ImportError:
            pass
    out = path_base.with_suffix(".csv")
    with out.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(flat)
    return out


def ingest(folder: Path, out: Path, want_csv: bool = False, log=print) -> dict:
    manifest = json.loads((folder / "manifest.json").read_text())
    rows = read_rows(folder)
    streams = split_streams(rows, manifest)
    imu = read_imu(folder)
    out.mkdir(parents=True, exist_ok=True)
    written = {}
    for name, srows in sorted(streams.items()):
        written[name] = str(write_table(out / name, srows, want_csv))
    if imu:
        written["imu"] = str(write_table(out / "imu", [dict(zip(IMU_COLUMNS, r)) for r in imu], want_csv))
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    summary = {"folder": str(folder), "rows": len(rows), "imu_samples": len(imu), "streams": {k: len(v) for k, v in streams.items()}, "quality": manifest.get("quality"), "out": str(out)}
    log(f"{folder.name}: {len(rows)} rows, {len(imu)} IMU samples, streams " + ", ".join(f"{k} {len(v)}" for k, v in sorted(streams.items())) + f" → {out}")
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", type=Path)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--csv", action="store_true", help="write CSV even when pyarrow is available")
    a = ap.parse_args(argv)
    if not (a.folder / "manifest.json").exists():
        print(f"{a.folder}: no manifest.json (not a bridge-recorded trip folder)", file=sys.stderr)
        return 2
    ingest(a.folder, a.out or Path("logs/parquet") / a.folder.name, a.csv)
    return 0


if __name__ == "__main__":
    sys.exit(main())
