"""Raw-serial sanity check: talk AT commands to the adapter without python-obd."""
from __future__ import annotations

import sys

import serial

from obd_live import config


def send(port: serial.Serial, cmd: str) -> str:
    port.reset_input_buffer()
    port.write((cmd + "\r").encode("ascii"))
    raw = port.read_until(b">")
    return raw.decode("ascii", errors="replace").replace("\r", "\n").strip(" \n>")


def run_probe(portstr: str = config.PORT) -> int:
    try:
        with serial.Serial(portstr, config.BAUD, timeout=config.PROBE_TIMEOUT_S) as port:
            for cmd in config.PROBE_COMMANDS:
                reply = send(port, cmd)
                print(f"> {cmd}\n{reply or '(no reply)'}\n")
    except serial.SerialException as exc:
        print(f"Could not open {portstr}: {exc}", file=sys.stderr)
        print("Check the adapter is paired and powered (ignition on).", file=sys.stderr)
        return 1
    return 0
