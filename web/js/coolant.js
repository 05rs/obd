// Coolant trend analysis: warm-up rate, cold start, thermostat knee, fan cycling, stuck-thermostat and
// fan warnings. Pure: coolantStep() returns a new state, coolantReport() derives text from it.
const SAMPLE_MS = 5000, MAX_SAMPLES = 720;           // one sample per 5 s, one hour of trip
const RATE_WINDOW_MS = 60_000;
const COLD_C = 40, WARM_C = 80, KNEE_MIN_C = 75, HOT_IDLE_C = 95, FAN_LATE_C = 104, STUCK_CLOSED_C = 100;
const KNEE_DIP_C = 1.5, KNEE_FLAT_RATE = 0.15, KNEE_RISE_RATE = 0.6;
const HYST_C = 3, FAN_CYCLE_MIN_C = 4, FAN_RECENT_MS = 180_000, KNEE_RECENT_MS = 180_000;
const STUCK_OPEN_AFTER_S = 720, STUCK_OPEN_MAX_C = 75, COLD_START_DELTA_C = 5, IDLE_RPM = 1200;

export const INITIAL_COOLANT = Object.freeze({
  samples: [], startTemp: null, coldStart: null, closedLoopAt: null, thermostatAt: null, thermostatTs: null,
  max: -Infinity, dir: 1, extremeV: null, extremeTs: null, lastPeak: null, fanCycles: [], prevRunTime: null,
});

const minutes = (ms) => ms / 60_000;

/** °C per minute between the first and last sample inside [now-from, now-to]. */
export function rateOver(samples, now, from = RATE_WINDOW_MS, to = 0) {
  const w = samples.filter(([ts]) => ts >= now - from && ts <= now - to);
  if (w.length < 2) return null;
  const span = w[w.length - 1][0] - w[0][0];
  return span < 20_000 ? null : (w[w.length - 1][1] - w[0][1]) / minutes(span);
}

const stationary = ({ speed, rpm }) => speed === 0 || (speed == null && rpm != null && rpm < IDLE_RPM);

export function coolantStep(state, s) {
  if (s.temp == null) return state;
  if (state.prevRunTime != null && s.runTime != null && s.runTime < state.prevRunTime - 5) state = INITIAL_COOLANT;
  const last = state.samples[state.samples.length - 1];
  let next = { ...state, prevRunTime: s.runTime ?? state.prevRunTime };
  if (next.startTemp == null) {
    const ref = s.ambient ?? s.intake ?? null;
    next = { ...next, startTemp: s.temp, coldStart: ref == null ? null : s.temp - ref <= COLD_START_DELTA_C };
  }
  if (next.closedLoopAt == null && s.fuelStatus === 2) next = { ...next, closedLoopAt: Math.round(s.temp) };
  if (last && s.ts - last[0] < SAMPLE_MS) return next;
  const samples = [...next.samples, [s.ts, s.temp]].slice(-MAX_SAMPLES);
  next = { ...next, samples, max: Math.max(next.max, s.temp) };
  next = detectKnee(next, s);
  return trackExtremes(next, s);
}

function detectKnee(st, s) {
  if (st.thermostatAt != null || s.temp < KNEE_MIN_C) return st;
  const rate = rateOver(st.samples, s.ts), prev = rateOver(st.samples, s.ts, 2 * RATE_WINDOW_MS, RATE_WINDOW_MS);
  const dipped = s.temp <= st.max - KNEE_DIP_C;
  const flattened = rate != null && prev != null && rate <= KNEE_FLAT_RATE && prev >= KNEE_RISE_RATE;
  return dipped || flattened ? { ...st, thermostatAt: Math.round(st.max), thermostatTs: s.ts } : st;
}

