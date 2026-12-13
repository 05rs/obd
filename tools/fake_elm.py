"""Fake ELM327 v2.1 on a pty, replaying the real Ford's behaviour (captured 2026-12-13).

- Support masks exactly as the car answered: 0100 BE 3E B8 13, blocks 20 and 40.
- VIN MAJ0FAKEVIN000001 as a CAN multi-frame 0902 reply.
- Mode-01 requests with more than MAX_BATCH PIDs get NO reply at all (the clone goes silent).
Run standalone:  python tools/fake_elm.py   -> prints the pty path to use with --port
"""
from __future__ import annotations

import math
import os
import pty
import sys
import threading
import time

MAX_BATCH = 2
SUPPORTED = {
    "00": "BE 3E B8 13",
    "20": "80 07 A0 11",  # 21, 2E, 2F, 30, 31, 33, 3C, 40
    "40": "7E D0 00 00",  # 42..47, 49, 4A, 4C
}
VIN = "MAJ0FAKEVIN000001"
PID_BYTES = {
    "01": 4, "03": 2, "04": 1, "05": 1, "06": 1, "07": 1, "0B": 1, "0C": 2, "0D": 1, "0E": 1, "0F": 1,
    "11": 1, "13": 1, "14": 2, "15": 2, "1C": 1, "1F": 2, "21": 2, "2E": 1, "2F": 1, "30": 1, "31": 2,
    "33": 1, "3C": 2, "42": 2, "43": 2, "44": 2, "45": 1, "46": 1, "47": 1, "49": 1, "4A": 1, "4C": 1,
}


def _supported_set() -> set[str]:
    out: set[str] = set()
    for block, mask in SUPPORTED.items():
        base = int(block, 16)
        bits = int(mask.replace(" ", ""), 16)
        out |= {f"{base + 32 - b:02X}" for b in range(32) if bits >> b & 1}
    return out


def value_bytes(pid: str, t: float) -> list[int]:
    """Plausible, slowly varying engine-at-idle values."""
    rpm = 820 + 40 * math.sin(t / 2)
    table = {
        "01": [0x00, 0x07, 0xE5, 0x00],
        "03": [0x02, 0x00],
        "04": [int(90 + 20 * math.sin(t / 3))],
        "05": [74 + 40],
        "06": [128], "07": [123],
        "0B": [int(30 + 3 * math.sin(t))],
        "0C": [int(rpm * 4) >> 8, int(rpm * 4) & 0xFF],
        "0D": [0], "0E": [128], "0F": [40 + 40],
        "11": [int(0.11 * 255)],
        "13": [0x03], "14": [int(0.45 * 200), 0xFF], "15": [int(0.1 * 200), 0xFF], "1C": [0x06],
        "1F": [0, int(t) & 0xFF],
        "21": [0, 0], "2E": [0], "2F": [107], "30": [0], "31": [0, 0], "33": [98],
        "3C": [((273 + 40) * 10) >> 8, ((273 + 40) * 10) & 0xFF],
        "42": [0x31, 0x0A], "43": [0, 0], "44": [0x80, 0x00],
        "45": [24], "46": [12 + 40], "47": [24], "49": [40], "4A": [20], "4C": [12],
    }
    return table.get(pid, [0] * PID_BYTES.get(pid, 1))


class FakeElm:
    def __init__(self, max_batch: int = MAX_BATCH):
        self.max_batch = max_batch
        self.supported = _supported_set()
        self.echo = True
        self.t0 = time.monotonic()
        self.log: list[str] = []

    def handle(self, cmd: str) -> str | None:
        """Return the text to send (without prompt) or None for total silence."""
        self.log.append(cmd)
        c = cmd.upper().replace(" ", "")
        if c.startswith("AT"):
            return self._at(c)
        if c == "03":
            return "43 00"
        if c == "04":
            return "44"
        if c == "0902":
            vin = VIN.encode().hex(" ").upper()
            return f"014\r0: 49 02 01 {vin[:8]}\r1: {vin[9:30]}\r2: {vin[30:]}"
        if c.startswith("01"):
            return self._mode01(c[2:])
        return "?"

    def _at(self, c: str) -> str:
        if c == "ATZ":
            self.echo = True
            return "\r\rELM327 v2.1"
        if c == "ATE0":
            self.echo = False
        if c == "ATRV":
            return f"{12.4 + 0.1 * math.sin(time.monotonic()):.1f}V"
        if c == "ATDPN":
            return "A6"
        if c == "ATI":
            return "ELM327 v2.1"
        return "OK"

    def _mode01(self, pids_hex: str) -> str | None:
        pids = [pids_hex[i : i + 2] for i in range(0, len(pids_hex), 2)]
        if len(pids) > self.max_batch:
            return None  # the real clone never answers these
        t = time.monotonic() - self.t0
        parts: list[str] = []
        for pid in pids:
            if pid in SUPPORTED:
                parts.append(f"{pid} {SUPPORTED[pid]}")
            elif pid in self.supported:
                parts.append(pid + " " + " ".join(f"{b:02X}" for b in value_bytes(pid, t)))
        return "41 " + " ".join(parts) if parts else "NO DATA"


def serve(fd: int, fake: FakeElm, stop: threading.Event) -> None:
    buf = b""
    while not stop.is_set():
        try:
            chunk = os.read(fd, 256)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
        while b"\r" in buf:
            line, buf = buf.split(b"\r", 1)
            cmd = line.decode("ascii", "ignore").strip()
            if fake.echo:
                os.write(fd, line + b"\r")
            reply = fake.handle(cmd) if cmd else "OK"
            if reply is not None:
                os.write(fd, f"\r{reply}\r\r>".encode())


def start(max_batch: int = MAX_BATCH) -> tuple[str, FakeElm, threading.Event]:
    master, slave = pty.openpty()
    fake = FakeElm(max_batch)
    stop = threading.Event()
    threading.Thread(target=serve, args=(master, fake, stop), daemon=True).start()
    return os.ttyname(slave), fake, stop


if __name__ == "__main__":
    path, _, _ = start()
    print(path, flush=True)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        sys.exit(0)
