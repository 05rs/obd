import { test } from "node:test";
import assert from "node:assert/strict";
import { tripSummary, tripState, fmtBytes } from "../js/log/trips-sheet.js";

test("trip summary line and state badge", () => {
  const rec = { start: 0, end: 42 * 60_000, km: 12.34, fuelL: 0.81, kmpl: 15.43, maxSpeed: 87.2, bytes: 256_000, open: false };
  assert.equal(tripSummary(rec), "12.3 km · 0.8 L · 15.4 km/L · 42:00 · max 87 km/h · 250 KB");
  assert.equal(tripSummary({ ...rec, end: null, kmpl: null, maxSpeed: 0 }), "12.3 km · 0.8 L · recording · 250 KB");
  assert.equal(tripState({ open: true }), "recording");
  assert.equal(tripState({ exported: true }), "shared");
  assert.equal(tripState({ exported: true, bridged: true }), "on bridge");
  assert.equal(tripState({ bridged: true, pulled: true }), "on computer");
  assert.equal(tripState({}), "on phone");
  assert.equal(fmtBytes(5 * 1024 * 1024), "5.0 MB"); assert.equal(fmtBytes(12), "12 B"); assert.equal(fmtBytes(null), "–");
});
