// Footer message: the single most important thing to say, with the tile that owns it. Pure.
import { statusFor } from "./settings.js";
import { vacuumKpa } from "./airflow.js";
import { loadPct } from "./derive.js";

const TRIM_LIMIT_PCT = 10, LOW_FUEL_PCT = 10, WEAK_CRANK_V = 9.6, WARM_C = 70;
export const LOW_IDLE_VACUUM_KPA = 45, LOW_IDLE_VACUUM_LOADED_KPA = 32, ACCESSORY_LOAD_PCT = 28, VACUUM_PERSIST_MS = 30_000;
/** Idle vacuum threshold: the AC compressor or a charging alternator opens the throttle and lowers vacuum by 10–15 kPa. */
export const idleVacuumThreshold = (loadPct) => ((loadPct ?? 0) > ACCESSORY_LOAD_PCT ? LOW_IDLE_VACUUM_LOADED_KPA : LOW_IDLE_VACUUM_KPA);
const bad = (st) => st === "warn" || st === "crit";
const msg = (level, title, body, tile) => Object.freeze({ level, title, body, tile });
const r0 = (x) => Math.round(x);
const signed = (x) => `${x > 0 ? "+" : ""}${r0(x)}`;

export function footerMessage(snap, d, s) {
  const v = snap.values;
  if (snap.mil) {
    const n = snap.dtcCount ?? 0;
    return msg("warn", "Check engine", `${n} stored code${n === 1 ? "" : "s"}. Open Codes to read them.`, null);
  }
  const cool = statusFor("COOLANT_TEMP", v.COOLANT_TEMP, s);
  if (bad(cool)) {
    const action = cool === "crit" ? "Stop as soon as it is safe and let it cool." : "Ease off and stop when safe.";
    return msg("crit", "Engine hot", `Coolant ${r0(v.COOLANT_TEMP)} °C, above the ${s.coolantWarn} °C limit. ${action}`, "COOLANT");
  }
  const volts = v.CONTROL_MODULE_VOLTAGE ?? v.ELM_VOLTAGE;
  if (d.charge && !d.off && bad(d.charge.status)) return chargeMessage(d.charge.kind, volts);
  if (d.battery?.crankV != null && d.battery.crankV < WEAK_CRANK_V)
    return msg("warn", "Weak battery", `Voltage dipped to ${d.battery.crankV.toFixed(1)} V while cranking.`, "BATTERY");
  const warning = d.coolant?.warnings?.[0];
  if (warning) { const [title, ...rest] = warning.split(" · "); return msg("warn", title, rest.join(" · "), "COOLANT"); }
  if (Math.abs(v.LONG_FUEL_TRIM_1 ?? 0) > TRIM_LIMIT_PCT)
    return msg("warn", "Fuel trim", `Long-term trim ${signed(v.LONG_FUEL_TRIM_1)} %. Possible vacuum leak, injector or sensor fault.`, "LONG_TRIM");
  if (Math.abs(v.SHORT_FUEL_TRIM_1 ?? 0) > TRIM_LIMIT_PCT)
    return msg("warn", "Fuel trim", `Short-term trim ${signed(v.SHORT_FUEL_TRIM_1)} %. Mixture is being corrected hard.`, "SHORT_TRIM");
  const vac = vacuumKpa(v.INTAKE_PRESSURE, v.BAROMETRIC_PRESSURE);
  const vacLow = d.idle?.kind === "idle" && vac != null && vac < idleVacuumThreshold(loadPct(v)) && (v.COOLANT_TEMP ?? 0) >= WARM_C;
  if (vacLow && (d.vacuum?.lowForMs ?? 0) >= VACUUM_PERSIST_MS) {
    const loaded = (loadPct(v) ?? 0) > ACCESSORY_LOAD_PCT;
    return msg("warn", "Low idle vacuum", `${r0(vac)} kPa at a warm idle for ${Math.round(d.vacuum.lowForMs / 1000)} s${loaded ? " even allowing for AC/alternator load" : ", normal is 55 to 70"}. Possible intake or vacuum-hose leak.`, "VACUUM");
  }
  if (v.FUEL_LEVEL != null && v.FUEL_LEVEL < LOW_FUEL_PCT)
    return msg("warn", "Low fuel", `${r0(v.FUEL_LEVEL)} % left, about ${((v.FUEL_LEVEL / 100) * s.tankL).toFixed(1)} L.`, "TANK");
  if (d.off) {
    const soc = d.battery?.soc ?? d.charge?.soc;
    return msg("info", "Engine off", soc == null ? "Ignition on." : `Ignition on, battery ${r0(soc)} %.`, "BATTERY");
  }
  if (d.warming) return msg("info", "Warming up", `Coolant ${r0(v.COOLANT_TEMP)} °C.`, "COOLANT");
  return msg("ok", "All systems normal", "", null);
}

function chargeMessage(kind, volts) {
  const vText = volts == null ? "" : `${volts.toFixed(1)} V`;
  if (kind === "none") return msg("crit", "Not charging", `Battery ${vText} with the engine running. Check the alternator and belt.`, "BATTERY");
  if (kind === "over") return msg("crit", "Overcharging", `Battery ${vText}. Voltage regulator fault?`, "BATTERY");
  return msg("warn", "Weak charging", `Battery ${vText} with the engine running.`, "BATTERY");
}
