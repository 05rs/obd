// How each tile key is filled from the update context {v, s, d, air, trip, gear, tankL, rangeKm}. Pure functions.
import { statusFor } from "./settings.js";
import { signed } from "./format.js";
import { idleVacuumThreshold, ACCESSORY_LOAD_PCT } from "./alerts.js";
import { loadPct } from "./derive.js";

const CHARGE_TEXT = { charging: "charging", regulated: "regulated", weak: "weak charge", none: "not charging", over: "overcharging", off: "engine off" };
const r0 = (x) => Math.round(x);

export const TILE_UPDATERS = Object.freeze({
  COOLANT: ({ v, s, d }) => ({ value: v.COOLANT_TEMP, status: statusFor("COOLANT_TEMP", v.COOLANT_TEMP, s), sub: d.coolant.sub }),
  OIL: ({ v }) => ({ value: v.OIL_TEMP }),
  CATALYST: ({ v, s }) => ({ value: v.CATALYST_TEMP_B1S1, status: statusFor("CATALYST_TEMP_B1S1", v.CATALYST_TEMP_B1S1, s) }),
  LOAD: ({ v }) => ({ value: loadPct(v), sub: v.ABSOLUTE_LOAD != null ? "absolute" : v.ENGINE_LOAD != null ? "calculated" : "" }),
  TIMING: ({ v }) => ({ value: v.TIMING_ADVANCE }),
  VACUUM: ({ air, d, v }) => {
    const idle = d.idle?.kind === "idle", loaded = (loadPct(v) ?? 0) > ACCESSORY_LOAD_PCT, thr = idleVacuumThreshold(loadPct(v));
    const persistent = (d.vacuum?.lowForMs ?? 0) >= 30_000;
    const sub = air.vacuum == null ? "" : !idle ? (d.off ? "" : "manifold") : air.vacuum >= 55 ? "idle · normal" : air.vacuum >= thr ? (loaded ? "idle · ok for AC/load" : "idle · slightly low") : "idle · low";
    return { value: air.vacuum, status: air.vacuum == null ? null : idle && (v.COOLANT_TEMP ?? 0) >= 70 && air.vacuum < thr && persistent ? "warn" : "ok", sub };
  },
  ECONOMY: ({ air, v, s }) => ({ value: s.economyUnit === "kmpl" ? air.kmpl : air.economy, sub: air.economy == null ? (v.SPEED != null && v.SPEED < 5 ? "idle" : "") : s.fuelCal !== 1 ? "calibrated" : "" }),
  TRIP_AVG: ({ trip, s }) => ({ value: s.economyUnit === "kmpl" ? trip.tripAvgKmpl : trip.tripAvgL100, sub: trip.tripAvgL100 != null ? `over ${trip.distanceKm.toFixed(1)} km` : "needs 0.5 km" }),
  FUEL_FLOW: ({ air, trip }) => ({ value: air.fuelLh, sub: trip.idleFlowLh != null ? `idle ${trip.idleFlowLh.toFixed(1)} L/h` : "" }),
  TANK: ({ v, s, tankL }) => ({ value: tankL, right: v.FUEL_LEVEL != null ? `${r0(v.FUEL_LEVEL)} %` : "", status: statusFor("FUEL_LEVEL", v.FUEL_LEVEL, s) }),
  RANGE: ({ rangeKm, rangeBasis }) => ({ value: rangeKm, sub: rangeKm != null ? `at ${rangeBasis} average` : "needs a few km" }),
  INTAKE: ({ v, s }) => ({ value: v.INTAKE_TEMP, status: statusFor("INTAKE_TEMP", v.INTAKE_TEMP, s),
    sub: v.AMBIENT_AIR_TEMP != null ? `ambient ${r0(v.AMBIENT_AIR_TEMP)} °C` : "" }),
  AIRFLOW: ({ air }) => ({ value: air.airflowGs, sub: air.airflowGs == null ? "" : "estimated" }),
  SHORT_TRIM: ({ v, s }) => ({ value: v.SHORT_FUEL_TRIM_1, text: signed(v.SHORT_FUEL_TRIM_1), status: statusFor("SHORT_FUEL_TRIM_1", v.SHORT_FUEL_TRIM_1, s) }),
  LONG_TRIM: ({ v, s }) => ({ value: v.LONG_FUEL_TRIM_1, text: signed(v.LONG_FUEL_TRIM_1), status: statusFor("LONG_FUEL_TRIM_1", v.LONG_FUEL_TRIM_1, s),
    sub: v.LONG_FUEL_TRIM_1 != null && v.SHORT_FUEL_TRIM_1 != null ? `total ${signed(v.LONG_FUEL_TRIM_1 + v.SHORT_FUEL_TRIM_1)} %` : "" }),
  LAMBDA: ({ v }) => ({ value: v.COMMANDED_EQUIV_RATIO, sub: v.O2_B1S1 != null ? `O2 ${v.O2_B1S1.toFixed(2)} V` : "" }),
  BATTERY: ({ v, d }) => {
    const volts = v.CONTROL_MODULE_VOLTAGE ?? v.ELM_VOLTAGE, c = d.battery.charge, soc = d.battery.soc ?? c?.soc ?? null;
    const parts = [c ? CHARGE_TEXT[c.kind] : "", soc != null ? `charge ${r0(soc)} %` : ""].filter(Boolean);
    return { value: volts, sub: parts.join(" · "), status: c?.status ?? null };
  },
  POWER: ({ air, d }) => ({ value: air.hp ?? d.powerHp, sub: air.hp != null ? "from airflow" : d.powerHp != null ? "from load" : "" }),
  TORQUE: ({ air, d }) => ({ value: air.nm ?? d.torqueNm }),
  DISTANCE: ({ trip }) => ({ value: trip.distanceKm, sub: `${trip.fuelL.toFixed(1)} L used` }),
  AVG_SPEED: ({ trip }) => ({ value: trip.avgSpeedKmh, sub: trip.idlePct != null ? `idle ${r0(trip.idlePct)} % of time` : "" }),
});

/** Tile key → poller history name for the sparkline. */
export const HISTORY_SOURCE = Object.freeze({
  COOLANT: "COOLANT_TEMP", OIL: "OIL_TEMP", CATALYST: "CATALYST_TEMP_B1S1", LOAD: "ENGINE_LOAD", TIMING: "TIMING_ADVANCE",
  TANK: "FUEL_LEVEL", INTAKE: "INTAKE_TEMP", SHORT_TRIM: "SHORT_FUEL_TRIM_1", LONG_TRIM: "LONG_FUEL_TRIM_1",
  LAMBDA: "COMMANDED_EQUIV_RATIO", BATTERY: "CONTROL_MODULE_VOLTAGE", THROTTLE: "THROTTLE_POS", PEDAL: "ACCELERATOR_POS_D",
});

/** Derived tiles keep their own history. */
export const DERIVED_KEYS = Object.freeze({
  VACUUM: ({ air }) => air.vacuum, ECONOMY: ({ air, s }) => (s.economyUnit === "kmpl" ? air.kmpl : air.economy), FUEL_FLOW: ({ air }) => air.fuelLh, AIRFLOW: ({ air }) => air.airflowGs,
  POWER: ({ air, d }) => air.hp ?? d.powerHp, TORQUE: ({ air, d }) => air.nm ?? d.torqueNm, RANGE: ({ rangeKm }) => rangeKm,
  TRIP_AVG: ({ trip, s }) => (s.economyUnit === "kmpl" ? trip.tripAvgKmpl : trip.tripAvgL100), ACCEL: ({ trip, v }) => (v.SPEED == null ? null : trip.accelG),
});
