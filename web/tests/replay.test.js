import { test } from "node:test";
import assert from "node:assert/strict";
import { ElmLink } from "../js/elm.js";
import { FakeElmTransport } from "../js/fake-elm.js";
import { Poller } from "../js/poller.js";
import { DEFAULTS } from "../js/settings.js";
import { INITIAL_ANALYSIS, analyseStep } from "../js/analysis.js";
import { memoryKv } from "../js/db.js";
import { createTripStore } from "../js/log/trip-store.js";
import { Recorder } from "../js/log/recorder.js";
import { buildTripFile, gunzipText } from "../js/log/export.js";
import { parseJsonl, replayTrip, toCsv } from "../js/log/replay.js";
import { sliceRows } from "../js/log/slice.js";

const T0 = 1_765_600_000_000, STEP_MS = 150;

/** Drive the fake car for `cycles` poll cycles the way app.js wires it, recording as we go. Returns the gzipped file. */
async function recordFakeDrive(cycles, scenario = "drive") {
  const t = new FakeElmTransport({ maxBatch: 2, scenario }), link = new ElmLink(t, { timeoutMs: 120 });
  await link.open(); await link.initialise();
  const poller = new Poller(link, {}); await poller.start();
  const clock = { t: T0, now() { return this.t; }, perf() { return this.t - T0 + 1000; }, visibility: () => "visible" };
  const store = createTripStore(memoryKv()), rec = new Recorder({ store, clock, flushMs: 5000 });
  let settings = { ...DEFAULTS, tomtomKey: "" }, state = INITIAL_ANALYSIS;
  const history = {};
  await rec.start({ app: "test", build: "0", vin: poller.vin, adapter: link.ident, protocol: link.protocol, batch: poller.batchSize, pids: poller.supported, settings });
  for (let i = 0; i < cycles; i++) {
    t.t0 = Date.now() - i * STEP_MS;                       // the simulated car advances 150 ms per cycle
    const raw = await poller.pollOnce();
    const ts = T0 + (i + 1) * STEP_MS, snap = { ts, values: raw.values, fresh: raw.fresh, cycleMs: raw.cycleMs };
    clock.t = ts;
    for (const [n, v] of Object.entries(raw.fresh)) { (history[n] ??= []).push([ts, v]); if (history[n].length > 300) history[n].shift(); }
    rec.onSnapshot(snap);
    const a = analyseStep(state, snap.values, settings, ts, history);
    state = a.state;
    if (a.ratios !== settings.gearRatios) { settings = { ...settings, gearRatios: a.ratios }; rec.event("settings", { gearRatios: a.ratios }); }
    rec.onDerived({ v: snap.values, s: settings, d: a.d, air: a.air, trip: a.trip, gear: a.gear, tankL: a.tankL, rangeKm: a.rangeKm, rangeBasis: a.rangeBasis }, ts);
  }
  const id = rec.id, index = await rec.end({ reason: "test" });
  return { file: await buildTripFile(store, index), index, store, id };
}

test("a recorded fake drive replays with identical derived values", async () => {
  const { file, index } = await recordFakeDrive(400);
  const rows = parseJsonl(await gunzipText(file.bytes));
  assert.equal(rows[0].k, "hdr"); assert.equal(rows.at(-1).k, "end");
  const kinds = rows.reduce((m, r) => ((m[r.k] = (m[r.k] ?? 0) + 1), m), {});
  assert.equal(kinds.v, 400); assert.ok(kinds.d >= 55 && kinds.d <= 61, `d rows ${kinds.d}`);   // 1 Hz throttle on 150 ms cycles: one every 7 cycles
  assert.ok(index.km > 0.5, `distance ${index.km}`); assert.ok(index.maxSpeed > 50);
  const res = replayTrip(rows);
  assert.equal(res.diff.matched, kinds.d); assert.equal(res.diff.unmatched, 0);
  const bad = Object.entries(res.diff.fields).filter(([, s]) => s.mismatches);
  assert.deepEqual(bad, [], `fields differ: ${JSON.stringify(bad)}`);
  assert.ok(res.derived.at(-1).km > 0.5);
  const csv = toCsv(res.derived);
  assert.match(csv.split("\n")[0], /^t,m,gear,.*,RPM,SPEED/);
  assert.equal(csv.trim().split("\n").length, 401);
});

test("settings patches are applied at their recorded moment; frozen settings change the result", async () => {
  const { file } = await recordFakeDrive(400);
  const rows = parseJsonl(await gunzipText(file.bytes));
  const res = replayTrip(rows, { set: { fuelCal: 2 } });
  const mism = Object.entries(res.diff.fields).filter(([, s]) => s.mismatches).map(([f]) => f);
  assert.ok(mism.includes("flow") && mism.includes("L"), `doubling the fuel calibration must change flow and fuel used: ${mism}`);
  assert.ok(!mism.includes("gear"), "gear does not depend on fuel calibration");
  const win = replayTrip(rows, { fromS: 10, toS: 20 });
  assert.ok(win.derived.every((d) => d.m >= 10_000 && d.m <= 20_000) && win.derived.length > 50);
});

test("slice keeps the window and anonymises", async () => {
  const rows = [{ k: "hdr", t: 1, m: 0, vin: "V", adapter: "ELM" }, { k: "v", t: 2, m: 500, v: { RPM: 1 } }, { k: "g", t: 3, m: 1500, lat: 1, lon: 2 },
    { k: "v", t: 4, m: 2500, v: { RPM: 2 } }, { k: "mo", t: 5, m: 2600, lat: 1, lon: 2, az: [1] }, { k: "lbl", ref: 2600, v: "useful" }, { k: "lbl", ref: 9000, v: "false" }, { k: "end", t: 9, m: 9000 }];
  const out = sliceRows(rows, { fromS: 1, toS: 3, anonymise: true });
  assert.deepEqual(out.map((r) => r.k), ["hdr", "v", "mo", "lbl"]);
  assert.equal(out[0].vin, null); assert.equal(out[2].lat, undefined); assert.deepEqual(out[0].sliced, { fromS: 1, toS: 3 });
  assert.equal(sliceRows(rows, { fromS: 1, toS: 3 }).map((r) => r.k).join(), "hdr,g,v,mo,lbl");
});
