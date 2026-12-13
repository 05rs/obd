"""Live OBD-II streaming to the terminal and a CSV file."""
from __future__ import annotations

import csv
import sys
import time
from collections.abc import Callable, Iterable, Sequence
from datetime import datetime
from pathlib import Path
from typing import Any

import obd
import serial

from obd_live import config
from obd_live.pids import WATCH_COMMANDS, format_row


def pick_supported(
    wanted: Sequence[Any], is_supported: Callable[[Any], bool]
) -> tuple[list[Any], list[Any]]:
    """Split wanted commands into (supported, dropped) without mutating input."""
    chosen = [c for c in wanted if is_supported(c)]
    dropped = [c for c in wanted if not is_supported(c)]
    return chosen, dropped


def render_line(row: dict[str, Any]) -> str:
    cells = [f"{k}={'-' if v is None else v}" for k, v in row.items() if k != "ts"]
    return f"{row['ts']}  " + "  ".join(cells)


class CsvLogger:
    def __init__(self, path: Path, fields: Iterable[str]):
        self._path = Path(path)
        self._fields = list(fields)
        self._file = None
        self._writer = None

    def __enter__(self) -> "CsvLogger":
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._file = self._path.open("w", newline="")
        self._writer = csv.DictWriter(self._file, fieldnames=self._fields)
        self._writer.writeheader()
        return self

    def write(self, row: dict[str, Any]) -> None:
        if self._writer is None:
            raise RuntimeError("CsvLogger used outside of a with-block")
        self._writer.writerow(row)
        self._file.flush()

    def __exit__(self, *exc) -> None:
        if self._file is not None:
            self._file.close()


def open_without_drain(opener: Callable[..., Any]) -> Callable[..., Any]:
    """Wrap a serial opener so the returned port's flush() (tcdrain) is a no-op.

    tcdrain on macOS Bluetooth RFCOMM ports wedges the driver in an unkillable
    kernel wait; python-obd calls port.flush() after every write.
    """

    def _open(url: str, **kwargs: Any) -> Any:
        port = opener(url, **kwargs)
        port.flush = lambda: None
        return port

    return _open


def connect(portstr: str) -> obd.Async:
    serial.serial_for_url = open_without_drain(serial.serial_for_url)
    conn = obd.Async(portstr, baudrate=config.BAUD, fast=False, timeout=config.TIMEOUT_S)
    if not conn.is_connected():
        status = conn.status()
        conn.close()
        raise ConnectionError(
            f"Could not connect to ECU via {portstr} (status: {status}). "
            "Is the adapter paired and the ignition on?"
        )
    return conn


def run_stream(portstr: str = config.PORT, csv_dir: Path = config.CSV_DIR) -> int:
    try:
        conn = connect(portstr)
    except (ConnectionError, OSError) as exc:
        print(exc, file=sys.stderr)
        return 1

    print(f"Connected: {conn.protocol_name()} on {conn.port_name()}")
    cmds, dropped = pick_supported(WATCH_COMMANDS, conn.supports)
    if dropped:
        print("Unsupported by this car, skipping:", ", ".join(c.name for c in dropped))
    if not cmds:
        print("No watched PIDs are supported; nothing to stream.", file=sys.stderr)
        conn.close()
        return 1

    latest: dict[str, Any] = {}
    for cmd in cmds:
        conn.watch(cmd, callback=lambda r, n=cmd.name: latest.__setitem__(n, r.value))
    conn.start()

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    csv_path = Path(csv_dir) / f"obd-{stamp}.csv"
    fields = ["ts", *(c.name for c in cmds)]
    print(f"Logging to {csv_path}  (Ctrl-C to stop)\n")
    try:
        with CsvLogger(csv_path, fields) as log:
            while True:
                row = format_row(
                    {c.name: latest.get(c.name) for c in cmds},
                    ts=datetime.now().isoformat(timespec="milliseconds"),
                )
                log.write(row)
                print("\r" + render_line(row).ljust(150), end="", flush=True)
                time.sleep(config.SAMPLE_INTERVAL_S)
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        conn.stop()
        conn.close()
    return 0
