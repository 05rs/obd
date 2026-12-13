"""Discover which mode-01 PIDs the ECU supports via the 0100/0120/... bitmasks."""
from __future__ import annotations

from collections.abc import Callable

from obd_live.pidtable import ERROR_MARKERS, hex_bytes

BLOCKS = ("00", "20", "40", "60", "80", "A0", "C0")
Sender = Callable[[str], str]


def parse_bitmask(block: str, reply: str) -> frozenset[str]:
    """Return PIDs block+1..block+32 whose bit is set in a '41 <block> A B C D' reply."""
    if any(m in reply.upper() for m in ERROR_MARKERS):
        return frozenset()
    data = hex_bytes(reply)
    base = int(block, 16)
    try:
        i = data.index(0x41)
    except ValueError:
        return frozenset()
    if i + 1 >= len(data) or data[i + 1] != base or len(data) < i + 6:
        return frozenset()
    mask = int.from_bytes(bytes(data[i + 2 : i + 6]), "big")
    return frozenset(f"{base + 32 - bit:02X}" for bit in range(32) if mask >> bit & 1)


def discover_supported(send: Sender) -> frozenset[str]:
    """Walk the support blocks while each block's last bit says 'next block exists'."""
    found: set[str] = set()
    for block in BLOCKS:
        pids = parse_bitmask(block, send("01" + block))
        if not pids:
            break
        found |= pids
        if f"{int(block, 16) + 32:02X}" not in pids:
            break
    return frozenset(p for p in found if p not in {f"{int(b, 16):02X}" for b in BLOCKS[1:]})
