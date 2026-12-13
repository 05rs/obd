// Polls the ECU: discovery, batch ladder (6→3→2→1), fast-every-cycle + slow round-robin, history.
import { PID_SPECS, SPEC_BY_PID, decodePayload, discoverSupported, parseDtcs, parseMilStatus, parseMonitors, parseVin } from "./pids.js";
import { readMode06 } from "./mode06.js";

export const BATCH_LADDER = [6, 3, 2];
const DEFAULTS = { hidden: [], slowPerCycle: 1, mediumPerCycle: null, historyLen: 300, batchHint: null, probeTimeoutMs: 1500, statusEvery: 8 };
/** Always polled, every cycle: engine speed and road speed drive the dial, the gear estimate and the trip. */
export const PRIORITY_PIDS = Object.freeze(["0C", "0D"]);
const RATE_ALPHA = 0.2;

export function planCycle(fast, slow, cycle, slowPerCycle) {
  if (!slow.length) return [...fast];
  const start = (cycle * slowPerCycle) % slow.length;
  const n = Math.min(slowPerCycle, slow.length);
  return [...fast, ...Array.from({ length: n }, (_, k) => slow[(start + k) % slow.length])];
}

const nonNull = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v != null));
/** Priority PIDs every cycle, `mediumPerCycle` of the other fast PIDs and `slowPerCycle` slow PIDs in rotation. */
export function planTiered(priority, medium, slow, cycle, { mediumPerCycle, slowPerCycle }) {
  const rotate = (list, n) => { if (!list.length || n <= 0) return []; const k = Math.min(n, list.length), start = (cycle * k) % list.length; return Array.from({ length: k }, (_, i) => list[(start + i) % list.length]); };
  return [...priority, ...rotate(medium, mediumPerCycle), ...rotate(slow, slowPerCycle)];
}

const chunks = (arr, size) => Array.from({ length: Math.ceil(arr.length / size) }, (_, i) => arr.slice(i * size, i * size + size));

export function parseVoltage(reply) {
  const m = /(\d+(?:\.\d+)?)\s*V/.exec(reply ?? "");
  return m ? parseFloat(m[1]) : null;
}

export class Poller {
  constructor(link, opts = {}) {
    this.link = link;
    this.opts = { ...DEFAULTS, ...opts };
    this.supported = [];
    this.advertised = new Set();
    this.batchSize = 1;
    this.vin = null;
    this.latest = { ts: null, values: {}, fresh: {}, mil: null, dtcCount: null, monitors: null, cycleMs: null };
    this.rateHz = null;
    this.history = {};
    this._cycle = 0;
    this._running = false;
    this.onSnapshot = null;
  }

  async start() {
    const send = (c) => this.link.send(c);
    this.advertised = await discoverSupported(send);
    const hidden = new Set(this.opts.hidden);
    this.supported = PID_SPECS.filter((s) => this.advertised.has(s.pid) && !hidden.has(s.pid)).map((s) => s.pid);
    this.batchSize = await this._probeBatching();
    this.vin = parseVin(await send("0902"));
    this.history = Object.fromEntries([...this.supported.map((p) => SPEC_BY_PID[p].name), "ELM_VOLTAGE"].map((n) => [n, []]));
  }

  async _probeBatching() {
    const fast = this.supported.filter((p) => SPEC_BY_PID[p].fast);
    const hint = this.opts.batchHint;
    const ladder = hint && BATCH_LADDER.includes(hint) ? [hint, ...BATCH_LADDER.filter((n) => n < hint)] : BATCH_LADDER;
    for (const size of ladder) {
      const group = fast.slice(0, size);
      if (group.length < 2) continue;
      const reply = await this.link.send("01" + group.join(""), { timeoutMs: this.opts.probeTimeoutMs });
      const got = decodePayload(reply, group);
      if (group.every((p) => p in got)) return size;
    }
    return 1;
  }

  async _queryGroup(group) {
    return decodePayload(await this.link.send("01" + group.join("")), group);
  }

  async _query(pids) {
    const out = {};
    for (const group of chunks(pids, this.batchSize)) {
      let got = group.length > 1 ? await this._queryGroup(group) : {};
      if (group.length > 1 && !Object.keys(got).length) this.batchSize = Math.max(1, Math.floor(this.batchSize / 2));
      if (group.length === 1 || !Object.keys(got).length) {
        got = {};
        for (const p of group) Object.assign(got, await this._queryGroup([p]));
      }
      Object.assign(out, got);
    }
    return out;
  }

  async pollOnce() {
    const t0 = Date.now();
    const priority = PRIORITY_PIDS.filter((p) => this.supported.includes(p));
    const medium = this.supported.filter((p) => SPEC_BY_PID[p].fast && !priority.includes(p));
    const slow = this.supported.filter((p) => !SPEC_BY_PID[p].fast);
    const statusCycle = this._cycle % this.opts.statusEvery === 0;
    const mediumPerCycle = this.opts.mediumPerCycle ?? Math.max(1, this.batchSize);   // one extra request per cycle
    const pids = planTiered(priority, medium, slow, this._cycle++, { mediumPerCycle, slowPerCycle: this.opts.slowPerCycle });
    const raw = await this._query(pids);
    const values = Object.fromEntries(Object.entries(raw).map(([p, v]) => [SPEC_BY_PID[p].name, v]));
    const status = statusCycle ? nonNull(await this._status()) : {};
    if (statusCycle) { const volts = parseVoltage(await this.link.send("ATRV")); if (volts != null) values.ELM_VOLTAGE = volts; }
    const ts = Date.now();
    for (const [name, v] of Object.entries(values)) {
      if (v == null || !this.history[name]) continue;
      this.history[name].push([ts, v]);
      if (this.history[name].length > this.opts.historyLen) this.history[name].shift();
    }
    if (this.latest.ts) { const hz = 1000 / Math.max(1, ts - this.latest.ts); this.rateHz = this.rateHz == null ? hz : this.rateHz + RATE_ALPHA * (hz - this.rateHz); }
    this.latest = { ...this.latest, ...status, ts, values: { ...this.latest.values, ...values }, fresh: values, cycleMs: Date.now() - t0 };
    this.onSnapshot?.(this.latest);
    return this.latest;
  }

  /** MIL, stored-code count and readiness monitors from 0101 (only when the ECU advertises it). */
  async _status() {
    if (!this.advertised.has("01")) return { mil: null, dtcCount: null, monitors: null };
    const reply = await this.link.send("0101");
    const { mil, count } = parseMilStatus(reply);
    return { mil, dtcCount: count, monitors: parseMonitors(reply) };
  }

  async run(intervalMs = 250) {
    this._running = true;
    while (this._running) {
      const t0 = Date.now();
      await this.pollOnce();
      const wait = intervalMs - (Date.now() - t0);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  }

  stop() { this._running = false; }
  async readDtcs() { return parseDtcs(await this.link.send("03")); }
  /** Monitor test results, one request per poll interval so the live loop keeps its rate. */
  async readMode06(intervalMs = 250) {
    return readMode06((c) => this.link.send(c), { protocol: this.link.protocol, pause: () => new Promise((r) => setTimeout(r, this._running ? intervalMs : 0)) });
  }
  async clearDtcs() { return (await this.link.send("04")).includes("44"); }
}
