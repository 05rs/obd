import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMaxspeed, resolveLimit, overLimit, DEFAULT_LIMITS } from "../../js/drive/limits.js";

test("parseMaxspeed handles OSM forms", () => {
  assert.equal(parseMaxspeed("80"), 80);
  assert.equal(parseMaxspeed("50 mph"), 80);
  assert.equal(parseMaxspeed("IN:urban"), 50);
  assert.equal(parseMaxspeed("none"), null);
  assert.equal(parseMaxspeed(undefined), null);
});

test("resolveLimit precedence: provider > osm > road-class default", () => {
  assert.deepEqual(resolveLimit({ provider: 80, osmMaxspeed: "60", highway: "trunk" }), { kmh: 80, source: "provider" });
  assert.deepEqual(resolveLimit({ provider: null, osmMaxspeed: "60", highway: "trunk" }), { kmh: 60, source: "osm" });
  assert.deepEqual(resolveLimit({ provider: null, osmMaxspeed: null, highway: "trunk" }), { kmh: DEFAULT_LIMITS.trunk, source: "default" });
  assert.deepEqual(resolveLimit({ highway: "motorway" }), { kmh: 120, source: "default" });
  assert.equal(resolveLimit({}), null);
});

test("overLimit grading", () => {
  assert.equal(overLimit(75, 80), "ok");
  assert.equal(overLimit(87, 80), "warn");
  assert.equal(overLimit(91, 80), "crit");
  assert.equal(overLimit(87, null), null);
  assert.equal(overLimit(null, 80), null);
});
