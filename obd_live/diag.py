"""Diagnostics: MIL status, stored DTCs (mode 03) and VIN (mode 09 PID 02)."""
from __future__ import annotations

import re

from obd_live.pidtable import ERROR_MARKERS, hex_bytes

_DTC_PREFIX = "PCBU"


def _is_error(reply: str) -> bool:
    return any(m in reply.upper() for m in ERROR_MARKERS)


def parse_mil_status(reply: str) -> tuple[bool | None, int | None]:
    if _is_error(reply):
        return None, None
    data = hex_bytes(reply)
    try:
        i = data.index(0x41)
    except ValueError:
        return None, None
    if len(data) < i + 3 or data[i + 1] != 0x01:
        return None, None
    a = data[i + 2]
    return bool(a & 0x80), a & 0x7F


def _dtc_from_pair(hi: int, lo: int) -> str:
    return f"{_DTC_PREFIX[hi >> 6]}{(hi >> 4) & 0x3}{hi & 0xF:X}{lo >> 4:X}{lo & 0xF:X}"


def parse_dtcs(reply: str) -> list[str]:
    """Decode a mode-03 reply into DTC strings; drops the 0000 padding."""
    if _is_error(reply):
        return []
    data = hex_bytes(reply)
    codes: list[str] = []
    for line_start in (i for i, b in enumerate(data) if b == 0x43):
        payload = data[line_start + 1 :]
        if payload and payload[0] <= 0x0F and len(payload) % 2 == 1:
            payload = payload[1:]  # CAN frames prefix a DTC count byte
        for hi, lo in zip(payload[0::2], payload[1::2]):
            if hi or lo:
                codes.append(_dtc_from_pair(hi, lo))
        break
    return list(dict.fromkeys(codes))


def parse_vin(reply: str) -> str | None:
    if _is_error(reply):
        return None
    cleaned = re.sub(r"\b[0-9A-Fa-f]{3}\b|\b\d:", " ", reply)  # drop ISO-TP lengths/indices
    data = hex_bytes(cleaned)
    try:
        i = data.index(0x49)
    except ValueError:
        return None
    if len(data) < i + 3 or data[i + 1] != 0x02:
        return None
    chars = bytes(b for b in data[i + 3 :] if 0x20 <= b < 0x7F)
    vin = chars.decode("ascii")[-17:]
    return vin if len(vin) == 17 else None
