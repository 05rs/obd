// Trip accumulators: distance, fuel used, moving/idle time, acceleration, 0–100 km/h. Immutable state. Pure.
const MAX_DT_MS = 5000, MOVING_KMH = 2, IDLE_RPM = 1200, ENGINE_ON_RPM = 400;
const ACCEL_TAU_MS = 1000, IDLE_FLOW_ALPHA = 0.1, G = 9.81;
const RUN_START_KMH = 3, RUN_END_KMH = 100, RUN_DIP_KMH = 2, RUN_MAX_S = 30;
const MIN_DIST_FOR_AVG_KM = 0.5, MIN_MOVING_MS = 10_000;

export const INITIAL_TRIP = Object.freeze({
  startTs: null, lastTs: null, lastSpeed: null, distanceKm: 0, fuelL: 0, movingMs: 0, idleMs: 0, totalMs: 0,
  idleFlowLh: null, accelG: 0, runStart: null, best100s: null, prevRunTime: null,
});

export function tripStep(state, s) {
  let st = state;
  if (st.prevRunTime != null && s.runTime != null && s.runTime < st.prevRunTime - 5) st = INITIAL_TRIP;
  st = { ...st, prevRunTime: s.runTime ?? st.prevRunTime };
  if (st.startTs == null) {
    return { ...st, startTs: s.ts, lastTs: s.ts, lastSpeed: s.speed ?? null, runStart: s.speed != null && s.speed < RUN_START_KMH ? s.ts : null };
  }
  const realDt = Math.max(0, s.ts - st.lastTs), dt = Math.min(MAX_DT_MS, realDt), h = dt / 3.6e6;
  const moving = s.speed > MOVING_KMH;
  const idle = s.speed != null && !moving && s.rpm != null && s.rpm >= ENGINE_ON_RPM && s.rpm < IDLE_RPM;
  const both = s.speed != null && st.lastSpeed != null;
  const alpha = Math.min(1, dt / ACCEL_TAU_MS);
  const a = both && realDt > 0 && realDt <= MAX_DT_MS ? (s.speed - st.lastSpeed) / 3.6 / (realDt / 1000) / G : null;
  return {
    ...st,
    ...zeroToHundred(st, s),
    lastTs: s.ts, lastSpeed: s.speed ?? st.lastSpeed,
    distanceKm: st.distanceKm + (both ? ((s.speed + st.lastSpeed) / 2) * h : 0),
    fuelL: st.fuelL + (s.fuelFlowLh != null ? s.fuelFlowLh * h : 0),
    totalMs: st.totalMs + dt, movingMs: st.movingMs + (moving ? dt : 0), idleMs: st.idleMs + (idle ? dt : 0),
    idleFlowLh: idle && s.fuelFlowLh != null ? (st.idleFlowLh == null ? s.fuelFlowLh : st.idleFlowLh + IDLE_FLOW_ALPHA * (s.fuelFlowLh - st.idleFlowLh)) : st.idleFlowLh,
    accelG: a == null ? st.accelG : st.accelG + alpha * (a - st.accelG),
  };
}

/** Arm at standstill, cancel on any speed dip, record when 100 km/h is reached. */
function zeroToHundred(st, s) {
  if (s.speed == null) return {};
  if (s.speed < RUN_START_KMH) return { runStart: s.ts };
  if (st.runStart == null) return {};
  if (st.lastSpeed != null && s.speed < st.lastSpeed - RUN_DIP_KMH) return { runStart: null };
  const t = (s.ts - st.runStart) / 1000;
  if (t > RUN_MAX_S) return { runStart: null };
  if (s.speed < RUN_END_KMH) return {};
  return { runStart: null, best100s: st.best100s == null ? t : Math.min(st.best100s, t) };
}

export function tripReport(st, now) {
  return Object.freeze({
    distanceKm: st.distanceKm,
    fuelL: st.fuelL,
    avgSpeedKmh: st.movingMs >= MIN_MOVING_MS ? st.distanceKm / (st.movingMs / 3.6e6) : null,
    idlePct: st.totalMs > 0 ? (st.idleMs / st.totalMs) * 100 : null,
    tripAvgL100: st.distanceKm >= MIN_DIST_FOR_AVG_KM ? (st.fuelL / st.distanceKm) * 100 : null,
    tripAvgKmpl: st.distanceKm >= MIN_DIST_FOR_AVG_KM && st.fuelL > 0 ? st.distanceKm / st.fuelL : null,
    idleFlowLh: st.idleFlowLh,
    accelG: st.accelG,
    best100s: st.best100s,
    elapsedMs: st.startTs == null ? 0 : now - st.startTs,
  });
}
