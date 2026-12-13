import { test } from "node:test";
import assert from "node:assert/strict";
import { litMap, sidMessages } from "../js/relevance.js";
import { derive } from "../js/derive.js";
import { DEFAULTS } from "../js/settings.js";

const S = { ...DEFAULTS, nightPanel: true };
const mk = (values, extra = {}) => {
  const snap = { values, mil: false, dtcCount: 0, ...extra };
  return { snap, d: derive(snap, { RPM: [] }, S, 0) };
};
const cruise = { RPM: 2800, ENGINE_LOAD: 45, THROTTLE_POS: 30, COOLANT_TEMP: 92, CONTROL_MODULE_VOLTAGE: 14.2, FUEL_LEVEL: 60,
  INTAKE_TEMP: 32, SHORT_FUEL_TRIM_1: 2, LONG_FUEL_TRIM_1: -3, RUN_TIME: 240 };

test("night panel off → everything lit", () => {
  const { snap, d } = mk(cruise);
  const m = litMap(snap, d, { ...S, nightPanel: false });
  assert.ok(Object.values(m).every(Boolean));
  assert.ok(Object.keys(m).length >= 10);
});

test("warm cruise: essentials lit, secondary dimmed", () => {
  const { snap, d } = mk(cruise);
  const m = litMap(snap, d, S);
  assert.equal(m.RPM, true); assert.equal(m.ENGINE_LOAD, true); assert.equal(m.THROTTLE_POS, true);
  assert.equal(m.COOLANT_TEMP, false); assert.equal(m.BATTERY, false); assert.equal(m.FUEL, false);
  assert.equal(m.INTAKE_TEMP, false); assert.equal(m.TRIM, false);
  assert.equal(m.POWER, true); assert.equal(m.TORQUE, true); // load > 25
});

test("instruments light up when relevant", () => {
  let r = mk({ ...cruise, COOLANT_TEMP: 55 });
  assert.equal(litMap(r.snap, r.d, S).COOLANT_TEMP, true, "warm-up");
  r = mk({ ...cruise, COOLANT_TEMP: 108 });
  assert.equal(litMap(r.snap, r.d, S).COOLANT_TEMP, true, "hot");
  r = mk({ ...cruise, CONTROL_MODULE_VOLTAGE: 12.3 });
  assert.equal(litMap(r.snap, r.d, S).BATTERY, true, "not charging");
  r = mk({ ...cruise, RPM: 0, CONTROL_MODULE_VOLTAGE: 12.5 });
  assert.equal(litMap(r.snap, r.d, S).BATTERY, true, "engine off");
  r = mk({ ...cruise, FUEL_LEVEL: 20 });
  assert.equal(litMap(r.snap, r.d, S).FUEL, true, "low fuel");
  r = mk({ ...cruise, INTAKE_TEMP: 55 });
  assert.equal(litMap(r.snap, r.d, S).INTAKE_TEMP, true, "hot intake");
  r = mk({ ...cruise, LONG_FUEL_TRIM_1: 12 });
  assert.equal(litMap(r.snap, r.d, S).TRIM, true, "trim out of range");
  r = mk({ ...cruise, RPM: 820, THROTTLE_POS: 10, ENGINE_LOAD: 20 });
  assert.equal(litMap(r.snap, r.d, S).POWER, false, "idle dims power");
  assert.equal(litMap(r.snap, r.d, S).TORQUE, false);
});

test("battery stays dimmed with no crank reading, lights on a weak crank", () => {
  const { snap, d } = mk(cruise);
  assert.equal(litMap(snap, { ...d, battery: { soc: 90, crankV: null, charge: d.charge } }, S).BATTERY, false);
  assert.equal(litMap(snap, { ...d, battery: { soc: 90, crankV: 9.1, charge: d.charge } }, S).BATTERY, true);
  const msgs = sidMessages(snap, { ...d, battery: { soc: 90, crankV: 9.1, charge: d.charge } }, S);
  assert.equal(msgs[0], "Weak crank · 9.1 V");
  const ok = sidMessages(snap, { ...d, battery: { soc: 90, crankV: 9.9, charge: d.charge } }, S);
  assert.equal(ok[ok.length - 1], "Crank dip 9.9 V · battery ok");
});

test("sid priority ordering", () => {
  let r = mk(cruise);
  assert.match(sidMessages(r.snap, r.d, S)[0], /^Load 45 % · \d+ hp est · IAT 32 °C$/);
  r = mk({ ...cruise, COOLANT_TEMP: 61 });
  assert.equal(sidMessages(r.snap, r.d, S)[0], "Warming up · 61 °C");
  r = mk({ ...cruise, COOLANT_TEMP: 61, FUEL_LEVEL: 8 });
  assert.equal(sidMessages(r.snap, r.d, S)[0], "Low fuel · 8 %");
  r = mk({ ...cruise, FUEL_LEVEL: 8, LONG_FUEL_TRIM_1: 15 });
  assert.equal(sidMessages(r.snap, r.d, S)[0], "Fuel trim · LT +15 %");
  r = mk({ ...cruise, LONG_FUEL_TRIM_1: 15, CONTROL_MODULE_VOLTAGE: 12.0 });
  assert.equal(sidMessages(r.snap, r.d, S)[0], "Not charging · 12.0 V");
  r = mk({ ...cruise, CONTROL_MODULE_VOLTAGE: 12.0, COOLANT_TEMP: 112 });
  assert.equal(sidMessages(r.snap, r.d, S)[0], "Coolant hot · 112 °C");
  r = mk({ ...cruise, COOLANT_TEMP: 112 }, { mil: true, dtcCount: 2 });
  const msgs = sidMessages(r.snap, r.d, S);
  assert.equal(msgs[0], "Check engine · 2 codes");
  assert.equal(msgs[1], "Coolant hot · 112 °C");
  assert.ok(msgs.length >= 3, "lower-priority messages are kept for cycling");
});

test("sid engine-off and idle messages", () => {
  let r = mk({ ...cruise, RPM: 0, CONTROL_MODULE_VOLTAGE: 12.5 });
  assert.equal(sidMessages(r.snap, r.d, S)[0], "Engine off · battery 88 %");
  r = mk({ ...cruise, RPM: 820, THROTTLE_POS: 10, ENGINE_LOAD: 20, RUN_TIME: 250 });
  assert.equal(sidMessages(r.snap, r.d, S)[0], "Idle · steady 820 rpm · run 4 min");
});
