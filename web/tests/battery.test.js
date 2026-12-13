import { test } from "node:test";
import assert from "node:assert/strict";
import { INITIAL_BATTERY, batteryStep, batteryReport } from "../js/battery.js";

const T0 = 5_000_000;
function run(seq, state = INITIAL_BATTERY) {
  let st = state, last = null;
  seq.forEach(([dt, volts, rpm]) => { last = { ts: T0 + dt * 1000, volts, rpm }; st = batteryStep(st, last); });
  return { st, last };
}

test("resting state of charge is captured while off and kept while running", () => {
  const { st, last } = run([[0, 12.5, 0], [1, 12.5, 0], [2, 14.2, 820], [3, 14.3, 2000]]);
  const r = batteryReport(st, last);
  assert.equal(r.soc, 87.5);
  assert.equal(r.restingV, 12.5);
  assert.equal(r.charge.kind, "charging");
});

test("no resting reading when connected with the engine running", () => {
  const { st, last } = run([[0, 14.2, 820], [1, 14.2, 900]]);
  const r = batteryReport(st, last);
  assert.equal(r.soc, null);
  assert.equal(r.charge.kind, "charging");
});

test("cranking dip is recorded and does not pollute the resting reading", () => {
  const { st, last } = run([[0, 12.6, 0], [1, 12.6, 0], [2, 9.8, 180], [2.5, 10.4, 250], [3, 14.0, 900]]);
  const r = batteryReport(st, last);
  assert.equal(r.crankV, 9.8);
  assert.equal(r.restingV, 12.6);
  assert.equal(r.soc, 100);
});

test("surface charge right after shutdown is ignored for two minutes", () => {
  let { st, last } = run([[0, 12.4, 0], [1, 14.2, 800], [60, 14.2, 800], [61, 13.1, 0], [90, 12.9, 0]]);
  assert.equal(batteryReport(st, last).restingV, 12.4, "still the pre-start reading");
  ({ st, last } = run([[200, 12.7, 0]], st));
  assert.equal(batteryReport(st, last).restingV, 12.7);
  assert.equal(batteryReport(st, last).charge.kind, "off");
});

test("report without voltage", () => {
  assert.deepEqual(batteryReport(INITIAL_BATTERY, { ts: T0, volts: null, rpm: 0 }), { soc: null, restingV: null, crankV: null, charge: null });
});
