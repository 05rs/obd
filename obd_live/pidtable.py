"""Mode-01 PID specifications and a decoder that handles multi-PID replies."""
from __future__ import annotations

import re
from collections.abc import Callable
from typing import NamedTuple

ERROR_MARKERS = ("NO DATA", "SEARCHING", "UNABLE", "ERROR", "?", "STOPPED", "BUS", "CAN")
_HEX_TOKEN = re.compile(r"(?:[0-9A-Fa-f]{2})+")


class PidSpec(NamedTuple):
    pid: str
    name: str
    label: str
    unit: str
    nbytes: int
    fn: Callable[[list[int]], float]
    lo: float
    hi: float
    fast: bool = False


def _pct(b: list[int]) -> float:
    return b[0] * 100 / 255


def _trim(b: list[int]) -> float:
    return (b[0] - 128) * 100 / 128


def _temp(b: list[int]) -> float:
    return float(b[0] - 40)


def _word(b: list[int]) -> float:
    return float(b[0] * 256 + b[1])


def _cat_temp(b: list[int]) -> float:
    return _word(b) / 10 - 40


def _o2_voltage(b: list[int]) -> float:
    return b[0] / 200


PID_SPECS: tuple[PidSpec, ...] = (
    PidSpec("03", "FUEL_STATUS", "Fuel system status (code)", "", 2, lambda b: float(b[0]), 0, 32),
    PidSpec("04", "ENGINE_LOAD", "Engine load", "%", 1, _pct, 0, 100, True),
    PidSpec("05", "COOLANT_TEMP", "Coolant temp", "°C", 1, _temp, -40, 130),
    PidSpec("06", "SHORT_FUEL_TRIM_1", "Short fuel trim B1", "%", 1, _trim, -100, 100),
    PidSpec("07", "LONG_FUEL_TRIM_1", "Long fuel trim B1", "%", 1, _trim, -100, 100),
    PidSpec("08", "SHORT_FUEL_TRIM_2", "Short fuel trim B2", "%", 1, _trim, -100, 100),
    PidSpec("09", "LONG_FUEL_TRIM_2", "Long fuel trim B2", "%", 1, _trim, -100, 100),
    PidSpec("0A", "FUEL_PRESSURE", "Fuel pressure", "kPa", 1, lambda b: b[0] * 3.0, 0, 765),
    PidSpec("0B", "INTAKE_PRESSURE", "Intake manifold pressure", "kPa", 1, lambda b: float(b[0]), 0, 255, True),
    PidSpec("0C", "RPM", "Engine RPM", "rpm", 2, lambda b: _word(b) / 4, 0, 8000, True),
    PidSpec("0D", "SPEED", "Vehicle speed", "km/h", 1, lambda b: float(b[0]), 0, 255, True),
    PidSpec("0E", "TIMING_ADVANCE", "Timing advance", "°", 1, lambda b: b[0] / 2 - 64, -64, 64),
    PidSpec("0F", "INTAKE_TEMP", "Intake air temp", "°C", 1, _temp, -40, 130),
    PidSpec("10", "MAF", "Mass air flow", "g/s", 2, lambda b: _word(b) / 100, 0, 655, True),
    PidSpec("11", "THROTTLE_POS", "Throttle position", "%", 1, _pct, 0, 100, True),
    PidSpec("14", "O2_B1S1", "O2 sensor B1S1 voltage", "V", 2, _o2_voltage, 0, 1.275),
    PidSpec("15", "O2_B1S2", "O2 sensor B1S2 voltage", "V", 2, _o2_voltage, 0, 1.275),
    PidSpec("16", "O2_B1S3", "O2 sensor B1S3 voltage", "V", 2, _o2_voltage, 0, 1.275),
    PidSpec("17", "O2_B1S4", "O2 sensor B1S4 voltage", "V", 2, _o2_voltage, 0, 1.275),
    PidSpec("18", "O2_B2S1", "O2 sensor B2S1 voltage", "V", 2, _o2_voltage, 0, 1.275),
    PidSpec("19", "O2_B2S2", "O2 sensor B2S2 voltage", "V", 2, _o2_voltage, 0, 1.275),
    PidSpec("1A", "O2_B2S3", "O2 sensor B2S3 voltage", "V", 2, _o2_voltage, 0, 1.275),
    PidSpec("1B", "O2_B2S4", "O2 sensor B2S4 voltage", "V", 2, _o2_voltage, 0, 1.275),
    PidSpec("1C", "OBD_STANDARD", "OBD standard (code)", "", 1, lambda b: float(b[0]), 0, 255),
    PidSpec("1F", "RUN_TIME", "Run time since start", "s", 2, _word, 0, 65535),
    PidSpec("21", "DISTANCE_W_MIL", "Distance with MIL on", "km", 2, _word, 0, 65535),
    PidSpec("22", "FUEL_RAIL_PRESSURE_VAC", "Fuel rail pressure (vac)", "kPa", 2, lambda b: _word(b) * 0.079, 0, 5178),
    PidSpec("23", "FUEL_RAIL_PRESSURE_DIRECT", "Fuel rail pressure (direct)", "kPa", 2, lambda b: _word(b) * 10, 0, 655350),
    PidSpec("2C", "COMMANDED_EGR", "Commanded EGR", "%", 1, _pct, 0, 100),
    PidSpec("2D", "EGR_ERROR", "EGR error", "%", 1, _trim, -100, 100),
    PidSpec("2E", "EVAPORATIVE_PURGE", "Evap purge", "%", 1, _pct, 0, 100),
    PidSpec("2F", "FUEL_LEVEL", "Fuel level", "%", 1, _pct, 0, 100),
    PidSpec("30", "WARMUPS_SINCE_DTC_CLEAR", "Warm-ups since clear", "", 1, lambda b: float(b[0]), 0, 255),
    PidSpec("31", "DISTANCE_SINCE_DTC_CLEAR", "Distance since clear", "km", 2, _word, 0, 65535),
    PidSpec("32", "EVAP_VAPOR_PRESSURE", "Evap vapor pressure", "Pa", 2, lambda b: ((b[0] << 8 | b[1]) - (65536 if b[0] & 0x80 else 0)) / 4, -8192, 8192),
    PidSpec("33", "BAROMETRIC_PRESSURE", "Barometric pressure", "kPa", 1, lambda b: float(b[0]), 0, 255),
    PidSpec("3C", "CATALYST_TEMP_B1S1", "Catalyst temp B1S1", "°C", 2, _cat_temp, -40, 6514),
    PidSpec("3D", "CATALYST_TEMP_B2S1", "Catalyst temp B2S1", "°C", 2, _cat_temp, -40, 6514),
    PidSpec("3E", "CATALYST_TEMP_B1S2", "Catalyst temp B1S2", "°C", 2, _cat_temp, -40, 6514),
    PidSpec("3F", "CATALYST_TEMP_B2S2", "Catalyst temp B2S2", "°C", 2, _cat_temp, -40, 6514),
    PidSpec("42", "CONTROL_MODULE_VOLTAGE", "Control module voltage", "V", 2, lambda b: _word(b) / 1000, 0, 65),
    PidSpec("43", "ABSOLUTE_LOAD", "Absolute load", "%", 2, lambda b: _word(b) * 100 / 255, 0, 25700),
    PidSpec("44", "COMMANDED_EQUIV_RATIO", "Commanded equivalence ratio", "λ", 2, lambda b: _word(b) / 32768, 0, 2),
    PidSpec("45", "RELATIVE_THROTTLE_POS", "Relative throttle", "%", 1, _pct, 0, 100),
    PidSpec("46", "AMBIENT_AIR_TEMP", "Ambient air temp", "°C", 1, _temp, -40, 130),
    PidSpec("47", "THROTTLE_POS_B", "Throttle position B", "%", 1, _pct, 0, 100),
    PidSpec("49", "ACCELERATOR_POS_D", "Accelerator pedal D", "%", 1, _pct, 0, 100, True),
    PidSpec("4A", "ACCELERATOR_POS_E", "Accelerator pedal E", "%", 1, _pct, 0, 100),
    PidSpec("4C", "THROTTLE_ACTUATOR", "Commanded throttle actuator", "%", 1, _pct, 0, 100),
    PidSpec("4D", "RUN_TIME_MIL", "Time with MIL on", "min", 2, _word, 0, 65535),
    PidSpec("4E", "TIME_SINCE_DTC_CLEARED", "Time since codes cleared", "min", 2, _word, 0, 65535),
    PidSpec("52", "ETHANOL_PERCENT", "Ethanol fuel", "%", 1, _pct, 0, 100),
    PidSpec("5A", "RELATIVE_ACCEL_POS", "Relative accelerator", "%", 1, _pct, 0, 100),
    PidSpec("5B", "HYBRID_BATTERY_REMAINING", "Hybrid battery", "%", 1, _pct, 0, 100),
    PidSpec("5C", "OIL_TEMP", "Engine oil temp", "°C", 1, _temp, -40, 210),
    PidSpec("5D", "FUEL_INJECT_TIMING", "Fuel injection timing", "°", 2, lambda b: _word(b) / 128 - 210, -210, 302),
    PidSpec("5E", "FUEL_RATE", "Fuel rate", "L/h", 2, lambda b: _word(b) / 20, 0, 3277),
    PidSpec("61", "DEMAND_ENGINE_TORQUE", "Driver demand torque", "%", 1, lambda b: float(b[0] - 125), -125, 130),
    PidSpec("62", "ACTUAL_ENGINE_TORQUE", "Actual engine torque", "%", 1, lambda b: float(b[0] - 125), -125, 130, True),
    PidSpec("63", "REFERENCE_TORQUE", "Reference torque", "Nm", 2, _word, 0, 65535),
)
SPEC_BY_PID = {s.pid: s for s in PID_SPECS}


