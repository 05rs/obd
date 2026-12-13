"""Single-owner serial link to the ELM327. One open, one lock, no tcdrain."""
from __future__ import annotations

import threading

import serial

from obd_live import config

INIT_COMMANDS = ("ATZ", "ATE0", "ATL0", "ATH0", "ATAT1", "ATST64", "ATSP0")


class ElmLink:
    def __init__(self, portstr: str = config.PORT, baud: int = config.BAUD, timeout: float = config.TIMEOUT_S):
        self._port = serial.Serial(portstr, baud, timeout=timeout)
        self._lock = threading.Lock()
        self.ident = ""
        self.protocol = ""

    def send(self, cmd: str) -> str:
        with self._lock:
            self._port.reset_input_buffer()
            self._port.write((cmd + "\r").encode("ascii"))
            raw = self._port.read_until(b">")
        return raw.decode("ascii", errors="replace").replace("\r", " ").strip(" >")

    def initialise(self) -> None:
        for cmd in INIT_COMMANDS:
            reply = self.send(cmd)
            if cmd == "ATZ":
                self.ident = reply.replace("ATZ", "").strip()
        first = self.send("0100")
        if "41 00" not in first.replace("  ", " "):
            raise ConnectionError(f"ECU did not answer 0100 (got: {first!r}). Ignition on?")
        self.protocol = self.send("ATDPN")

    def close(self) -> None:
        self._port.close()
