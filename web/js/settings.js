// Persistent user settings (localStorage). Immutable updates: save() returns the new object.
import { GEAR_SEED_FIGO_12 } from "./gear.js";
const KEY = "obd-drive.settings.v1";
export const DEFAULTS = Object.freeze({
  tankL: 42, redline: 6500, coolantWarn: 105, keepAwake: true, batchHint: null,
  peakTorqueNm: 120, idleThrottle: 15, nightPanel: true, powerUnit: "hp",
  displacementL: 1.2, volumetricEff: 0.8, gears: 5,
  view: "dash", voice: true, weather: false, tomtomKey: "", packId: "hr-dl-rj", adapter: "auto", fullscreen: true,
  economyUnit: "kmpl", fuelCal: 1, fuelCalNote: "", longRunKmpl: null, gearRatios: GEAR_SEED_FIGO_12,
  recordTrips: true, recordGps: true, tripCapMb: 200, pendingFills: [],
});

export function load() {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    return Object.freeze({ ...DEFAULTS, ...(raw ? JSON.parse(raw) : {}) });
  } catch {
    return DEFAULTS;
  }
}

export function save(current, patch) {
  const next = Object.freeze({ ...current, ...patch });
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(next)); } catch { /* private mode */ }
  return next;
}

/** Status for a sensor value: "ok" | "warn" | "crit" | null (no rule). */
export function statusFor(name, v, s, ctx = {}) {
  if (v == null) return null;
  switch (name) {
    case "RPM": return v >= s.redline ? "crit" : v >= s.redline - 500 ? "warn" : "ok";
    case "COOLANT_TEMP": return v >= s.coolantWarn + 10 ? "crit" : v >= s.coolantWarn ? "warn" : "ok";
    case "CONTROL_MODULE_VOLTAGE":
    case "ELM_VOLTAGE": {
      const running = (ctx.rpm ?? 0) > 400;
      if (v > 15.2) return "crit";
      if (running) return v < 12.2 ? "crit" : v < 12.6 ? "warn" : "ok";
      return v < 11.8 ? "crit" : v < 12.2 ? "warn" : "ok";
    }
    case "FUEL_LEVEL": return v < 5 ? "crit" : v < 10 ? "warn" : "ok";
    case "CATALYST_TEMP_B1S1": case "CATALYST_TEMP_B2S1": case "CATALYST_TEMP_B1S2": case "CATALYST_TEMP_B2S2":
      return v >= 950 ? "crit" : v >= 850 ? "warn" : "ok";
    case "SHORT_FUEL_TRIM_1": case "LONG_FUEL_TRIM_1": case "SHORT_FUEL_TRIM_2": case "LONG_FUEL_TRIM_2":
      return Math.abs(v) > 20 ? "crit" : Math.abs(v) > 10 ? "warn" : "ok";
    case "INTAKE_TEMP": return v >= 70 ? "warn" : "ok";
    case "ENGINE_LOAD": case "ABSOLUTE_LOAD": return "ok";
    default: return null;
  }
}