/** Peak/trough tracking with hysteresis; a peak ≥ 95 °C followed by a ≥ 4 °C drop is a fan cycle. */
function trackExtremes(st, s) {
  const v = s.temp, ts = s.ts;
  if (st.extremeV == null) return { ...st, extremeV: v, extremeTs: ts };
  if (st.dir >= 0) {
    if (v > st.extremeV) return { ...st, extremeV: v, extremeTs: ts };
    if (st.extremeV - v >= HYST_C) return { ...st, dir: -1, lastPeak: { v: st.extremeV, ts: st.extremeTs }, extremeV: v, extremeTs: ts };
    return st;
  }
  if (v < st.extremeV) return { ...st, extremeV: v, extremeTs: ts };
  if (v - st.extremeV < HYST_C) return st;
  const p = st.lastPeak, cycle = p && p.v >= HOT_IDLE_C && p.v - st.extremeV >= FAN_CYCLE_MIN_C
    ? { peak: Math.round(p.v), peakTs: p.ts, trough: Math.round(st.extremeV), troughTs: st.extremeTs } : null;
  return { ...st, dir: 1, extremeV: v, extremeTs: ts, fanCycles: cycle ? [...st.fanCycles, cycle].slice(-10) : st.fanCycles };
}

function phaseOf(temp, s) {
  if (temp < COLD_C) return "cold";
  if (temp < WARM_C) return "warming";
  if (temp < s.coolantWarn) return "normal";
  return temp < s.coolantWarn + 10 ? "hot" : "overheating";
}

function warningsFor(st, s, rate, still) {
  const out = [], t = Math.round(s.temp);
  if (s.runTime >= STUCK_OPEN_AFTER_S && s.temp < STUCK_OPEN_MAX_C && st.max < WARM_C && rate < 0.3)
    out.push(`Stuck-open thermostat? · ${t} °C after ${Math.round(s.runTime / 60)} min`);
  if (still && s.temp >= FAN_LATE_C && rate > 0.3 && st.fanCycles.length === 0 && st.dir >= 0)
    out.push(`Fan not cutting in · ${t} °C`);
  if (s.temp >= STUCK_CLOSED_C && st.thermostatAt == null && st.startTemp <= 70 && rate > 0.5)
    out.push(`Stuck-closed thermostat? · ${t} °C`);
  return out;
}

/** {phase, sub, warnings, attention, rate, marks} for the tile, SID and sparkline. */
export function coolantReport(st, s) {
  const { temp, ts, settings } = s;
  if (temp == null) return { phase: null, sub: "", warnings: [], attention: false, rate: null, marks: [] };
  const rate = rateOver(st.samples, ts) ?? 0, still = stationary(s), phase = phaseOf(temp, settings);
  const warnings = warningsFor(st, s, rate, still);
  const fanOn = still && st.dir < 0 && st.lastPeak?.v >= HOT_IDLE_C && ts - st.lastPeak.ts < FAN_RECENT_MS;
  const recent = st.fanCycles.slice(-3);
  const kneeRecent = st.thermostatTs != null && ts - st.thermostatTs < KNEE_RECENT_MS;
  const marks = [
    ...(st.thermostatTs ? [{ ts: st.thermostatTs, kind: "thermostat" }] : []),
    ...st.fanCycles.flatMap((c) => [{ ts: c.peakTs, kind: "peak" }, { ts: c.troughTs, kind: "trough" }]),
  ];
  const sub = subFor({ st, phase, rate, warnings, fanOn, recent, still, kneeRecent, temp });
  return { phase, sub, warnings, attention: warnings.length > 0 || fanOn || kneeRecent, rate, marks };
}

function subFor({ st, phase, rate, warnings, fanOn, recent, still, kneeRecent, temp }) {
  if (phase === "hot" || phase === "overheating") return rate > 0.1 ? `rising ${rate.toFixed(1)} °C/min` : rate < -0.1 ? `falling ${(-rate).toFixed(1)} °C/min` : "hot";
  if (warnings.length) return warnings[0].split(" · ")[0];
  if (fanOn) return "fan on (inferred)";
  if (recent.length && still) return `fan cycling ${Math.min(...recent.map((c) => c.trough))}–${Math.max(...recent.map((c) => c.peak))} °C`;
  if (kneeRecent) return `thermostat open ${st.thermostatAt} °C`;
  if (phase === "cold") return st.coldStart === true ? `cold start from ${Math.round(st.startTemp)} °C` : st.coldStart === false ? "warm restart" : "cold";
  if (phase === "warming") return rate > 0.2 ? `+${rate.toFixed(1)} °C/min · ~${Math.max(1, Math.round((WARM_C - temp) / rate))} min` : "warming up";
  return "normal";
}
