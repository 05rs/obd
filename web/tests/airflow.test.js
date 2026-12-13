import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateAirflow, fuelFlowLh, economyL100, powerHp, torqueNm, boostBar, vacuumKpa } from "../js/airflow.js";

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("speed-density airflow", () => {
  near(estimateAirflow({ map: 55, iat: 40, rpm: 2450, disp: 1.5, ve: 0.8 }), 15.0, 0.2);
  assert.equal(estimateAirflow({ map: null, iat: 40, rpm: 2450, disp: 1.5, ve: 0.8 }), null);
  assert.equal(estimateAirflow({ map: 55, iat: 40, rpm: 0, disp: 1.5, ve: 0.8 }), 0);
});

test("fuel flow, economy, power, torque, vacuum", () => {
  near(fuelFlowLh(15, 1.0), 4.93, 0.05);
  near(fuelFlowLh(15, 0.9), 5.48, 0.05);
  assert.equal(fuelFlowLh(null, 1), null);
  near(economyL100(4.93, 87), 5.67, 0.02);
  assert.equal(economyL100(4.93, 3), null, "not meaningful when crawling");
  assert.equal(economyL100(null, 87), null);
  near(powerHp(15), 19.8, 0.05);
  near(torqueNm(19.8, 2450), 57.5, 0.5);
  assert.equal(torqueNm(19.8, 0), null);
  near(boostBar(55, 98), -0.43, 0.001);
  assert.equal(boostBar(55, null), null);
  assert.equal(vacuumKpa(30, 98), 68, "manifold vacuum below atmospheric");
  assert.equal(vacuumKpa(110, 98), 0, "never negative on a naturally aspirated engine");
  assert.equal(vacuumKpa(null, 98), null);
});

test("volumetric efficiency falls with manifold vacuum; calibration scales fuel; km/L conversions", async () => {
  const { estimateAirflow, fuelFlowLh, economyKmpl, effectiveVe } = await import("../js/airflow.js");
  near(effectiveVe(0.8, 55, 98), 0.8 * (0.55 + 0.5 * 55 / 98), 1e-9);
  near(effectiveVe(0.8, 98, 98), 0.8 * 1.05, 1e-9, "capped at 1.05× near wide-open throttle");
  near(effectiveVe(0.8, 20, 98), 0.8 * (0.55 + 0.5 * 20 / 98), 1e-9);
  assert.equal(effectiveVe(0.8, 55, null), 0.8, "no barometric reading: plain VE");
  near(estimateAirflow({ map: 55, iat: 40, rpm: 2450, disp: 1.5, ve: 0.8, baro: 98 }), 15.0 * (0.55 + 0.5 * 55 / 98), 0.2);
  near(fuelFlowLh(15, 1.0, 0.8), 4.93 * 0.8, 0.05);
  near(economyKmpl(4.93, 87), 87 / 4.93, 0.01);
  assert.equal(economyKmpl(4.93, 3), null);
  assert.equal(economyKmpl(0, 87), null, "no flow, no ratio");
});
