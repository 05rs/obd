// Saab "Night Panel" relevance rules and SID (single info line) message priority. Pure.
import { statusFor } from "./settings.js";
import { loadPct } from "./derive.js";

const LOW_FUEL_LIT_PCT = 25;
const HOT_INTAKE_C = 50;
const TRIM_LIT_PCT = 10;
const LOAD_LIT_PCT = 30;
const WEAK_CRANK_V = 9.6;
export const INSTRUMENTS = ["RPM", "COOLANT_TEMP", "BATTERY", "FUEL", "ENGINE_LOAD", "THROTTLE_POS", "INTAKE_TEMP", "TRIM", "POWER", "TORQUE",
  "COOLANT", "CATALYST", "LOAD", "TIMING", "VACUUM", "ECONOMY", "TRIP_AVG", "FUEL_FLOW", "TANK", "RANGE", "INTAKE", "AIRFLOW",
  "SHORT_TRIM", "LONG_TRIM", "LAMBDA", "DISTANCE", "AVG_SPEED"];
const HOT_CATALYST_C = 850, LOW_RANGE_KM = 100;

const bad = (st) => st === "warn" || st === "crit";
const trimOut = (v, pct = TRIM_LIT_PCT) => Math.abs(v.SHORT_FUEL_TRIM_1 ?? 0) > pct || Math.abs(v.LONG_FUEL_TRIM_1 ?? 0) > pct;

/** Which instruments are lit. With nightPanel off every instrument is lit. */
export function litMap(snap, d, s) {
  const v = snap.values;
  if (!s.nightPanel) return Object.freeze(Object.fromEntries(INSTRUMENTS.map((n) => [n, true])));
  const busy = !d.off && d.idle.kind !== "idle" && (loadPct(v) ?? 0) > LOAD_LIT_PCT;
  const coolant = d.warming || bad(statusFor("COOLANT_TEMP", v.COOLANT_TEMP, s)) || Boolean(d.coolant?.attention);
  const battery = d.off || bad(d.charge?.status) || (d.battery?.crankV != null && d.battery.crankV < WEAK_CRANK_V);
  const fuel = v.FUEL_LEVEL != null && (v.FUEL_LEVEL < LOW_FUEL_LIT_PCT || bad(statusFor("FUEL_LEVEL", v.FUEL_LEVEL, s)));
  const intake = (v.INTAKE_TEMP ?? 0) >= HOT_INTAKE_C, trim = trimOut(v), moving = (v.SPEED ?? 0) > 5;
  return Object.freeze({
    RPM: true, ENGINE_LOAD: true, THROTTLE_POS: true, LOAD: true,
    COOLANT_TEMP: coolant, COOLANT: coolant, BATTERY: battery, FUEL: fuel, TANK: fuel,
    INTAKE_TEMP: intake, INTAKE: intake, TRIM: trim, SHORT_TRIM: trim, LONG_TRIM: trim,
    POWER: busy, TORQUE: busy,
    CATALYST: (v.CATALYST_TEMP_B1S1 ?? 0) >= HOT_CATALYST_C,
    TIMING: false, LAMBDA: false, AIRFLOW: false, FUEL_FLOW: false, TRIP_AVG: false, DISTANCE: false, AVG_SPEED: false,
    VACUUM: d.idle?.kind === "idle" && v.INTAKE_PRESSURE != null && v.BAROMETRIC_PRESSURE != null && v.BAROMETRIC_PRESSURE - v.INTAKE_PRESSURE < 45,
    ECONOMY: moving,
    RANGE: d.trip?.rangeKm != null && d.trip.rangeKm < LOW_RANGE_KM,
  });
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const signed = (x) => `${x > 0 ? "+" : ""}${Math.round(x)}`;
const r0 = (x) => Math.round(x);

/** Messages in priority order; the first one is shown, the rest are reachable by tapping the SID. */
export function sidMessages(snap, d, s) {
  const v = snap.values, out = [];
  if (snap.mil) out.push(`Check engine · ${plural(snap.dtcCount ?? 0, "code")}`);
  const cool = statusFor("COOLANT_TEMP", v.COOLANT_TEMP, s);
  if (bad(cool)) out.push(`Coolant ${cool === "crit" ? "overheating" : "hot"} · ${r0(v.COOLANT_TEMP)} °C`);
  out.push(...(d.coolant?.warnings ?? []));
  if (d.charge && !d.off && bad(d.charge.status)) {
    const volts = (v.CONTROL_MODULE_VOLTAGE ?? v.ELM_VOLTAGE).toFixed(1);
    out.push(`${{ none: "Not charging", weak: "Weak charge", over: "Overcharging" }[d.charge.kind]} · ${volts} V`);
  }
  if (d.battery?.crankV != null && d.battery.crankV < WEAK_CRANK_V) out.push(`Weak crank · ${d.battery.crankV.toFixed(1)} V`);
  if (trimOut(v)) {
    const lt = Math.abs(v.LONG_FUEL_TRIM_1 ?? 0) > TRIM_LIT_PCT;
    out.push(`Fuel trim · ${lt ? "LT" : "ST"} ${signed(lt ? v.LONG_FUEL_TRIM_1 : v.SHORT_FUEL_TRIM_1)} %`);
  }
  if (v.FUEL_LEVEL != null && v.FUEL_LEVEL < 10) out.push(`Low fuel · ${r0(v.FUEL_LEVEL)} %`);
  if (d.warming && !d.off) out.push(`Warming up · ${r0(v.COOLANT_TEMP)} °C`);
  if (d.off) out.push(d.charge ? `Engine off · battery ${r0(d.battery?.soc ?? d.charge.soc)} %` : "Engine off");
  else if (d.idle.kind === "idle") {
    const run = v.RUN_TIME != null ? ` · run ${Math.floor(v.RUN_TIME / 60)} min` : "";
    out.push(`Idle · ${d.idle.steady ? "steady" : `hunting ±${r0(d.idle.spread / 2)}`} ${r0(v.RPM)} rpm${run}`);
  } else {
    const parts = [];
    if (loadPct(v) != null) parts.push(`Load ${r0(loadPct(v))} %`);
    if (d.powerHp != null) parts.push(`${r0(d.powerHp)} hp est`);
    if (v.INTAKE_TEMP != null) parts.push(`IAT ${r0(v.INTAKE_TEMP)} °C`);
    out.push(parts.length ? parts.join(" · ") : "Driving");
  }
  if (d.battery?.crankV != null && d.battery.crankV >= WEAK_CRANK_V) out.push(`Crank dip ${d.battery.crankV.toFixed(1)} V · battery ok`);
  return Object.freeze(out);
}
