// Mode-01 PID table, decoders, support discovery and diagnostics.
// Port of obd_live/pidtable.py, discovery.py, diag.py (validated against the real car).

export const ERROR_MARKERS = ["NO DATA", "SEARCHING", "UNABLE", "ERROR", "?", "STOPPED", "BUS", "CAN"];
const HEX_TOKEN = /^(?:[0-9A-Fa-f]{2})+$/;

const pct = (b) => (b[0] * 100) / 255;
const trim = (b) => ((b[0] - 128) * 100) / 128;
const temp = (b) => b[0] - 40;
const word = (b) => b[0] * 256 + b[1];
const catTemp = (b) => word(b) / 10 - 40;
const o2 = (b) => b[0] / 200;

// [pid, name, label, unit, nbytes, fn, lo, hi, fast]
const ROWS = [
  ["03", "FUEL_STATUS", "Fuel system", "", 2, (b) => b[0], 0, 32, false],
  ["04", "ENGINE_LOAD", "Calculated load", "%", 1, pct, 0, 100, false],
  ["05", "COOLANT_TEMP", "Coolant", "°C", 1, temp, -40, 130, false],
  ["06", "SHORT_FUEL_TRIM_1", "Short fuel trim", "%", 1, trim, -25, 25, false],
  ["07", "LONG_FUEL_TRIM_1", "Long fuel trim", "%", 1, trim, -25, 25, false],
  ["08", "SHORT_FUEL_TRIM_2", "Short fuel trim B2", "%", 1, trim, -25, 25, false],
  ["09", "LONG_FUEL_TRIM_2", "Long fuel trim B2", "%", 1, trim, -25, 25, false],
  ["0A", "FUEL_PRESSURE", "Fuel pressure", "kPa", 1, (b) => b[0] * 3, 0, 765, false],
  ["0B", "INTAKE_PRESSURE", "Intake pressure", "kPa", 1, (b) => b[0], 0, 255, true],
  ["0C", "RPM", "RPM", "rpm", 2, (b) => word(b) / 4, 0, 8000, true],
  ["0D", "SPEED", "Speed", "km/h", 1, (b) => b[0], 0, 255, true],
  ["0E", "TIMING_ADVANCE", "Timing advance", "°", 1, (b) => b[0] / 2 - 64, -64, 64, false],
  ["0F", "INTAKE_TEMP", "Intake air", "°C", 1, temp, -40, 130, false],
  ["10", "MAF", "Mass air flow", "g/s", 2, (b) => word(b) / 100, 0, 655, true],
  ["11", "THROTTLE_POS", "Throttle", "%", 1, pct, 0, 100, true],
  ["14", "O2_B1S1", "O2 B1S1", "V", 2, o2, 0, 1.275, false],
  ["15", "O2_B1S2", "O2 B1S2", "V", 2, o2, 0, 1.275, false],
  ["16", "O2_B1S3", "O2 B1S3", "V", 2, o2, 0, 1.275, false],
  ["17", "O2_B1S4", "O2 B1S4", "V", 2, o2, 0, 1.275, false],
  ["18", "O2_B2S1", "O2 B2S1", "V", 2, o2, 0, 1.275, false],
  ["19", "O2_B2S2", "O2 B2S2", "V", 2, o2, 0, 1.275, false],
  ["1A", "O2_B2S3", "O2 B2S3", "V", 2, o2, 0, 1.275, false],
  ["1B", "O2_B2S4", "O2 B2S4", "V", 2, o2, 0, 1.275, false],
  ["1C", "OBD_STANDARD", "OBD standard", "", 1, (b) => b[0], 0, 255, false],
  ["1F", "RUN_TIME", "Run time", "s", 2, word, 0, 65535, false],
  ["21", "DISTANCE_W_MIL", "Distance with MIL", "km", 2, word, 0, 65535, false],
  ["22", "FUEL_RAIL_PRESSURE_VAC", "Fuel rail (vac)", "kPa", 2, (b) => word(b) * 0.079, 0, 5178, false],
  ["23", "FUEL_RAIL_PRESSURE_DIRECT", "Fuel rail", "kPa", 2, (b) => word(b) * 10, 0, 655350, false],
  ["2C", "COMMANDED_EGR", "EGR", "%", 1, pct, 0, 100, false],
  ["2D", "EGR_ERROR", "EGR error", "%", 1, trim, -100, 100, false],
  ["2E", "EVAPORATIVE_PURGE", "Evap purge", "%", 1, pct, 0, 100, false],
  ["2F", "FUEL_LEVEL", "Fuel level", "%", 1, pct, 0, 100, false],
  ["30", "WARMUPS_SINCE_DTC_CLEAR", "Warm-ups since clear", "", 1, (b) => b[0], 0, 255, false],
  ["31", "DISTANCE_SINCE_DTC_CLEAR", "Distance since clear", "km", 2, word, 0, 65535, false],
  ["32", "EVAP_VAPOR_PRESSURE", "Evap vapor pressure", "Pa", 2, (b) => (((b[0] << 8) | b[1]) - (b[0] & 0x80 ? 65536 : 0)) / 4, -8192, 8192, false],
  ["33", "BAROMETRIC_PRESSURE", "Barometric", "kPa", 1, (b) => b[0], 0, 255, false],
  ["3C", "CATALYST_TEMP_B1S1", "Catalyst B1S1", "°C", 2, catTemp, -40, 1200, false],
  ["3D", "CATALYST_TEMP_B2S1", "Catalyst B2S1", "°C", 2, catTemp, -40, 1200, false],
  ["3E", "CATALYST_TEMP_B1S2", "Catalyst B1S2", "°C", 2, catTemp, -40, 1200, false],
  ["3F", "CATALYST_TEMP_B2S2", "Catalyst B2S2", "°C", 2, catTemp, -40, 1200, false],
  ["42", "CONTROL_MODULE_VOLTAGE", "Battery", "V", 2, (b) => word(b) / 1000, 8, 16, true],
  ["43", "ABSOLUTE_LOAD", "Absolute load", "%", 2, (b) => (word(b) * 100) / 255, 0, 100, true],
  ["44", "COMMANDED_EQUIV_RATIO", "Lambda", "λ", 2, (b) => word(b) / 32768, 0.5, 1.5, false],
  ["45", "RELATIVE_THROTTLE_POS", "Relative throttle", "%", 1, pct, 0, 100, false],
  ["46", "AMBIENT_AIR_TEMP", "Ambient", "°C", 1, temp, -40, 60, false],
  ["47", "THROTTLE_POS_B", "Throttle B", "%", 1, pct, 0, 100, false],
  ["49", "ACCELERATOR_POS_D", "Accelerator", "%", 1, pct, 0, 100, true],
  ["4A", "ACCELERATOR_POS_E", "Accelerator E", "%", 1, pct, 0, 100, false],
  ["4C", "THROTTLE_ACTUATOR", "Throttle actuator", "%", 1, pct, 0, 100, false],
  ["4D", "RUN_TIME_MIL", "Time with MIL", "min", 2, word, 0, 65535, false],
  ["4E", "TIME_SINCE_DTC_CLEARED", "Time since clear", "min", 2, word, 0, 65535, false],
  ["52", "ETHANOL_PERCENT", "Ethanol", "%", 1, pct, 0, 100, false],
  ["5A", "RELATIVE_ACCEL_POS", "Relative accelerator", "%", 1, pct, 0, 100, false],
  ["5B", "HYBRID_BATTERY_REMAINING", "Hybrid battery", "%", 1, pct, 0, 100, false],
  ["5C", "OIL_TEMP", "Oil", "°C", 1, temp, -40, 210, false],
  ["5D", "FUEL_INJECT_TIMING", "Injection timing", "°", 2, (b) => word(b) / 128 - 210, -210, 302, false],
  ["5E", "FUEL_RATE", "Fuel rate", "L/h", 2, (b) => word(b) / 20, 0, 3277, false],
  ["61", "DEMAND_ENGINE_TORQUE", "Demand torque", "%", 1, (b) => b[0] - 125, -125, 130, false],
  ["62", "ACTUAL_ENGINE_TORQUE", "Actual torque", "%", 1, (b) => b[0] - 125, -125, 130, true],
  ["63", "REFERENCE_TORQUE", "Reference torque", "Nm", 2, word, 0, 65535, false],
];

