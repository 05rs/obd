import { test } from "node:test";
import assert from "node:assert/strict";
import { footerMessage } from "../js/alerts.js";
import { derive } from "../js/derive.js";
import { DEFAULTS } from "../js/settings.js";

const S = DEFAULTS;
const mk = (values, extra = {}) => {
  const snap = { values, mil: false, dtcCount: 0, ...extra };
  return { snap, d: derive(snap, { RPM: [] }, S, 0) };
};
const cruise = { RPM: 2450, SPEED: 87, ENGINE_LOAD: 39, THROTTLE_POS: 22, COOLANT_TEMP: 90, CONTROL_MODULE_VOLTAGE: 14.2,
  FUEL_LEVEL: 42, INTAKE_TEMP: 40, SHORT_FUEL_TRIM_1: 3.1, LONG_FUEL_TRIM_1: -3.9 };

test("all systems normal", () => {
  const { snap, d } = mk(cruise);
  assert.deepEqual(footerMessage(snap, d, S), { level: "ok", title: "All systems normal", body: "", tile: null });
});

test("engine hot is a red alert owned by the coolant tile", () => {
  const { snap, d } = mk({ ...cruise, COOLANT_TEMP: 112 });
  const m = footerMessage(snap, d, S);
  assert.equal(m.level, "crit");
  assert.equal(m.title, "Engine hot");
  assert.equal(m.body, "Coolant 112 °C, above the 105 °C limit. Ease off and stop when safe.");
  assert.equal(m.tile, "COOLANT");
});

test("priority: check engine beats coolant beats charging beats trims beats fuel", () => {
  let r = mk({ ...cruise, COOLANT_TEMP: 112 }, { mil: true, dtcCount: 2 });
  assert.equal(footerMessage(r.snap, r.d, S).title, "Check engine");
  r = mk({ ...cruise, CONTROL_MODULE_VOLTAGE: 12.0, LONG_FUEL_TRIM_1: 15 });
  let m = footerMessage(r.snap, r.d, S);
  assert.equal(m.title, "Not charging"); assert.equal(m.tile, "BATTERY"); assert.equal(m.level, "crit");
  r = mk({ ...cruise, LONG_FUEL_TRIM_1: 15, FUEL_LEVEL: 6 });
  m = footerMessage(r.snap, r.d, S);
  assert.equal(m.title, "Fuel trim"); assert.equal(m.tile, "LONG_TRIM"); assert.equal(m.level, "warn");
  r = mk({ ...cruise, FUEL_LEVEL: 6 });
  m = footerMessage(r.snap, r.d, S);
  assert.equal(m.title, "Low fuel"); assert.equal(m.tile, "TANK");
});

test("informational states", () => {
  let r = mk({ ...cruise, COOLANT_TEMP: 61 });
  let m = footerMessage(r.snap, r.d, S);
  assert.deepEqual([m.level, m.title, m.tile], ["info", "Warming up", "COOLANT"]);
  r = mk({ ...cruise, RPM: 0, SPEED: 0, CONTROL_MODULE_VOLTAGE: 12.5 });
  m = footerMessage(r.snap, r.d, S);
  assert.equal(m.title, "Engine off");
  assert.match(m.body, /battery 88 %/);
});

test("coolant analysis warnings surface as amber", () => {
  const { snap, d } = mk(cruise);
  const m = footerMessage(snap, { ...d, coolant: { warnings: ["Stuck-open thermostat? · 68 °C after 15 min"], sub: "", attention: true } }, S);
  assert.deepEqual([m.level, m.title, m.body, m.tile], ["warn", "Stuck-open thermostat?", "68 °C after 15 min", "COOLANT"]);
});

test("low vacuum at a warm idle hints at an intake leak", () => {
  const idle = { ...cruise, RPM: 820, SPEED: 0, THROTTLE_POS: 10, INTAKE_PRESSURE: 62, BAROMETRIC_PRESSURE: 98 };
  let { snap, d } = mk(idle);
  let m = footerMessage(snap, d, S);
  assert.deepEqual([m.level, m.title, m.tile], ["warn", "Low idle vacuum", "VACUUM"]);
  assert.match(m.body, /36 kPa/);
  ({ snap, d } = mk({ ...idle, INTAKE_PRESSURE: 32 }));
  assert.equal(footerMessage(snap, d, S).level, "ok");
  ({ snap, d } = mk({ ...idle, COOLANT_TEMP: 50 }));
  assert.equal(footerMessage(snap, d, S).title, "Warming up", "cold idle is not judged");
});
