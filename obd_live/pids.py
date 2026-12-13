"""PIDs to watch and pure helpers to turn responses into flat rows."""
from __future__ import annotations

from typing import Any

import obd

WATCH_COMMANDS = (
    obd.commands.RPM,
    obd.commands.SPEED,
    obd.commands.COOLANT_TEMP,
    obd.commands.THROTTLE_POS,
    obd.commands.ENGINE_LOAD,
    obd.commands.INTAKE_TEMP,
    obd.commands.MAF,
    obd.commands.FUEL_LEVEL,
    obd.commands.ELM_VOLTAGE,
)
ROUND_DIGITS = 2


def magnitude(value: Any) -> Any:
    """Strip pint units; pass plain numbers and None through unchanged."""
    return getattr(value, "magnitude", value)


def format_row(snapshot: dict[str, Any], ts: str) -> dict[str, Any]:
    """Return a new flat dict: timestamp first, then rounded numeric values."""
    values = {
        name: None if (m := magnitude(v)) is None else round(float(m), ROUND_DIGITS)
        for name, v in snapshot.items()
    }
    return {"ts": ts, **values}
