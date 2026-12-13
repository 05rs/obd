"""Mode-01 PID table and decoders that need no python-obd."""
from __future__ import annotations

import re
from collections.abc import Callable
from typing import NamedTuple

ERROR_MARKERS = ("NO DATA", "SEARCHING", "UNABLE", "ERROR", "?", "STOPPED", "BUS")
# whitespace-separated hex tokens of even length (drops 3-nibble CAN headers like 7E8)
_HEX_TOKEN = re.compile(r"(?:[0-9A-Fa-f]{2})+")


class RawPid(NamedTuple):
    name: str
    pid: str
    nbytes: int
    fn: Callable[[list[int]], float]


RAW_PIDS: tuple[RawPid, ...] = (
    RawPid("RPM", "0C", 2, lambda b: (b[0] * 256 + b[1]) / 4),
    RawPid("SPEED", "0D", 1, lambda b: float(b[0])),
    RawPid("COOLANT_TEMP", "05", 1, lambda b: float(b[0] - 40)),
    RawPid("THROTTLE_POS", "11", 1, lambda b: b[0] * 100 / 255),
    RawPid("ENGINE_LOAD", "04", 1, lambda b: b[0] * 100 / 255),
    RawPid("INTAKE_TEMP", "0F", 1, lambda b: float(b[0] - 40)),
    RawPid("MAF", "10", 2, lambda b: (b[0] * 256 + b[1]) / 100),
    RawPid("FUEL_LEVEL", "2F", 1, lambda b: b[0] * 100 / 255),
)
PID_BY_CODE = {p.pid: p for p in RAW_PIDS}


def decode(pid: str, reply: str) -> float | None:
    """Decode a mode-01 reply ("41 <pid> A B ...") into a value, or None."""
    if any(marker in reply.upper() for marker in ERROR_MARKERS):
        return None
    spec = PID_BY_CODE.get(pid.upper())
    if spec is None:
        return None
    tokens = reply.split()
    hex_tokens = [t for t in tokens if _HEX_TOKEN.fullmatch(t)]
    flat = "".join(hex_tokens)
    idx = flat.find("41" + spec.pid)
    if idx < 0:
        return None
    payload = flat[idx + 4 : idx + 4 + 2 * spec.nbytes]
    if len(payload) < 2 * spec.nbytes:
        return None
    data = [int(payload[i : i + 2], 16) for i in range(0, len(payload), 2)]
    return spec.fn(data)


def parse_voltage(reply: str) -> float | None:
    m = re.search(r"(\d+(?:\.\d+)?)\s*V", reply)
    return float(m.group(1)) if m else None
