// Airflow, fuel flow, economy, power and manifold vacuum estimated from standard PIDs (no MAF on this car). Pure.
const R_AIR = 287.05;            // J/(kg·K)
const KELVIN = 273.15;
const STOICH_AFR = 14.7;
const FUEL_DENSITY_G_PER_L = 745; // petrol
const HP_PER_G_S = 1.32;         // rule of thumb for petrol engines: ~1.32 hp per g/s of air
const W_PER_HP = 745.7;
const MIN_ECONOMY_KMH = 5;
const MIN_TORQUE_RPM = 300;

/** Volumetric efficiency falls with manifold vacuum (throttled flow); scaled from the user's wide-open value. */
export function effectiveVe(ve, map, baro) {
  if (map == null || !baro) return ve;
  return ve * Math.max(0.6, Math.min(1.05, 0.55 + 0.5 * (map / baro)));
}

/** Speed-density mass airflow in g/s: MAP (kPa), intake temp (°C), displacement (L), volumetric efficiency 0–1. */
export function estimateAirflow({ map, iat, rpm, disp, ve, baro = null }) {
  if (map == null || iat == null || rpm == null || !disp || !ve) return null;
  const kgPerIntake = (map * 1000 * (disp / 1000)) / (R_AIR * (iat + KELVIN)) * effectiveVe(ve, map, baro);
  return kgPerIntake * (rpm / 120) * 1000;
}

/** Fuel flow in L/h; `cal` is the calibration factor that matches the estimate to the car. */
export const fuelFlowLh = (airflowGs, lambda = 1, cal = 1) =>
  airflowGs == null ? null : (airflowGs / (STOICH_AFR * (lambda || 1))) * 3600 / FUEL_DENSITY_G_PER_L * (cal || 1);

export const economyKmpl = (flowLh, speedKmh) =>
  flowLh == null || !flowLh || speedKmh == null || speedKmh < MIN_ECONOMY_KMH ? null : speedKmh / flowLh;

export const economyL100 = (flowLh, speedKmh) =>
  flowLh == null || speedKmh == null || speedKmh < MIN_ECONOMY_KMH ? null : (flowLh / speedKmh) * 100;

export const powerHp = (airflowGs) => (airflowGs == null ? null : airflowGs * HP_PER_G_S);

export const torqueNm = (hp, rpm) =>
  hp == null || rpm == null || rpm < MIN_TORQUE_RPM ? null : (hp * W_PER_HP) / ((rpm * 2 * Math.PI) / 60);

export const boostBar = (map, baro) => (map == null || baro == null ? null : (map - baro) / 100);

/** Manifold vacuum in kPa (barometric minus intake pressure), floored at 0. */
export const vacuumKpa = (map, baro) => (map == null || baro == null ? null : Math.max(0, baro - map));

/** Airflow-based estimates from MAP, intake temperature, rpm and lambda: {airflowGs, fuelLh, economy, kmpl, hp, nm, vacuum}. */
export function airflowBundle(v, s) {
  const airflowGs = estimateAirflow({ map: v.INTAKE_PRESSURE, iat: v.INTAKE_TEMP, rpm: v.RPM, disp: s.displacementL, ve: s.volumetricEff, baro: v.BAROMETRIC_PRESSURE });
  const fuelLh = fuelFlowLh(airflowGs, v.COMMANDED_EQUIV_RATIO ?? 1, s.fuelCal);
  const hp = powerHp(airflowGs);
  return { airflowGs, fuelLh, economy: economyL100(fuelLh, v.SPEED), kmpl: economyKmpl(fuelLh, v.SPEED), hp, nm: torqueNm(hp, v.RPM), vacuum: vacuumKpa(v.INTAKE_PRESSURE, v.BAROMETRIC_PRESSURE) };
}