def spec_for(pid: str) -> PidSpec:
    return SPEC_BY_PID[pid.upper()]


def hex_bytes(reply: str) -> list[int]:
    """All hex bytes in a reply, dropping CAN headers and non-hex tokens."""
    tokens = [t for t in reply.split() if _HEX_TOKEN.fullmatch(t)]
    flat = "".join(tokens)
    return [int(flat[i : i + 2], 16) for i in range(0, len(flat) - 1, 2)]


def decode_payload(reply: str, pids: list[str]) -> dict[str, float]:
    """Decode "41 <pid> <data> [<pid> <data> ...]" into {pid: value}.

    Walks the payload sequentially using each PID's byte length, so a batched
    multi-PID request and a single-PID request parse the same way.
    """
    if any(m in reply.upper() for m in ERROR_MARKERS):
        return {}
    data = hex_bytes(reply)
    try:
        i = data.index(0x41) + 1
    except ValueError:
        return {}
    wanted = {p.upper() for p in pids}
    out: dict[str, float] = {}
    while i < len(data):
        pid = f"{data[i]:02X}"
        spec = SPEC_BY_PID.get(pid)
        if spec is None or pid not in wanted:
            break
        chunk = data[i + 1 : i + 1 + spec.nbytes]
        if len(chunk) < spec.nbytes:
            break
        out[pid] = spec.fn(chunk)
        i += 1 + spec.nbytes
    return out
