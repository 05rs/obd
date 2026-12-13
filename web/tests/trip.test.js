import { test } from "node:test";
import assert from "node:assert/strict";
import { INITIAL_TRIP, tripStep, tripReport } from "../js/trip.js";

const T0 = 2_000_000;
const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
/** samples: [[seconds, speed, extra?]] */
function run(samples, state = INITIAL_TRIP) {
  let st = state, last = null;
  for (const [sec, speed, extra = {}] of samples) {
    last = { ts: T0 + sec * 1000, speed, rpm: speed > 2 ? 2000 : 800, fuelFlowLh: null, runTime: sec, ...extra };
    st = tripStep(st, last);
  }
  return { st, last };
}
const steady = (speed, from, to, extra) => Array.from({ length: to - from + 1 }, (_, i) => [from + i, speed, extra]);

test("distance integrates speed over time", () => {
  const { st, last } = run(steady(60, 0, 60));
  near(tripReport(st, last.ts).distanceKm, 1.0, 0.001);
});

test("fuel used integrates flow; idle flow is remembered", () => {
  const { st, last } = run([...steady(0, 0, 20, { fuelFlowLh: 0.8 }), ...steady(50, 21, 56, { fuelFlowLh: 5 })]);
  const r = tripReport(st, last.ts);
  near(r.fuelL, 0.8 * 20 / 3600 + 5 * 36 / 3600, 0.002);
  near(r.idleFlowLh, 0.8, 0.01);
});

test("average speed excludes idle time; idle share of time", () => {
  const { st, last } = run([...steady(0, 0, 30), ...steady(60, 31, 60)]);
  const r = tripReport(st, last.ts);
  near(r.avgSpeedKmh, 60, 1.5); // the 0→60 transition second averages to 30 km/h
  near(r.idlePct, 50, 3);
  near(r.tripAvgL100 ?? 0, 0, 0.01);
});

test("trip average economy needs distance", () => {
  const { st, last } = run(steady(60, 0, 120, { fuelFlowLh: 6 }));
  near(tripReport(st, last.ts).tripAvgL100, 10, 0.05); // 6 L/h at 60 km/h = 10 L/100km
  const short = run(steady(60, 0, 10, { fuelFlowLh: 6 }));
  assert.equal(tripReport(short.st, short.last.ts).tripAvgL100, null);
});

test("0-100 km/h: detects runs, keeps the best, ignores aborted runs", () => {
  const first = [[0, 0], [2, 20], [4, 40], [6, 60], [8, 80], [10, 100], [12, 105]];
  let { st, last } = run(first);
  assert.equal(tripReport(st, last.ts).best100s, 10);
  const aborted = [[20, 0], [22, 30], [24, 20], [26, 60], [28, 100]];
  ({ st, last } = run(aborted, st));
  assert.equal(tripReport(st, last.ts).best100s, 10, "dip in speed cancels the run");
  const faster = [[40, 0], [42, 30], [44, 60], [46, 90], [48, 100]];
  ({ st, last } = run(faster, st));
  assert.equal(tripReport(st, last.ts).best100s, 8);
});

test("acceleration in g is smoothed and signed", () => {
  const { st, last } = run([[0, 0], [1, 10], [2, 20], [3, 30], [4, 40]]);
  const r = tripReport(st, last.ts);
  near(r.accelG, 10 / 3.6 / 9.81, 0.1);
  const brake = run([[5, 30], [6, 20]], st);
  assert.ok(tripReport(brake.st, brake.last.ts).accelG < 0);
});

test("elapsed time and reset on engine restart", () => {
  let { st, last } = run(steady(50, 0, 100));
  assert.equal(tripReport(st, last.ts).elapsedMs, 100_000);
  ({ st, last } = run([[200, 0, { runTime: 2 }]], st));
  assert.equal(tripReport(st, last.ts).distanceKm, 0);
});

test("0-100: a run longer than 30 s is not a sprint", () => {
  const cruiseThenGo = [[0, 0], [5, 60], [60, 60], [120, 60], [125, 100]];
  const { st, last } = run(cruiseThenGo);
  assert.equal(tripReport(st, last.ts).best100s, null);
});

test("no speed reading: rpm alone does not count as idle, acceleration stays null-safe", () => {
  const { st, last } = run([[0, null], [1, null], [2, null]], INITIAL_TRIP);
  const r = tripReport(st, last.ts);
  assert.equal(r.idlePct, 0);
  assert.equal(r.accelG, 0);
});

test("acceleration ignores samples after a long gap", () => {
  const { st, last } = run([[0, 0], [1, 10], [30, 100]]);
  const r = tripReport(st, last.ts);
  near(r.accelG, 10 / 3.6 / 9.81, 0.1);
});

test("trip average is also reported in km/L", () => {
  const { st, last } = run(steady(60, 0, 120, { fuelFlowLh: 6 }));
  near(tripReport(st, last.ts).tripAvgKmpl, 10, 0.05);   // 2 km on 0.2 L
  assert.equal(tripReport(run(steady(60, 0, 10, { fuelFlowLh: 6 })).st, 0).tripAvgKmpl, null);
});
