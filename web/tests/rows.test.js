import { test } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA, TRIP_NAME_RE, tripName, isRestart, hdrRow, vRow, dRow, gRow, eRow, endRow, pickDerived } from "../js/log/rows.js";

const ctx = {
  v: { SPEED: 50, RPM: 2000 }, gear: 3, rangeKm: 410, rangeBasis: "trip",
  air: { airflowGs: 8.2, fuelLh: 3.4, kmpl: 14.7, vacuum: 60 },
  trip: { distanceKm: 12.3, fuelL: 0.8, idlePct: 10, accelG: 0.05, avgSpeedKmh: 42, tripAvgKmpl: 15.4 },
  d: { charge: { kind: "charging" }, idle: { kind: "cruise" } },
};

test("trip names follow the filename rule and use local time", () => {
  const start = new Date(2026, 11, 13, 9, 5).getTime();
  assert.equal(tripName(start), "trip-20261213-0905");
  assert.equal(tripName(start, 2), "trip-20261213-0905-2");
  assert.ok(TRIP_NAME_RE.test(tripName(start) + ".jsonl.gz"));
  assert.ok(!TRIP_NAME_RE.test("../etc/passwd.jsonl.gz"));
});

test("engine restart rule matches trip.js (run time jumps back by more than 5 s)", () => {
  assert.equal(isRestart(600, 2), true);
  assert.equal(isRestart(600, 597), false);
  assert.equal(isRestart(null, 2), false);
  assert.equal(isRestart(600, null), false);
});

test("rows carry kind, epoch time and monotonic time", () => {
  const h = hdrRow(1000, { app: "0.10.0", vin: "X" });
  assert.equal(h.k, "hdr"); assert.equal(h.schema, SCHEMA); assert.equal(h.m, 0); assert.equal(h.vin, "X");
  const v = vRow(1500, 500, { RPM: 800 }, 120);
  assert.deepEqual(v, { k: "v", t: 1500, m: 500, v: { RPM: 800 }, c: 120 });
  assert.equal(vRow(1500, 500, {}, 120), null, "nothing arrived: no row");
  const g = gRow(2000, 1000, { lat: 28.5, lon: 77.1, speedKmh: 51.2, heading: 90.4, accuracyM: 4.6 }, { wayId: 7, limit: { kmh: 80, source: "osm" } });
  assert.deepEqual(g, { k: "g", t: 2000, m: 1000, lat: 28.5, lon: 77.1, spd: 51.2, hdg: 90, acc: 5, way: 7, lim: 80, limSrc: "osm" });
  assert.deepEqual(eRow(3000, 2000, "gap", { ms: 4000 }), { k: "e", t: 3000, m: 2000, e: "gap", ms: 4000 });
  assert.equal(endRow(4000, 3000, { km: 1 }).k, "end");
});

test("derived row picks the tuning fields from the dashboard context", () => {
  const d = dRow(5000, 4000, ctx);
  assert.equal(d.k, "d");
  assert.deepEqual(pickDerived(ctx), { gear: 3, air: 8.2, flow: 3.4, kmpl: 14.7, vac: 60, km: 12.3, L: 0.8, idlePct: 10, accel: 0.05, avgKmh: 42, tripKmpl: 15.4, charge: "charging", idle: "cruise", range: 410, rangeBasis: "trip" });
  assert.equal(pickDerived({ ...ctx, d: {}, air: {}, trip: {} }).charge, null);
});
