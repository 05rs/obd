// One snapshot through every analyser: coolant, battery, airflow, trip, gear, fuel calibration, derived state, idle
// vacuum. Pure: returns the next state and the results; saving settings is the caller's job. Shared by the dashboard
// (ui.js) and the replay tool, so a recorded trip reproduces exactly what the car screen computed.
import { derive } from "./derive.js";
import { idleVacuumThreshold } from "./alerts.js";
import { INITIAL_COOLANT, coolantStep, coolantReport } from "./coolant.js";
import { INITIAL_BATTERY, batteryStep, batteryReport } from "./battery.js";
import { INITIAL_TRIP, tripStep, tripReport } from "./trip.js";
import { INITIAL_GEAR, gearStep } from "./gear.js";
import { INITIAL_FUELCAL, fuelCalStep } from "./fuelcal.js";
import { airflowBundle, vacuumKpa } from "./airflow.js";

const RANGE_MIN_TRIP_KM = 5;
export const INITIAL_ANALYSIS = Object.freeze({
  coolant: INITIAL_COOLANT, battery: INITIAL_BATTERY, trip: INITIAL_TRIP, gear: INITIAL_GEAR, fuelCal: INITIAL_FUELCAL, vacLowSince: null,
});

/** @returns {{state, coolant, battery, air, trip, gear, ratios, tankL, rangeKm, rangeBasis, calibration, d}} */
export function analyseStep(st, v, s, ts, history = {}) {
  const coolantSample = { ts, temp: v.COOLANT_TEMP, rpm: v.RPM, speed: v.SPEED, runTime: v.RUN_TIME, fuelStatus: v.FUEL_STATUS, ambient: v.AMBIENT_AIR_TEMP, intake: v.INTAKE_TEMP };
  const coolantState = coolantStep(st.coolant, coolantSample);
  const coolant = coolantReport(coolantState, { ...coolantSample, settings: s });
  const batterySample = { ts, volts: v.CONTROL_MODULE_VOLTAGE ?? v.ELM_VOLTAGE ?? null, rpm: v.RPM };
  const batteryState = batteryStep(st.battery, batterySample);
  const battery = batteryReport(batteryState, batterySample);
  const air = airflowBundle(v, s);
  const tripState = tripStep(st.trip, { ts, speed: v.SPEED, rpm: v.RPM, fuelFlowLh: air.fuelLh, runTime: v.RUN_TIME });
  const trip = tripReport(tripState, ts);
  const g = gearStep(st.gear, s.gearRatios, { rpm: v.RPM, speed: v.SPEED, throttle: v.THROTTLE_POS, ts });
  const tankL = v.FUEL_LEVEL != null ? (v.FUEL_LEVEL / 100) * s.tankL : null;
  const { rangeKm, rangeBasis } = range(tankL, trip, s);
  const cal = fuelCalStep(st.fuelCal, { levelPct: v.FUEL_LEVEL, distanceKm: trip.distanceKm, estFuelL: trip.fuelL, tankL: s.tankL });
  const base = derive({ values: v }, history, s, ts);
  const vac = trackVacuum(st.vacLowSince, v, base, ts);
  const d = { ...base, coolant, battery, trip: { ...trip, rangeKm }, vacuum: { lowForMs: vac.lowForMs } };
  return {
    state: { coolant: coolantState, battery: batteryState, trip: tripState, gear: g.state, fuelCal: cal.state, vacLowSince: vac.since },
    coolant, battery, air, trip, gear: g.gear, ratios: g.ratios, tankL, rangeKm, rangeBasis, calibration: cal.calibration, d,
  };
}

/** Range from the trip's own average once it has 5 km, else from the remembered long-run average. */
export function range(tankL, trip, s) {
  if (tankL == null) return { rangeKm: null, rangeBasis: null };
  if (trip.distanceKm >= RANGE_MIN_TRIP_KM && trip.tripAvgKmpl) return { rangeKm: tankL * trip.tripAvgKmpl, rangeBasis: "trip" };
  if (s.longRunKmpl) return { rangeKm: tankL * s.longRunKmpl, rangeBasis: "long-run" };
  return { rangeKm: null, rangeBasis: null };
}

/** How long idle vacuum has stayed below the load-aware threshold; resets when it recovers or we drive off. */
function trackVacuum(since, v, d, ts) {
  const vac = vacuumKpa(v.INTAKE_PRESSURE, v.BAROMETRIC_PRESSURE);
  const low = d.idle?.kind === "idle" && vac != null && vac < idleVacuumThreshold(v.ENGINE_LOAD);
  if (!low) return { since: null, lowForMs: 0 };
  const start = since ?? ts;
  return { since: start, lowForMs: ts - start };
}
