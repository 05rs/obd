// Grid layout: four columns of five slots. A slot lists candidate tiles; the first one the car supports wins.
const peakHp = (s) => (s.peakTorqueNm * s.redline / 9549) * 1.341;
const econUnit = (s) => (s.economyUnit === "kmpl" ? "km/L" : "L/100km");
const econHi = (s) => (s.economyUnit === "kmpl" ? 30 : 20);

export const COLUMNS = Object.freeze([
  { title: "Engine", slots: [
    [{ key: "COOLANT", label: "Coolant", unit: "°C", digits: 0, bar: { kind: "marker", lo: 40, hi: 130, marker: (s) => s.coolantWarn } }],
    [{ key: "OIL", label: "Oil", unit: "°C", digits: 0, requires: "OIL_TEMP", bar: { kind: "marker", lo: 40, hi: 160, marker: 130 } },
     { key: "CATALYST", label: "Catalyst", unit: "°C", digits: 0, requires: "CATALYST_TEMP_B1S1", bar: { kind: "marker", lo: 0, hi: 1000, marker: 850 } }],
    [{ key: "LOAD", label: "Load", unit: "%", digits: 0, bar: { kind: "plain", lo: 0, hi: 100 } }],   // absolute load (PID 43) when the car has it
    [{ key: "TIMING", label: "Timing", unit: "° BTDC", digits: 0, bar: { kind: "centred", lo: -20, hi: 50, centre: 0 } }],
    [{ key: "VACUUM", label: "Vacuum", unit: "kPa", digits: 0, derived: true, bar: { kind: "marker", lo: 0, hi: 100, marker: 55 } }],
  ] },
  { title: "Fuel", slots: [
    [{ key: "ECONOMY", label: "Economy now", unit: econUnit, digits: 1, derived: true, bar: { kind: "plain", lo: 0, hi: econHi } }],
    [{ key: "TRIP_AVG", label: "Trip average", unit: econUnit, digits: 1, derived: true, bar: { kind: "plain", lo: 0, hi: econHi } }],
    [{ key: "FUEL_FLOW", label: "Fuel flow", unit: "L/h", digits: 1, derived: true, bar: { kind: "plain", lo: 0, hi: 30 } }],
    [{ key: "TANK", label: "Tank", unit: "L", digits: 0, bar: { kind: "plain", lo: 0, hi: (s) => s.tankL } }],
    [{ key: "RANGE", label: "Range", unit: "km", digits: 0, derived: true, bar: { kind: "plain", lo: 0, hi: 800 } }],
  ] },
  { title: "Air and mixture", slots: [
    [{ key: "INTAKE", label: "Intake air", unit: "°C", digits: 0, bar: { kind: "plain", lo: -10, hi: 80 } }],
    [{ key: "AIRFLOW", label: "Airflow", unit: "g/s", digits: 1, derived: true, bar: { kind: "plain", lo: 0, hi: 100 } }],
    [{ key: "SHORT_TRIM", label: "Short trim", unit: "%", digits: 1, bar: { kind: "centred", lo: -25, hi: 25, centre: 0 } }],
    [{ key: "LONG_TRIM", label: "Long trim", unit: "%", digits: 1, bar: { kind: "centred", lo: -25, hi: 25, centre: 0 } }],
    [{ key: "LAMBDA", label: "Lambda", unit: "", digits: 2, bar: { kind: "centred", lo: 0.8, hi: 1.2, centre: 1 } }],
  ] },
  { title: "Power and trip", slots: [
    [{ key: "BATTERY", label: "Battery", unit: "V", digits: 1, bar: { kind: "marker", lo: 10, hi: 16, marker: 13.2 } }],
    [{ key: "POWER", label: "Power", unit: "hp", digits: 0, derived: true, bar: { kind: "plain", lo: 0, hi: peakHp } }],
    [{ key: "TORQUE", label: "Torque", unit: "Nm", digits: 0, derived: true, bar: { kind: "plain", lo: 0, hi: (s) => s.peakTorqueNm } }],
    [{ key: "DISTANCE", label: "Distance", unit: "km", digits: 1, derived: true }],
    [{ key: "AVG_SPEED", label: "Average speed", unit: "km/h", digits: 0, derived: true }],
  ] },
]);

/** Tiles kept in portrait (2 × 5). */
export const PORTRAIT_KEYS = Object.freeze(["COOLANT", "BATTERY", "TANK", "ECONOMY", "TRIP_AVG", "RANGE", "INTAKE", "SHORT_TRIM", "LONG_TRIM", "POWER"]);

export const resolveSlot = (slot, names) => slot.find((t) => !t.requires || names.has(t.requires)) ?? slot[0];

export const CLUSTER_TILES = Object.freeze([
  { key: "THROTTLE", label: "Throttle", unit: "%", digits: 0, bar: { kind: "plain", lo: 0, hi: 100 } },
  { key: "PEDAL", label: "Pedal", unit: "%", digits: 0, bar: { kind: "plain", lo: 0, hi: 100 } },
  { key: "ACCEL", label: "Acceleration", unit: "g", digits: 2, derived: true, bar: { kind: "centred", lo: -0.5, hi: 0.5, centre: 0 } },
  { key: "BEST100", label: "0–100 km/h best", unit: "s", digits: 1, derived: true },
]);
