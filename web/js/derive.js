// Derived engine state from raw PID values. Pure functions, no DOM, no OBD I/O.
const ENGINE_ON_RPM = 400;
const WARM_COOLANT = 80;
const IDLE_MAX_RPM = 1200;
const IDLE_WINDOW_MS = 10_000;
const IDLE_STEADY_SPREAD = 60;
const SOC_LO_V = 11.8, SOC_HI_V = 12.6;
// Ford/GM smart-charge systems regulate down to ~12.5 V once the battery is full, so that band is "ok".
const CHARGE_FULL_V = 13.2, CHARGE_REGULATED_V = 12.5, CHARGE_WEAK_V = 12.2, OVERCHARGE_V = 15.2;
const HP_PER_KW = 1.341;
const NM_RPM_PER_KW = 9549;

/** Absolute load (air charge ÷ cylinder volume) when available; Ford's calculated load saturates at a light pedal. */
export const loadPct = (v) => v.ABSOLUTE_LOAD ?? v.ENGINE_LOAD ?? null;

export const engineOff = (rpm) => rpm == null || rpm < ENGINE_ON_RPM;
export const warmingUp = (coolant) => coolant != null && coolant < WARM_COOLANT;

/** Resting-voltage state of charge, 0–100 %, linear between 11.8 V and 12.6 V. */
export function stateOfCharge(v) {
  if (v == null) return null;
  const frac = (v - SOC_LO_V) / (SOC_HI_V - SOC_LO_V);
  return Math.round(Math.max(0, Math.min(1, frac)) * 1000) / 10;
}

/** {kind: off|charging|regulated|weak|none|over, soc, status} or null when no voltage. */
export function chargeState(v, rpm) {
  if (v == null) return null;
  if (engineOff(rpm)) {
    const soc = stateOfCharge(v);
    return { kind: "off", soc, status: soc < 25 ? "crit" : soc < 50 ? "warn" : "ok" };
  }
  if (v > OVERCHARGE_V) return { kind: "over", soc: null, status: "crit" };
  if (v >= CHARGE_FULL_V) return { kind: "charging", soc: null, status: "ok" };
  if (v >= CHARGE_REGULATED_V) return { kind: "regulated", soc: null, status: "ok" };
  if (v >= CHARGE_WEAK_V) return { kind: "weak", soc: null, status: "warn" };
  return { kind: "none", soc: null, status: "crit" };
}

/** {kind: off|idle|cruise, steady, spread}. spread = rpm peak-to-peak over the last 10 s. */
export function idleState({ rpm, throttle, speed, rpmHistory = [], settings, now }) {
  if (engineOff(rpm)) return { kind: "off", steady: null, spread: null };
  const idling = rpm < IDLE_MAX_RPM && (throttle == null || throttle <= settings.idleThrottle) && !(speed > 0);
  if (!idling) return { kind: "cruise", steady: null, spread: null };
  const recent = rpmHistory.filter(([ts]) => ts >= now - IDLE_WINDOW_MS).map(([, v]) => v);
  if (recent.length < 2) return { kind: "idle", steady: true, spread: 0 };
  const spread = Math.max(...recent) - Math.min(...recent);
  return { kind: "idle", steady: spread < IDLE_STEADY_SPREAD, spread };
}

export const estimateTorque = (loadPct, peakNm) => (loadPct == null || peakNm == null ? null : (loadPct / 100) * peakNm);
export const estimatePowerHp = (torqueNm, rpm) => (torqueNm == null || rpm == null ? null : (torqueNm * rpm / NM_RPM_PER_KW) * HP_PER_KW);

/** Bundle used by the UI and SID: {off, warming, charge, idle, torqueNm, powerHp}. `now` is the snapshot time (never the clock). */
export function derive(snap, history, settings, now) {
  const v = snap.values;
  const volts = v.CONTROL_MODULE_VOLTAGE ?? v.ELM_VOLTAGE ?? null;
  const torqueNm = estimateTorque(loadPct(v), settings.peakTorqueNm);
  return Object.freeze({
    off: engineOff(v.RPM),
    warming: warmingUp(v.COOLANT_TEMP),
    charge: chargeState(volts, v.RPM),
    idle: idleState({ rpm: v.RPM, throttle: v.THROTTLE_POS, speed: v.SPEED, rpmHistory: history.RPM ?? [], settings, now }),
    torqueNm,
    powerHp: estimatePowerHp(torqueNm, v.RPM),
  });
}
