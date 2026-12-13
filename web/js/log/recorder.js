// Records one trip: header, raw values per poll cycle, derived state at 1 Hz, GPS fixes, events, end summary.
// Rows are buffered and written to the trip store every `flushMs`. An engine restart closes the trip and opens the next.
// State changes are synchronous; only the store writes are async and they are queued in order on one promise chain.
import { GAP_MS, DERIVED_EVERY_MS, SHORT_TRIP_MS, MAX_INDEX_ALERTS, tripName, isRestart, hdrRow, vRow, dRow, gRow, eRow, endRow, fillRow, indexRecord } from "./rows.js";

const DEFAULT_FLUSH_MS = 10_000;
export const defaultClock = Object.freeze({
  now: () => Date.now(),
  perf: () => (globalThis.performance ? performance.now() : Date.now()),
  visibility: () => globalThis.document?.visibilityState ?? "visible",
});
const newId = (clock) => `${clock.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

export class Recorder {
  constructor({ store, clock = defaultClock, gps = true, flushMs = DEFAULT_FLUSH_MS, onIndex = null, onRow = null }) {
    this.store = store; this.clock = clock; this.gps = gps; this.flushMs = flushMs; this.onIndex = onIndex; this.onRow = onRow;
    this.id = null; this.index = null; this.info = null; this.knownNames = new Set();
    this._pending = Promise.resolve();
  }

  /** Begin a trip. `info` is the header payload (app, build, vin, adapter, protocol, batch, pids, settings, fills). */
  async start(info) {
    try { this.knownNames = new Set((await this.store.list()).map((r) => r.name)); } catch { this.knownNames = new Set(); }
    this._begin(info);
    return this._queueIndex();
  }
  /** Resolves once every queued write has landed. */
  idle() { return this._pending; }
  get m() { return Math.max(0, Math.round(this.clock.perf() - this.startPerf)); }

  /** One poller snapshot: `fresh` holds the values that arrived this cycle. Detects gaps and engine restarts. */
  onSnapshot(snap) {
    if (!this.id) return;
    const fresh = snap.fresh ?? snap.values ?? {};
    if (isRestart(this.prevRunTime, fresh.RUN_TIME)) { this._rotate(snap); return; }
    if (fresh.RUN_TIME != null) this.prevRunTime = fresh.RUN_TIME;
    const perf = this.clock.perf(), m = this.m, t = snap.ts ?? this.clock.now();
    if (this.lastVPerf != null && perf - this.lastVPerf > GAP_MS) this._push(eRow(t, m, "gap", { ms: Math.round(perf - this.lastVPerf), vis: this.clock.visibility() }));
    this.lastVPerf = perf;
    this._push(vRow(t, m, fresh, snap.cycleMs ?? null));
    if (fresh.SPEED != null && fresh.SPEED > this.index.maxSpeed) this.index = { ...this.index, maxSpeed: fresh.SPEED };
    if (perf - this.lastFlushPerf >= this.flushMs) this._write();
  }

  /** Dashboard context after a snapshot; written at most once per second. */
  onDerived(ctx, ts) {
    if (!this.id) return;
    this.lastDerived = ctx;
    const perf = this.clock.perf();
    if (perf - this.lastDPerf < DERIVED_EVERY_MS) return;
    this.lastDPerf = perf;
    this._push(dRow(ts ?? this.clock.now(), this.m, ctx));
  }

  onFix(fix, extra = {}) {
    if (!this.id || !this.gps) return;
    this._push(gRow(fix.ts ?? this.clock.now(), this.m, fix, extra));
  }

  /** Discrete happenings: footer transitions, spoken alerts, settings patches, DTC reads, drops. */
  event(kind, data = {}) {
    if (!this.id) return;
    this._push(eRow(this.clock.now(), this.m, kind, data));
    const isAlert = kind === "alert" || (kind === "footer" && (data.level === "warn" || data.level === "crit"));
    if (isAlert && this.index.alerts.length < MAX_INDEX_ALERTS) {
      this.index = { ...this.index, alerts: [...this.index.alerts, { m: this.m, kind: data.kind ?? kind, title: data.title ?? "", level: data.level ?? "info" }] };
    }
  }

  /** Extra row kinds: "mo" motion windows, "m6" mode-06 snapshots. */
  note(kind, data) { if (this.id) this._push({ k: kind, t: this.clock.now(), m: this.m, ...data }); }

  /** A fill-up entered while this trip is open. */
  fill(f) { if (this.id) this._push(fillRow(this.clock.now(), this.m, f)); }

  /** Write buffered rows now. */
  flush() { this._write(); return this._pending; }

  /** Close the trip: end row, final write, closed index record. Resolves to the index record. */
  async end(summary = {}) {
    if (!this.id) return null;
    const rec = this._close(summary);
    await this._pending;
    return rec;
  }

  _begin(info) {
    const { fills = [], ...hdr } = info;
    this.info = info; this.id = newId(this.clock);
    this.startT = this.clock.now(); this.startPerf = this.clock.perf();
    this.buf = []; this.seq = 0; this.rows = 0; this.bytes = 0; this.lastFlushPerf = this.startPerf;
    this.lastVPerf = null; this.lastDPerf = -Infinity; this.prevRunTime = null; this.lastDerived = null;
    this.index = indexRecord(this.id, this._uniqueName(tripName(this.startT)), this.startT, hdr);
    this._push(hdrRow(this.startT, hdr));
    for (const f of fills) this._push(fillRow(this.startT, 0, f));
  }

  _close(summary) {
    const t = this.clock.now(), m = this.m, trip = this.lastDerived?.trip ?? {};
    this._push(endRow(t, m, { reason: "disconnect", km: r3(trip.distanceKm), L: r3(trip.fuelL), kmpl: r2(trip.tripAvgKmpl), maxSpeed: this.index.maxSpeed, rows: this.rows + 1, ...summary }));
    this.index = { ...this.index, end: t, km: r3(trip.distanceKm) ?? 0, fuelL: r3(trip.fuelL) ?? 0, kmpl: r2(trip.tripAvgKmpl), short: m < SHORT_TRIP_MS, open: false };
    this._write();
    const rec = this.index;
    this.id = null;
    return rec;
  }

  /** Two trips in the same minute (restart, quick reconnect) get -2, -3, … so files never overwrite each other. */
  _uniqueName(base) {
    let name = base, i = 2;
    while (this.knownNames.has(name)) name = `${base}-${i++}`;
    this.knownNames.add(name);
    return name;
  }

  /** Keep the header payload current (settings change during a drive) so a restart's new trip starts from the truth. */
  updateInfo(patch) { if (this.info) this.info = { ...this.info, ...patch }; }

  _rotate(snap) {
    const info = { ...this.info, fills: [] };   // fill-ups were already written to the trip that just closed
    this._close({ reason: "restart" });
    this._begin(info);
    this._queueIndex();
    this.onSnapshot(snap);
  }

  _push(row) {
    if (!row) return;
    const line = JSON.stringify(row) + "\n";
    this.buf.push(line); this.rows += 1; this.bytes += line.length;
    if (row.k === "hdr") this.onHdr?.(row);
    this.onRow?.(row);
  }

  /** Queue the buffered text as the next chunk, followed by the index record. */
  _write() {
    if (!this.buf.length) return;
    const id = this.id, text = this.buf.join(""), seq = ++this.seq;
    this.buf = []; this.lastFlushPerf = this.clock.perf();
    this.index = { ...this.index, rows: this.rows, bytes: this.bytes };
    this._pending = this._pending.then(() => this.store.appendChunk(id, seq, text)).catch(() => {});
    this._queueIndex();
  }
  _queueIndex() {
    const rec = this.index;
    this._pending = this._pending.then(() => this.store.putIndex(rec)).then(() => this.onIndex?.(rec)).catch(() => {});
    return this._pending;
  }
}
