// Trip log rows (schema 2). One JSON object per line; every row has k (kind), t (epoch ms) and m (ms since trip start,
// monotonic). Pure builders: no clock, no DOM, no storage.
export const SCHEMA = 2;
export const TRIP_NAME_RE = /^trip-\d{8}-\d{4}(-\d+)?\.jsonl\.gz$/;
export const GAP_MS = 2000, DERIVED_EVERY_MS = 1000, SHORT_TRIP_MS = 60_000, RESTART_BACK_S = 5, MAX_INDEX_ALERTS = 60;

const two = (n) => String(n).padStart(2, "0");
/** trip-YYYYMMDD-HHMM in local time, with an optional restart suffix. */
export function tripName(startMs, suffix = null) {
  const d = new Date(startMs);
  const base = `trip-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
  return suffix ? `${base}-${suffix}` : base;
}

/** Same rule as trip.js and coolant.js: the ECU run-time counter jumped back, so the engine was restarted. */
export const isRestart = (prevRunTime, runTime) => prevRunTime != null && runTime != null && runTime < prevRunTime - RESTART_BACK_S;

const row = (k, t, m, data) => ({ k, t, m, ...data });
export const hdrRow = (t, info) => row("hdr", t, 0, { schema: SCHEMA, ...info });
/** Raw PID values that arrived this poll cycle; null when nothing arrived. */
export const vRow = (t, m, fresh, cycleMs) => (fresh && Object.keys(fresh).length ? row("v", t, m, { v: fresh, c: cycleMs }) : null);
export const dRow = (t, m, ctx) => row("d", t, m, pickDerived(ctx));
export const eRow = (t, m, kind, data = {}) => row("e", t, m, { e: kind, ...data });
export const endRow = (t, m, summary) => row("end", t, m, summary);
export const fillRow = (t, m, fill) => row("fill", t, m, fill);
export const labelRow = (ref, v) => ({ k: "lbl", ref, v });

const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

/** GPS fix plus what the drive view made of it (matched way, resolved limit). */
export function gRow(t, m, fix, { wayId = null, limit = null } = {}) {
  return row("g", t, m, { lat: fix.lat, lon: fix.lon, spd: r1(fix.speedKmh), hdg: fix.heading == null ? null : Math.round(fix.heading),
    acc: fix.accuracyM == null ? null : Math.round(fix.accuracyM), way: wayId, lim: limit?.kmh ?? null, limSrc: limit?.source ?? null });
}

/** The derived values worth comparing against a replay, from the dashboard's update context. */
export function pickDerived(ctx) {
  const air = ctx.air ?? {}, trip = ctx.trip ?? {}, d = ctx.d ?? {};
  return {
    gear: ctx.gear ?? null, air: r2(air.airflowGs), flow: r3(air.fuelLh), kmpl: r2(air.kmpl), vac: r1(air.vacuum),
    km: r3(trip.distanceKm), L: r3(trip.fuelL), idlePct: r1(trip.idlePct), accel: r3(trip.accelG), avgKmh: r1(trip.avgSpeedKmh), tripKmpl: r2(trip.tripAvgKmpl),
    charge: d.charge?.kind ?? null, idle: d.idle?.kind ?? null, range: ctx.rangeKm == null ? null : Math.round(ctx.rangeKm), rangeBasis: ctx.rangeBasis ?? null,
  };
}

/** Index record shown in the Trips sheet; `open` while recording. */
export function indexRecord(id, name, startT, info) {
  return { id, name, start: startT, end: null, schema: SCHEMA, app: info.app ?? null, km: 0, fuelL: 0, kmpl: null, maxSpeed: 0, rows: 0, bytes: 0,
    short: true, open: true, exported: false, bridged: false, pulled: false, alerts: [] };
}
