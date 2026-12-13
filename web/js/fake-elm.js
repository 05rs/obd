// Fake ELM327 v2.1 + Ford ECU (captured 2026-12-13). Port of tools/fake_elm.py.
// Implements the transport interface used by ElmLink: open(), write(str), onData(cb), close(), and
// goes completely silent on mode-01 requests with more than `maxBatch` PIDs, like the real clone.

const SUPPORTED = { "00": "BE 3E B8 13", "20": "80 07 A0 11", "40": "7E D0 00 00" };
const VIN = "MAJ0FAKEVIN000001";
const NB = { "01": 4, "03": 2, "04": 1, "05": 1, "06": 1, "07": 1, "0B": 1, "0C": 2, "0D": 1, "0E": 1, "0F": 1, "11": 1, "13": 1, "14": 2, "15": 2, "1C": 1, "1F": 2, "21": 2, "2E": 1, "2F": 1, "30": 1, "31": 2, "33": 1, "3C": 2, "42": 2, "43": 2, "44": 2, "45": 1, "46": 1, "47": 1, "49": 1, "4A": 1, "4C": 1 };

function supportedSet() {
  const out = new Set();
  for (const [block, mask] of Object.entries(SUPPORTED)) {
    const base = parseInt(block, 16);
    const bits = parseInt(mask.replace(/ /g, ""), 16);
    for (let b = 0; b < 32; b++) if ((bits >>> b) & 1) out.add((base + 32 - b).toString(16).toUpperCase().padStart(2, "0"));
  }
  return out;
}

const START_OFF_S = 6, START_CRANK_S = 7.5;
/** Mode 06 (monitor test results): catalyst B1, O2 sensor B1S1, EVAP; multi-frame reply framed the way the ELM prints it. */
const MODE06 = { "00": "46 00 C0 00 00 01", "20": "46 20 80 00 00 00",
  "01": "013\r0: 46 01 8E 0B 00 B4\r1: 00 00 FF FF 01 8F 0B\r2: 00 C8 00 00 03 E8",
  "02": "46 02 07 0B 02 58 01 F4 FF FF", "21": "46 21 01 24 00 05 00 00 00 FF" };
const RATIOS = [130, 75, 50, 37, 29];           // rpm per km/h for a 5-speed small Ford
const GEAR_MAX_KMH = [22, 42, 65, 90, Infinity];
const IDLE_RPM = 820, BARO_KPA = 98;

/** "start": ignition on with the engine off, a cranking dip, then idle. Lets the UI show resting charge and crank voltage. */
function startPhase(t, scenario) {
  if (scenario !== "start") return null;
  return t < START_OFF_S ? "off" : t < START_CRANK_S ? "crank" : "run";
}

/** 120 s drive loop: pull away to 100 km/h, cruise, slow down, idle. Returns speed and a driving phase. */
function driveProfile(t) {
  const u = t % 120;
  if (u < 28) return { speed: 100 * (u / 28) ** 0.9, phase: "accel" };
  if (u < 85) return { speed: 85 + 10 * Math.sin((u - 28) / 6), phase: "cruise" };
  if (u < 100) return { speed: 90 * (1 - (u - 85) / 15), phase: "decel" };
  return { speed: 0, phase: "idle" };
}

/** Simulated car state for a scenario at time t (seconds since connect). */
export function carModel(t, scenario = "idle") {
  const phase = startPhase(t, scenario);
  if (phase === "off") return { rpm: 0, speed: 0, load: 0, throttle: 0, map: BARO_KPA, coolant: 74, volts: 12.48 };
  if (phase === "crank") return { rpm: 210, speed: 0, load: 20, throttle: 0, map: 60, coolant: 74, volts: 9.9 };
  if (scenario !== "drive" && scenario !== "hot") {
    const load = 36 + 8 * Math.sin(t / 3);
    return { rpm: IDLE_RPM + 40 * Math.sin(t / 2), speed: 0, load, throttle: 11, map: 30 + 3 * Math.sin(t), coolant: Math.min(90, 74 + t / 20), volts: phase === "run" ? 14.1 : 12.55 };
  }
  const { speed, phase: dp } = driveProfile(t);
  const gear = GEAR_MAX_KMH.findIndex((max) => speed < max);
  const rpm = speed > 5 ? RATIOS[gear] * speed : IDLE_RPM;
  const load = { accel: 70, cruise: 35 + 8 * Math.sin(t / 2.5), decel: 15, idle: 30 }[dp];
  const throttle = { accel: 38 + 6 * Math.sin(t), cruise: 18 + 4 * Math.sin(t / 2.5), decel: 0, idle: 11 }[dp];
  const coolant = scenario === "hot" ? 112 : Math.min(92, 86 + t / 30);
  return { rpm, speed, load, throttle, map: 25 + load * 0.75, coolant, volts: 14.2 };
}

