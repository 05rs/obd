"""CLI: python -m obd_live probe | stream [--port PORT] [--csv-dir DIR]"""
import argparse
import sys
from pathlib import Path

from obd_live import config


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="obd_live")
    p.add_argument("--port", default=config.PORT)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("probe", help="raw AT-command sanity check")
    s = sub.add_parser("stream", help="live PID stream + CSV log")
    s.add_argument("--csv-dir", type=Path, default=config.CSV_DIR)
    r = sub.add_parser("rawstream", help="live stream without python-obd (single port open)")
    r.add_argument("--csv-dir", type=Path, default=config.CSV_DIR)
    d = sub.add_parser("dashboard", help="browser dashboard at http://127.0.0.1:8000")
    d.add_argument("--host", default="127.0.0.1")
    d.add_argument("--http-port", type=int, default=8000)
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    if args.cmd == "probe":
        from obd_live.probe import run_probe
        return run_probe(args.port)
    if args.cmd == "dashboard":
        from obd_live.dashboard.server import run_dashboard
        return run_dashboard(args.port, args.host, args.http_port)
    if args.cmd == "rawstream":
        from obd_live.raw_stream import run_raw_stream
        return run_raw_stream(args.port, args.csv_dir)
    from obd_live.stream import run_stream
    return run_stream(args.port, args.csv_dir)


if __name__ == "__main__":
    sys.exit(main())
