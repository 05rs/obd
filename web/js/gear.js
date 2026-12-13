// Gear from the rpm ÷ km/h ratio against a per-gear table: seeded for the car, captured once per gear by the user,
// refined slowly while cruising. No gear or clutch signal exists on this car; a ratio that matches nothing means
// clutch in, neutral or an unknown gear. Pure, immutable.
export const GEAR_SEED_FIGO_12 = Object.freeze([135, 73, 48, 36, 29].map((ratio) => Object.freeze({ ratio, source: "seed" })));
const TOLERANCE = 0.07, MIN_SPEED_KMH = 8, CAPTURE_MIN_KMH = 15, MIN_RPM = 900;
const REFINE_ALPHA = 0.02, STEADY_THROTTLE_PCT = 5, STEADY_MS = 2000;

export const INITIAL_GEAR = Object.freeze({ steadySince: null, prevThrottle: null });

/** 1-based gear whose ratio is within tolerance of rpm/speed, or null. */
export function gearFor(ratios, rpm, speed) {
  if (rpm == null || speed == null || speed < MIN_SPEED_KMH || rpm < MIN_RPM) return null;
  const r = rpm / speed;
  let best = -1, bestErr = TOLERANCE;
  ratios.forEach((g, i) => { if (!g?.ratio) return; const err = Math.abs(r - g.ratio) / g.ratio; if (err <= bestErr) { best = i; bestErr = err; } });
  return best < 0 ? null : best + 1;
}

/** Store the live ratio for gear `index` (0-based). Ignored when not clearly moving. */
export function captureGear(ratios, index, rpm, speed) {
  if (rpm == null || speed == null || speed < CAPTURE_MIN_KMH || rpm < MIN_RPM || index < 0 || index >= ratios.length) return ratios;
  return Object.freeze(ratios.map((g, i) => (i === index ? Object.freeze({ ratio: rpm / speed, source: "captured" }) : g)));
}

export const refineGear = (ratios, index, ratio) =>
  Object.freeze(ratios.map((g, i) => (i === index && g?.ratio ? Object.freeze({ ...g, ratio: g.ratio + REFINE_ALPHA * (ratio - g.ratio) }) : g)));

/** Per-sample step: {state, ratios, gear}. Refines the matched gear's ratio after 2 s of steady throttle. */
export function gearStep(state, ratios, { rpm, speed, throttle, ts }) {
  const gear = gearFor(ratios, rpm, speed);
  const steady = throttle != null && state.prevThrottle != null && Math.abs(throttle - state.prevThrottle) < STEADY_THROTTLE_PCT;
  const steadySince = steady ? (state.steadySince ?? ts) : null;
  const next = Object.freeze({ steadySince, prevThrottle: throttle ?? state.prevThrottle });
  const refine = gear != null && steadySince != null && ts - steadySince >= STEADY_MS;
  return { state: next, ratios: refine ? refineGear(ratios, gear - 1, rpm / speed) : ratios, gear };
}
