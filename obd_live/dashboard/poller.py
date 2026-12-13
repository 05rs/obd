"""Polls the ECU: discovers PIDs, batches requests when the adapter allows, keeps history."""
from __future__ import annotations

import threading
import time
from collections import deque
from datetime import datetime
from typing import Any, Protocol

from obd_live import config
from obd_live.diag import parse_dtcs, parse_mil_status, parse_vin
from obd_live.discovery import discover_supported
from obd_live.pidtable import PID_SPECS, SPEC_BY_PID, decode_payload
from obd_live.rawpids import parse_voltage

HISTORY_LEN = 300
BATCH_LADDER = (6, 3, 2)  # sizes to try at startup; first one the adapter answers wins
SLOW_PER_CYCLE = 3
RAW_LOG_LEN = 200


class Link(Protocol):
    ident: str
    protocol: str

    def send(self, cmd: str) -> str: ...


def plan_cycle(fast: list[str], slow: list[str], cycle: int, slow_per_cycle: int) -> list[str]:
    """Fast PIDs every cycle plus a rotating window of slow ones. Pure."""
    if not slow:
        return list(fast)
    start = (cycle * slow_per_cycle) % len(slow)
    window = [slow[(start + k) % len(slow)] for k in range(min(slow_per_cycle, len(slow)))]
    return [*fast, *window]


def chunks(items: list[str], size: int) -> list[list[str]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


class Poller:
    def __init__(self, link: Link):
        self._link = link
        self._lock = threading.Lock()
        self.supported: list[str] = []
        self.advertised: frozenset[str] = frozenset()  # every PID the ECU claims, tabled or not
        self.batch_size = 1
        self.vin: str | None = None
        self.latest: dict[str, Any] = {}
        self.history: dict[str, deque[tuple[str, float]]] = {}
        self._cycle = 0
        self._stop = threading.Event()
        self.raw_log: deque[tuple[str, str]] = deque(maxlen=RAW_LOG_LEN)

    # ---- setup -----------------------------------------------------------
    def start_sync(self) -> None:
        found = discover_supported(self._send)
        self.advertised = found
        self.supported = [s.pid for s in PID_SPECS if s.pid in found]
        self.batch_size = self._probe_batching()
        self.vin = parse_vin(self._send("0902"))
        self.history = {SPEC_BY_PID[p].name: deque(maxlen=HISTORY_LEN) for p in self.supported}
        self.history["ELM_VOLTAGE"] = deque(maxlen=HISTORY_LEN)

    def _send(self, cmd: str) -> str:
        reply = self._link.send(cmd)
        self.raw_log.append((cmd, reply))
        return reply

    def _probe_batching(self) -> int:
        """Largest batch size in BATCH_LADDER that this adapter/ECU actually answers."""
        fast = [p for p in self.supported if SPEC_BY_PID[p].fast]
        for size in BATCH_LADDER:
            group = fast[:size]
            if len(group) < 2:
                continue
            got = decode_payload(self._send("01" + "".join(group)), group)
            if set(got) == set(group):
                return size
        return 1

    @property
    def batching(self) -> bool:
        return self.batch_size > 1

    # ---- polling ---------------------------------------------------------
    def _query_group(self, group: list[str]) -> dict[str, float]:
        return decode_payload(self._send("01" + "".join(group)), group)

    def _query(self, pids: list[str]) -> dict[str, float]:
        """Batched queries; a group that returns nothing halves the batch size and is retried as singles."""
        out: dict[str, float] = {}
        for group in chunks(pids, self.batch_size):
            got = self._query_group(group) if len(group) > 1 else {}
            if len(group) > 1 and not got:
                self.batch_size = max(1, self.batch_size // 2)
            if len(group) == 1 or not got:
                got = {k: v for p in group for k, v in self._query_group([p]).items()}
            out.update(got)
        return out

    def poll_once(self) -> dict[str, Any]:
        fast = [p for p in self.supported if SPEC_BY_PID[p].fast]
        slow = [p for p in self.supported if not SPEC_BY_PID[p].fast]
        pids = plan_cycle(fast, slow, self._cycle, SLOW_PER_CYCLE)
        self._cycle += 1
        ts = datetime.now().isoformat(timespec="milliseconds")
        values = {SPEC_BY_PID[p].name: v for p, v in self._query(pids).items()}
        values["ELM_VOLTAGE"] = parse_voltage(self._send("ATRV"))
        mil, dtc_count = parse_mil_status(self._send("0101")) if "01" in self.advertised else (None, None)
        snapshot = {
            "ts": ts,
            "values": {**self.latest.get("values", {}), **values},
            "mil": mil,
            "dtc_count": dtc_count,
            "cycle_ms": None,
        }
        with self._lock:
            for name, v in values.items():
                if v is not None and name in self.history:
                    self.history[name].append((ts, round(v, 2)))
            self.latest = snapshot
        return snapshot

    def read_dtcs(self) -> list[str]:
        return parse_dtcs(self._send("03"))

    def clear_dtcs(self) -> bool:
        return "44" in self._send("04")

    # ---- background ------------------------------------------------------
    def run_forever(self) -> None:
        while not self._stop.is_set():
            t0 = time.monotonic()
            snap = self.poll_once()
            snap["cycle_ms"] = int((time.monotonic() - t0) * 1000)
            time.sleep(max(0.0, config.SAMPLE_INTERVAL_S - (time.monotonic() - t0)))

    def stop(self) -> None:
        self._stop.set()

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return dict(self.latest)

    def raw_log_copy(self) -> list[dict[str, str]]:
        with self._lock:
            return [{"cmd": c, "reply": r} for c, r in self.raw_log]

    def history_copy(self) -> dict[str, list[tuple[str, float]]]:
        with self._lock:
            return {k: list(v) for k, v in self.history.items()}