export function valueBytes(pid, t, scenario = "idle") {
  const drive = scenario === "drive" || scenario === "hot";
  const car = carModel(t, scenario);
  const { rpm, load, volts } = car;
  const w = (v) => [(v >> 8) & 0xff, v & 0xff];
  const table = {
    "01": [0x00, 0x07, 0xe5, 0x00],
    "03": [0x02, 0x00],
    "04": [Math.round((load / 100) * 255)],
    "05": [Math.round(car.coolant) + 40],
    "06": [128 + Math.round(6 * Math.sin(t))], "07": [123],
    "0B": [Math.round(car.map)],
    "0C": w(Math.round(rpm * 4)),
    "0D": [Math.round(car.speed)],
    "0E": [128 + (drive ? 20 : 8)], "0F": [40 + 40],
    "11": [Math.round((car.throttle / 100) * 255)],
    "13": [0x03], "14": [Math.round((0.45 + 0.35 * Math.sin(t * 2)) * 200), 0xff], "15": [Math.round(0.6 * 200), 0xff], "1C": [0x06],
    "1F": w(Math.round(t)),
    "21": [0, 0], "2E": [drive ? 60 : 0], "2F": [Math.round(0.42 * 255)], "30": [12], "31": w(1234), "33": [BARO_KPA],
    "3C": w((Math.round(drive ? 650 : 273) + 40) * 10),
    "42": w(Math.round(volts * 1000)), "43": w(Math.round(((22 + 0.7 * car.throttle) / 100) * 255)), "44": w(32768),
    "45": [24], "46": [12 + 40], "47": [24], "49": [Math.round(Math.min(100, car.throttle + 2) / 100 * 255)], "4A": [20], "4C": [12],
  };
  return table[pid] ?? new Array(NB[pid] ?? 1).fill(0);
}

export class FakeElmTransport {
  constructor({ maxBatch = 2, scenario = "idle", latencyMs = 0 } = {}) {
    this.maxBatch = maxBatch;
    this.scenario = scenario;
    this.latencyMs = latencyMs;
    this.supported = supportedSet();
    this.echo = true;
    this.log = [];
    this.t0 = Date.now();
    this._cb = null;
    this._buf = "";
    this._failed = false;
  }
  async open() {}
  async close() { this._cb = null; }
  onData(cb) { this._cb = cb; }
  fail() { this._failed = true; }

  async write(text) {
    if (this._failed) throw new Error("transport failed");
    this._buf += text;
    while (this._buf.includes("\r")) {
      const idx = this._buf.indexOf("\r");
      const cmd = this._buf.slice(0, idx).trim();
      this._buf = this._buf.slice(idx + 1);
      const reply = this.handle(cmd);
      if (reply === null) continue; // silence: no prompt at all
      const echo = this.echo ? cmd + "\r" : "";
      const out = `${echo}\r${reply}\r\r>`;
      if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));
      this._cb?.(out);
    }
  }

  handle(cmd) {
    this.log.push(cmd);
    const c = cmd.toUpperCase().replace(/\s/g, "");
    if (!c) return "OK";
    if (c.startsWith("AT")) return this.at(c);
    if (c === "03") return "43 00";
    if (c === "04") return "44";
    if (c === "0902") {
      const hex = [...VIN].map((ch) => ch.charCodeAt(0).toString(16).toUpperCase()).join(" ");
      return `014\r0: 49 02 01 ${hex.slice(0, 8)}\r1: ${hex.slice(9, 29)}\r2: ${hex.slice(30)}`;
    }
    if (c.startsWith("01")) return this.mode01(c.slice(2));
    if (c.startsWith("06")) return MODE06[c.slice(2)] ?? "NO DATA";
    return "?";
  }

  at(c) {
    if (c === "ATZ") { this.echo = true; return "\r\rELM327 v2.1"; }
    if (c === "ATE0") this.echo = false;
    if (c === "ATRV") {
      const phase = startPhase((Date.now() - this.t0) / 1000, this.scenario);
      const base = phase === "off" ? 12.4 : phase === "crank" ? 9.8 : phase === "run" ? 14.0 : this.scenario === "drive" || this.scenario === "hot" ? 14.2 : 12.4;
      return (base + 0.05 * Math.sin(Date.now() / 1000)).toFixed(1) + "V";
    }
    if (c === "ATDPN") return "A6";
    if (c === "ATI") return "ELM327 v2.1";
    return "OK";
  }

  mode01(pidsHex) {
    const pids = pidsHex.match(/.{2}/g) ?? [];
    if (pids.length > this.maxBatch) return null;
    const t = (Date.now() - this.t0) / 1000;
    const parts = [];
    for (const pid of pids) {
      if (SUPPORTED[pid]) parts.push(`${pid} ${SUPPORTED[pid]}`);
      else if (this.supported.has(pid)) parts.push(pid + " " + valueBytes(pid, t, this.scenario).map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" "));
    }
    return parts.length ? "41 " + parts.join(" ") : "NO DATA";
  }
}