export const PID_SPECS = Object.freeze(
  ROWS.map(([pid, name, label, unit, nbytes, fn, lo, hi, fast]) =>
    Object.freeze({ pid, name, label, unit, nbytes, fn, lo, hi, fast }))
);
export const SPEC_BY_PID = Object.freeze(Object.fromEntries(PID_SPECS.map((s) => [s.pid, s])));
export const SPEC_BY_NAME = Object.freeze(Object.fromEntries(PID_SPECS.map((s) => [s.name, s])));

export const FUEL_STATUS_TEXT = { 0: "Engine off", 1: "Open loop (cold)", 2: "Closed loop", 4: "Open loop (load/decel)", 8: "Open loop (fault)", 16: "Closed loop (fault)" };
export const OBD_STANDARD_TEXT = { 1: "OBD-II (CARB)", 2: "OBD (EPA)", 3: "OBD + OBD-II", 4: "OBD-I", 5: "Not OBD compliant", 6: "EOBD", 7: "EOBD + OBD-II", 8: "EOBD + OBD", 9: "EOBD + OBD + OBD-II", 10: "JOBD", 11: "JOBD + OBD-II", 12: "JOBD + EOBD", 13: "JOBD + EOBD + OBD-II" };

export const isError = (reply) => ERROR_MARKERS.some((m) => reply.toUpperCase().includes(m));

/** All hex bytes in a reply; drops CAN headers (3 nibbles), "0:" line indices and ISO-TP lengths. */
export function hexBytes(reply) {
  const flat = reply.split(/\s+/).filter((t) => HEX_TOKEN.test(t)).join("");
  const out = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push(parseInt(flat.slice(i, i + 2), 16));
  return out;
}

