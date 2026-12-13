// Gear estimation from the rpm/speed ratio: learns ratio clusters while cruising, ranks them, matches the current ratio. Pure.
const MIN_SPEED_KMH = 15, MIN_RPM = 1200, TOLERANCE = 0.06, STEADY_THROTTLE_PCT = 5;
const MIN_SAMPLES = 5, MIN_GEARS = 3, MAX_CLUSTERS = 8;

export const INITIAL_GEAR = Object.freeze({ clusters: [], prevThrottle: null });

export function gearStep(st, { rpm, speed, throttle }) {
  if (rpm == null || speed == null) return st;
  const steady = throttle == null || st.prevThrottle == null || Math.abs(throttle - st.prevThrottle) < STEADY_THROTTLE_PCT;
  const next = { ...st, prevThrottle: throttle ?? st.prevThrottle };
  if (!steady || speed < MIN_SPEED_KMH || rpm < MIN_RPM) return next;
  const ratio = rpm / speed;
  const i = nearest(st.clusters, ratio);
  if (i >= 0) {
    const c = st.clusters[i];
    const merged = { ratio: c.ratio + (ratio - c.ratio) / (c.n + 1), n: c.n + 1 };
    return { ...next, clusters: st.clusters.map((x, k) => (k === i ? merged : x)) };
  }
  if (st.clusters.length >= MAX_CLUSTERS) return next;
  return { ...next, clusters: [...st.clusters, { ratio, n: 1 }] };
}

/** 1-based gear, or null when unknown. Highest ratio = first gear. */
export function gearFor(st, rpm, speed) {
  if (rpm == null || speed == null || speed < MIN_SPEED_KMH) return null;
  const confirmed = st.clusters.filter((c) => c.n >= MIN_SAMPLES).sort((a, b) => b.ratio - a.ratio);
  if (confirmed.length < MIN_GEARS) return null;
  const i = nearest(confirmed, rpm / speed);
  return i < 0 ? null : i + 1;
}

/** Index of the cluster closest to `ratio` within tolerance, or -1. */
function nearest(clusters, ratio) {
  let best = -1, bestErr = TOLERANCE;
  clusters.forEach((c, i) => { const err = Math.abs(ratio - c.ratio) / c.ratio; if (err <= bestErr) { best = i; bestErr = err; } });
  return best;
}
