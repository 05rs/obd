// Mode 06: on-board monitoring test results (CAN). 0600 lists supported monitor ids; 06 MID returns one or more
// 9-byte records: MID TID UAS value(2) min(2) max(2). Pure parsers plus an async reader over an ELM link.
const CAN_PROTOCOLS = new Set(["6", "7", "8", "9", "A", "B", "C"]);
/** Unit-and-scaling ids (SAE J1979 E.1), the common subset; others are kept raw. */
const UAS = {
  0x01: [1, 0, "count"], 0x02: [0.1, 0, "count"], 0x03: [0.01, 0, "count"], 0x04: [0.001, 0, "count"], 0x05: [0.0000305, 0, "count"], 0x06: [0.000305, 0, "count"],
  0x07: [0.25, 0, "rpm"], 0x08: [0.01, 0, "km/h"], 0x09: [1, 0, "km/h"], 0x0A: [0.122, 0, "mV"], 0x0B: [0.001, 0, "V"], 0x0C: [0.01, 0, "V"], 0x0D: [0.00390625, 0, "mA"],
  0x0E: [0.001, 0, "A"], 0x0F: [0.01, 0, "A"], 0x10: [1, 0, "ms"], 0x11: [0.1, 0, "s"], 0x12: [1, 0, "s"], 0x13: [1, 0, "mΩ"], 0x14: [1, 0, "Ω"], 0x15: [1, 0, "kΩ"],
  0x16: [0.1, -40, "°C"], 0x17: [0.01, 0, "kPa"], 0x18: [0.0117, 0, "kPa"], 0x19: [0.079, 0, "kPa"], 0x1A: [1, 0, "kPa"], 0x1B: [10, 0, "kPa"], 0x1C: [0.01, 0, "°"],
  0x1D: [0.5, 0, "°"], 0x1E: [0.0000305, 0, "λ"], 0x1F: [0.05, 0, "ratio"], 0x20: [0.00390625, 0, "ratio"], 0x21: [1, 0, "mHz"], 0x22: [1, 0, "Hz"], 0x23: [1, 0, "kHz"],
  0x24: [1, 0, "count"], 0x25: [1, 0, "km"], 0x26: [0.1, 0, "mV/ms"], 0x27: [0.01, 0, "g/s"], 0x28: [1, 0, "g/s"], 0x29: [0.25, 0, "Pa/s"], 0x2A: [0.001, 0, "kg/h"],
  0x2B: [1, 0, "switches"], 0x2C: [0.01, 0, "g/cyl"], 0x2D: [1, 0, "mg/stroke"], 0x2E: [1, 0, "state"], 0x2F: [0.01, 0, "%"], 0x30: [0.001526, 0, "%"], 0x31: [0.001, 0, "L"],
  0x32: [0.0000305, 0, "inch"], 0x33: [0.00024414, 0, "ratio"], 0x34: [1, 0, "min"], 0x35: [10, 0, "ms"], 0x36: [0.01, 0, "g"], 0x37: [0.1, 0, "g"], 0x38: [1, 0, "g"],
  0x81: [1, 0, "count", true], 0x82: [0.1, 0, "count", true], 0x83: [0.01, 0, "count", true], 0x84: [0.001, 0, "count", true], 0x8A: [0.122, 0, "mV", true], 0x8B: [0.001, 0, "V", true],
  0x8C: [0.01, 0, "V", true], 0x8D: [0.00390625, 0, "mA", true], 0x8E: [0.001, 0, "A", true], 0x90: [1, 0, "ms", true], 0x96: [0.1, 0, "°C", true], 0x9C: [0.01, 0, "°", true],
  0x9D: [0.5, 0, "°", true], 0xA8: [1, 0, "g/s", true], 0xAF: [0.01, 0, "%", true], 0xFC: [0.01, 0, "kPa", true], 0xFD: [0.001, 0, "kPa", true], 0xFE: [0.25, 0, "Pa", true],
};

export const isCanProtocol = (p) => CAN_PROTOCOLS.has(String(p ?? "").replace(/^A/, "").trim().toUpperCase().slice(-1));

/** Hex bytes from an ELM reply, with ISO-TP frame prefixes ("014", "0:", "1:") removed. */
export function replyBytes(reply) {
  const parts = String(reply ?? "").toUpperCase().replace(/[\r\n]+/g, " ").split(/\s+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (/^[0-9A-F]:$/.test(p)) continue;                 // frame index
    if (/^[0-9A-F]{3}$/.test(p) && !out.length) continue; // multi-frame length header
    if (/^[0-9A-F]{2}$/.test(p)) out.push(parseInt(p, 16));
  }
  return out;
}

/** Supported MIDs from the 0600 / 0620 / … replies (same bitmask scheme as PID discovery). */
export function parseSupportedMids(reply, base = 0x00) {
  const b = replyBytes(reply);
  const i = b.indexOf(0x46);
  if (i < 0 || b[i + 1] !== base || b.length < i + 6) return [];
  const bits = (b[i + 2] << 24 | b[i + 3] << 16 | b[i + 4] << 8 | b[i + 5]) >>> 0;
  const mids = [];
  for (let k = 0; k < 32; k++) if ((bits >>> (31 - k)) & 1) mids.push(base + k + 1);
  return mids;
}

/** Test records from one "06 MID" reply: [{mid, tid, uas, val, min, max, unit, pass}]. */
export function parseMode06(reply) {
  const b = replyBytes(reply), out = [];
  let i = b.indexOf(0x46);
  if (i < 0) return out;
  i += 1;
  while (i + 9 <= b.length) {
    const [mid, tid, uas] = b.slice(i, i + 3);
    const word = (hi, lo, signed) => { const w = (hi << 8) | lo; return signed && w > 0x7fff ? w - 0x10000 : w; };
    const spec = UAS[uas], signed = Boolean(spec?.[3]);
    const scale = (w) => (spec ? Math.round((w * spec[0] + spec[1]) * 1000) / 1000 : w);
    const val = scale(word(b[i + 3], b[i + 4], signed)), min = scale(word(b[i + 5], b[i + 6], signed)), max = scale(word(b[i + 7], b[i + 8], signed));
    out.push({ mid, tid, uas, val, min, max, unit: spec?.[2] ?? "raw", pass: val >= min && val <= max });
    i += 9;
  }
  return out;
}

/**
 * Read every supported monitor over `send(cmd)`. `pause()` runs between requests so a live poll loop keeps its rate.
 * Returns {tests} or {unsupported: "protocol" | "no reply"}.
 */
export async function readMode06(send, { protocol, pause = async () => {} } = {}) {
  if (!isCanProtocol(protocol)) return { unsupported: "protocol" };
  const mids = [];
  for (const base of [0x00, 0x20, 0x40, 0x60, 0x80, 0xA0, 0xC0, 0xE0]) {
    const got = parseSupportedMids(await send("06" + hex(base)), base);
    mids.push(...got.filter((m) => m !== base + 0x20));
    if (!got.includes(base + 0x20)) break;
    await pause();
  }
  if (!mids.length) return { unsupported: "no reply" };
  const tests = [];
  for (const mid of mids) { await pause(); tests.push(...parseMode06(await send("06" + hex(mid)))); }
  return { tests };
}
const hex = (n) => n.toString(16).toUpperCase().padStart(2, "0");
