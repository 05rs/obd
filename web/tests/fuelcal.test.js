import { test } from "node:test";
import assert from "node:assert/strict";
import { INITIAL_FUELCAL, fuelCalStep, manualCal, blendCal } from "../js/fuelcal.js";

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("manual calibration from the cluster's km/L, clamped", () => {
  near(manualCal(15, 18), 0.833, 0.001);       // we read 15 km/L, cluster says 18 → we over-estimate fuel by 1.2×
  assert.equal(manualCal(30, 10), 2);
  assert.equal(manualCal(5, 20), 0.5);
  assert.equal(manualCal(null, 18), null);
  near(blendCal(1.0, 0.8), 0.94, 1e-9);
});

test("automatic calibration: fuel-level drop over distance vs estimated litres", () => {
  let st = INITIAL_FUELCAL, cal = null;
  const step = (levelPct, distanceKm, estFuelL) => { const r = fuelCalStep(st, { levelPct, distanceKm, estFuelL, tankL: 42 }); st = r.state; cal = r.calibration; };
  step(50, 0, 0);
  step(49.5, 10, 0.5); assert.equal(cal, null, "drop and distance too small");
  step(48, 25, 1.2);
  assert.ok(cal, "2 % over 25 km is enough");
  near(cal.measuredL, 0.84, 0.001);          // 2 % of 42 L
  near(cal.k, 0.7, 0.001);                   // measured 0.84 L vs estimated 1.2 L
  step(47.9, 26, 1.25); assert.equal(cal, null, "window restarted after a calibration");
});

test("a refuel (level rising) resets the window instead of producing a bogus negative drop", () => {
  let st = INITIAL_FUELCAL, cal = null;
  const step = (levelPct, distanceKm, estFuelL) => { const r = fuelCalStep(st, { levelPct, distanceKm, estFuelL, tankL: 42 }); st = r.state; cal = r.calibration; };
  step(20, 0, 0); step(19, 15, 0.8);
  step(90, 16, 0.85);                        // filled up
  step(88, 40, 1.9);
  assert.ok(cal); near(cal.measuredL, 0.84, 0.001); near(cal.k, 0.84 / 1.05, 0.01);
  assert.equal(fuelCalStep(st, { levelPct: null, distanceKm: 41, estFuelL: 2, tankL: 42 }).state, st, "no level reading: unchanged");
});
