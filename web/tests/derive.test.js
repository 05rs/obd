import { test } from "node:test";
import assert from "node:assert/strict";
import { stateOfCharge, chargeState, idleState, estimateTorque, estimatePowerHp, engineOff, warmingUp, derive } from "../js/derive.js";
import { DEFAULTS } from "../js/settings.js";

const near = (a, b, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("stateOfCharge: table endpoints, interpolation, clamping, null", () => {
  assert.equal(stateOfCharge(null), null);
  assert.equal(stateOfCharge(11.8), 0);
  assert.equal(stateOfCharge(12.0), 25);
  assert.equal(stateOfCharge(12.2), 50);
  assert.equal(stateOfCharge(12.4), 75);
  assert.equal(stateOfCharge(12.6), 100);
  assert.equal(stateOfCharge(12.3), 62.5);
  assert.equal(stateOfCharge(11.0), 0);
  assert.equal(stateOfCharge(13.5), 100);
});

test("engineOff / warmingUp", () => {
  assert.equal(engineOff(null), true);
  assert.equal(engineOff(0), true);
  assert.equal(engineOff(399), true);
  assert.equal(engineOff(400), false);
  assert.equal(warmingUp(null), false);
  assert.equal(warmingUp(61), true);
  assert.equal(warmingUp(80), false);
});

test("chargeState: engine off → state of charge; running → alternator state", () => {
  assert.equal(chargeState(null, 0), null);
  assert.deepEqual(chargeState(12.5, 0), { kind: "off", soc: 87.5, status: "ok" });
  assert.equal(chargeState(12.1, 0).status, "warn");
  assert.equal(chargeState(11.9, 0).status, "crit");
  assert.deepEqual(chargeState(14.2, 820), { kind: "charging", soc: null, status: "ok" });
  assert.deepEqual(chargeState(12.8, 820), { kind: "regulated", soc: null, status: "ok" }, "smart-charge band");
  assert.deepEqual(chargeState(12.4, 820), { kind: "weak", soc: null, status: "warn" });
  assert.deepEqual(chargeState(12.0, 820), { kind: "none", soc: null, status: "crit" });
  assert.deepEqual(chargeState(15.4, 820), { kind: "over", soc: null, status: "crit" });
});

test("idleState: off, steady idle, hunting idle, cruise", () => {
  const s = DEFAULTS;
  const now = 100_000;
  const hist = (vals) => vals.map((v, i) => [now - (vals.length - 1 - i) * 1000, v]);
  assert.deepEqual(idleState({ rpm: 0, throttle: 0, speed: 0, rpmHistory: [], settings: s, now }), { kind: "off", steady: null, spread: null });
  const steady = idleState({ rpm: 820, throttle: 11, speed: 0, rpmHistory: hist([800, 830, 810, 820]), settings: s, now });
  assert.deepEqual(steady, { kind: "idle", steady: true, spread: 30 });
  const hunting = idleState({ rpm: 820, throttle: 11, speed: null, rpmHistory: hist([700, 900, 750, 820]), settings: s, now });
  assert.deepEqual(hunting, { kind: "idle", steady: false, spread: 200 });
  // samples older than 10 s are ignored
  const old = idleState({ rpm: 820, throttle: 11, speed: 0, rpmHistory: [[now - 30_000, 300], ...hist([810, 820])], settings: s, now });
  assert.equal(old.spread, 10);
  assert.equal(idleState({ rpm: 820, throttle: 40, speed: 0, rpmHistory: [], settings: s, now }).kind, "cruise");
  assert.equal(idleState({ rpm: 2500, throttle: 11, speed: 0, rpmHistory: [], settings: s, now }).kind, "cruise");
  assert.equal(idleState({ rpm: 820, throttle: 11, speed: 30, rpmHistory: [], settings: s, now }).kind, "cruise");
});

test("torque and power estimates", () => {
  assert.equal(estimateTorque(null, 150), null);
  assert.equal(estimateTorque(50, 150), 75);
  assert.equal(estimatePowerHp(null, 3000), null);
  assert.equal(estimatePowerHp(75, null), null);
  near(estimatePowerHp(75, 3000), 31.6, 0.1);
  assert.equal(estimatePowerHp(75, 0), 0);
});

test("derive bundles everything from a snapshot", () => {
  const snap = { values: { RPM: 2800, ENGINE_LOAD: 40, THROTTLE_POS: 22, COOLANT_TEMP: 61, CONTROL_MODULE_VOLTAGE: 14.2 } };
  const d = derive(snap, { RPM: [] }, DEFAULTS, 0);
  assert.equal(d.torqueNm, 48);
  near(d.powerHp, 18.9, 0.1);
  assert.equal(d.charge.kind, "charging");
  assert.equal(d.idle.kind, "cruise");
  assert.equal(d.warming, true);
  assert.equal(d.off, false);
});
