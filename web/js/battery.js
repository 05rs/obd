// Battery trip state: resting state of charge (remembered while running), cranking dip, charge state. Pure.
import { chargeState, engineOff, stateOfCharge } from "./derive.js";

const RESTING_MIN_V = 11.0, STABLE_DELTA_V = 0.3, SURFACE_CHARGE_MS = 120_000, CRANK_WINDOW_MS = 10_000;

export const INITIAL_BATTERY = Object.freeze({
  restingV: null, crankV: null, offSince: null, seenRunning: false, wasOff: null, prevOffV: null, offSamples: [],
});

export function batteryStep(state, { ts, volts, rpm }) {
  if (volts == null) return state;
  const off = engineOff(rpm);
  let st = state;
  if (off && st.wasOff === false) st = { ...st, offSince: ts, prevOffV: null };
  if (!off && st.wasOff === true) st = { ...st, crankV: Math.min(...st.offSamples.filter(([t]) => t >= ts - CRANK_WINDOW_MS).map(([, v]) => v), Infinity) };
  if (!off) return { ...st, wasOff: false, seenRunning: true, offSamples: [], crankV: Number.isFinite(st.crankV) ? st.crankV : null };
  const settled = !st.seenRunning || (st.offSince != null && ts - st.offSince >= SURFACE_CHARGE_MS);
  const stable = st.prevOffV == null || Math.abs(volts - st.prevOffV) < STABLE_DELTA_V;
  const restingV = settled && stable && volts >= RESTING_MIN_V ? volts : st.restingV;
  const offSamples = [...st.offSamples, [ts, volts]].filter(([t]) => t >= ts - CRANK_WINDOW_MS);
  return { ...st, wasOff: true, prevOffV: volts, restingV, offSamples };
}

/** {soc, restingV, crankV, charge}; soc comes from the last resting reading, never from running voltage. */
export function batteryReport(st, { volts, rpm }) {
  if (volts == null) return { soc: null, restingV: null, crankV: null, charge: null };
  const charge = chargeState(volts, rpm);
  const soc = st.restingV != null ? stateOfCharge(st.restingV) : null;
  return { soc, restingV: st.restingV, crankV: st.crankV, charge };
}