/** Decode "41 <pid> <data> [<pid> <data> ...]" into {pid: value}. Walks by each PID's byte length. */
export function decodePayload(reply, pids) {
  if (!reply || isError(reply)) return {};
  const data = hexBytes(reply);
  let i = data.indexOf(0x41) + 1;
  if (i === 0) return {};
  const wanted = new Set(pids.map((p) => p.toUpperCase()));
  const out = {};
  while (i < data.length) {
    const pid = data[i].toString(16).toUpperCase().padStart(2, "0");
    const spec = SPEC_BY_PID[pid];
    if (!spec || !wanted.has(pid)) break;
    const chunk = data.slice(i + 1, i + 1 + spec.nbytes);
    if (chunk.length < spec.nbytes) break;
    out[pid] = spec.fn(chunk);
    i += 1 + spec.nbytes;
  }
  return out;
}

// ---- support discovery ------------------------------------------------------
export const BLOCKS = ["00", "20", "40", "60", "80", "A0", "C0"];

export function parseBitmask(block, reply) {
  if (isError(reply)) return new Set();
  const data = hexBytes(reply);
  const base = parseInt(block, 16);
  const i = data.indexOf(0x41);
  if (i < 0 || data[i + 1] !== base || data.length < i + 6) return new Set();
  const mask = ((data[i + 2] << 24) >>> 0) + (data[i + 3] << 16) + (data[i + 4] << 8) + data[i + 5];
  const out = new Set();
  for (let bit = 0; bit < 32; bit++) {
    if ((mask >>> bit) & 1) out.add((base + 32 - bit).toString(16).toUpperCase().padStart(2, "0"));
  }
  return out;
}

export async function discoverSupported(send) {
  const found = new Set();
  for (const block of BLOCKS) {
    const pids = parseBitmask(block, await send("01" + block));
    if (pids.size === 0) break;
    pids.forEach((p) => found.add(p));
    const next = (parseInt(block, 16) + 32).toString(16).toUpperCase().padStart(2, "0");
    if (!pids.has(next)) break;
  }
  const markers = new Set(BLOCKS.slice(1));
  return new Set([...found].filter((p) => !markers.has(p)));
}

// ---- diagnostics ------------------------------------------------------------
export function parseMilStatus(reply) {
  if (isError(reply)) return { mil: null, count: null };
  const data = hexBytes(reply);
  const i = data.indexOf(0x41);
  if (i < 0 || data.length < i + 3 || data[i + 1] !== 0x01) return { mil: null, count: null };
  const a = data[i + 2];
  return { mil: Boolean(a & 0x80), count: a & 0x7f };
}

const popcount = (x) => { let n = 0; for (let b = x & 0xff; b; b >>= 1) n += b & 1; return n; };

/** Readiness monitors from 0101 bytes B–D: {supported, ready, spark}. Null on error or short reply. */
export function parseMonitors(reply) {
  if (isError(reply)) return null;
  const data = hexBytes(reply);
  const i = data.indexOf(0x41);
  if (i < 0 || data[i + 1] !== 0x01 || data.length < i + 6) return null;
  const b = data[i + 3], c = data[i + 4], d = data[i + 5];
  const supported = popcount(b & 0x07) + popcount(c);
  const incomplete = popcount((b >> 4) & 0x07) + popcount(d & c);
  return { supported, ready: supported - incomplete, spark: !(b & 0x08) };
}

const dtcFromPair = (hi, lo) =>
  "PCBU"[hi >> 6] + ((hi >> 4) & 0x3) + (hi & 0xf).toString(16).toUpperCase() +
  (lo >> 4).toString(16).toUpperCase() + (lo & 0xf).toString(16).toUpperCase();

export function parseDtcs(reply) {
  if (isError(reply)) return [];
  const data = hexBytes(reply);
  const start = data.indexOf(0x43);
  if (start < 0) return [];
  let payload = data.slice(start + 1);
  if (payload.length && payload[0] <= 0x0f && payload.length % 2 === 1) payload = payload.slice(1);
  const codes = [];
  for (let i = 0; i + 1 < payload.length; i += 2) {
    if (payload[i] || payload[i + 1]) codes.push(dtcFromPair(payload[i], payload[i + 1]));
  }
  return [...new Set(codes)];
}

export function parseVin(reply) {
  if (isError(reply)) return null;
  const cleaned = reply.replace(/\b[0-9A-Fa-f]{3}\b|\b\d:/g, " ");
  const data = hexBytes(cleaned);
  const i = data.indexOf(0x49);
  if (i < 0 || data.length < i + 3 || data[i + 1] !== 0x02) return null;
  const chars = data.slice(i + 3).filter((b) => b >= 0x20 && b < 0x7f);
  const vin = String.fromCharCode(...chars).slice(-17);
  return vin.length === 17 ? vin : null;
}
