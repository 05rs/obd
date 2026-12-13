"""python-obd-free streamer: one long-lived serial open, plain AT/PID polling."""
from __future__ import annotations

import sys
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

import serial

from obd_live import config
from obd_live.pids import format_row
from obd_live.rawpids import RAW_PIDS, RawPid, decode, parse_voltage
from obd_live.stream import CsvLogger, render_line

INIT_COMMANDS = ("ATZ", "ATE0", "ATL0", "ATH0", "ATAT1", "ATST64", "ATSP0")
Sender = Callable[[str], str]


def make_sender(port: serial.Serial) -> Sender:
    def send(cmd: str) -> str:
        port.reset_input_buffer()
        port.write((cmd + "\r").encode("ascii"))
        raw = port.read_until(b">")
        return raw.decode("ascii", errors="replace").replace("\r", " ").strip(" >")

    return send


def poll_once(send: Sender, pids: tuple[RawPid, ...] = RAW_PIDS) -> dict[str, float | None]:
    """Query every PID plus adapter voltage; returns a fresh dict."""
    values = {p.name: decode(p.pid, send("01" + p.pid)) for p in pids}
    return {**values, "ELM_VOLTAGE": parse_voltage(send("ATRV"))}


def initialise(send: Sender) -> str:
    ident = ""
    for cmd in INIT_COMMANDS:
        reply = send(cmd)
        if cmd == "ATZ":
            ident = reply
    first = send("0100")
    if "41 00" not in first.replace("  ", " "):
        raise ConnectionError(f"ECU did not answer 0100 (got: {first!r}). Ignition on?")
    return ident


def run_raw_stream(portstr: str = config.PORT, csv_dir: Path = config.CSV_DIR) -> int:
    try:
        port = serial.Serial(portstr, config.BAUD, timeout=config.TIMEOUT_S)
    except serial.SerialException as exc:
        print(f"Could not open {portstr}: {exc}", file=sys.stderr)
        return 1
    send = make_sender(port)
    try:
        print(f"Adapter: {initialise(send)}")
    except ConnectionError as exc:
        print(exc, file=sys.stderr)
        port.close()
        return 1

    fields = ["ts", *(p.name for p in RAW_PIDS), "ELM_VOLTAGE"]
    csv_path = Path(csv_dir) / f"obd-raw-{datetime.now():%Y%m%d-%H%M%S}.csv"
    print(f"Logging to {csv_path}  (Ctrl-C to stop)\n")
    try:
        with CsvLogger(csv_path, fields) as log:
            while True:
                row = format_row(poll_once(send), ts=datetime.now().isoformat(timespec="milliseconds"))
                log.write(row)
                print("\r" + render_line(row).ljust(150), end="", flush=True)
                time.sleep(config.SAMPLE_INTERVAL_S)
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        port.close()
    return 0
