// Fuel calibration: scales the airflow-based fuel estimate to the car. Manual (cluster km/L) or automatic from the
// fuel-level drop over distance. Pure, immutable.
const MIN_DROP_PCT = 2, MIN_DISTANCE_KM = 20, REFUEL_RISE_PCT = 3, K_MIN = 0.5, K_MAX = 2, BLEND = 0.3;
const clamp = (k) => Math.max(K_MIN, Math.min(K_MAX, k));

export const INITIAL_FUELCAL = Object.freeze({ startLevel: null, startKm: null, startEstL: null, lastLevel: null });

/** k such that ourEstimate × k matches the cluster: we read `ourKmpl`, the cluster shows `clusterKmpl`. */
export const manualCal = (ourKmpl, clusterKmpl) => (ourKmpl == null || !clusterKmpl ? null : clamp(ourKmpl / clusterKmpl));
export const blendCal = (prev, k, weight = BLEND) => prev + weight * (k - prev);

/** Feed each snapshot; returns {state, calibration: null | {k, measuredL, estimatedL}} when a window completes. */
export function fuelCalStep(state, { levelPct, distanceKm, estFuelL, tankL }) {
  if (levelPct == null || distanceKm == null || estFuelL == null) return { state, calibration: null };
  const restart = Object.freeze({ startLevel: levelPct, startKm: distanceKm, startEstL: estFuelL, lastLevel: levelPct });
  if (state.startLevel == null) return { state: restart, calibration: null };
  if (levelPct > state.lastLevel + REFUEL_RISE_PCT) return { state: restart, calibration: null };   // refuelled
  const drop = state.startLevel - levelPct, km = distanceKm - state.startKm, est = estFuelL - state.startEstL;
  if (drop < MIN_DROP_PCT || km < MIN_DISTANCE_KM || est <= 0) return { state: Object.freeze({ ...state, lastLevel: levelPct }), calibration: null };
  const measuredL = (drop / 100) * tankL;
  return { state: restart, calibration: Object.freeze({ k: clamp(measuredL / est), measuredL, estimatedL: est }) };
}
