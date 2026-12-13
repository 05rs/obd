import { test } from "node:test";
import assert from "node:assert/strict";
import { GEAR_SEED_FIGO_12, INITIAL_GEAR, gearFor, captureGear, refineGear, gearStep } from "../js/gear.js";

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("seeded table: ratio within 7 % of one gear → that gear; otherwise null", () => {
  assert.equal(GEAR_SEED_FIGO_12.length, 5);
  assert.equal(gearFor(GEAR_SEED_FIGO_12, 2900, 60), 3, "48 rpm per km/h is 3rd");
  assert.equal(gearFor(GEAR_SEED_FIGO_12, 2900, 100), 5);
  assert.equal(gearFor(GEAR_SEED_FIGO_12, 2700, 20), 1);
  assert.equal(gearFor(GEAR_SEED_FIGO_12, 1500, 60), null, "25 rpm per km/h matches nothing: clutch in or coasting in neutral");
  assert.equal(gearFor(GEAR_SEED_FIGO_12, 3000, 5), null, "too slow to judge");
  assert.equal(gearFor(GEAR_SEED_FIGO_12, 800, 40), null, "rpm below the engaged range");
  assert.equal(gearFor(GEAR_SEED_FIGO_12, null, 40), null);
});

test("captureGear stores the live ratio for that gear and marks it captured", () => {
  const t = captureGear(GEAR_SEED_FIGO_12, 2, 2500, 50);
  assert.equal(t[2].ratio, 50);
  assert.equal(t[2].source, "captured");
  assert.equal(t[0].source, "seed", "others untouched");
  assert.notEqual(t, GEAR_SEED_FIGO_12, "new array, original frozen");
  assert.equal(captureGear(GEAR_SEED_FIGO_12, 2, 2500, 10), GEAR_SEED_FIGO_12, "ignored when too slow");
});

test("refineGear nudges a ratio by 2 % of the error", () => {
  const t = refineGear(GEAR_SEED_FIGO_12, 2, 50);
  near(t[2].ratio, 48 + 0.02 * 2, 1e-9);
});

test("gearStep: reports the gear and refines only after 2 s of steady throttle", () => {
  let st = INITIAL_GEAR, ratios = GEAR_SEED_FIGO_12;
  const tick = (ts, throttle) => { const r = gearStep(st, ratios, { rpm: 3000, speed: 60, throttle, ts }); st = r.state; ratios = r.ratios; return r.gear; };
  assert.equal(tick(0, 20), 3);
  assert.equal(ratios, GEAR_SEED_FIGO_12, "first sample: nothing to compare throttle against");
  tick(1000, 21); tick(2000, 20);
  assert.equal(ratios, GEAR_SEED_FIGO_12, "not yet 2 s steady");
  tick(3100, 20);
  assert.notEqual(ratios, GEAR_SEED_FIGO_12);
  near(ratios[2].ratio, 48 + 0.02 * 2, 1e-9);
  const before = ratios;
  tick(4000, 40);   // throttle jump: steadiness resets, no refinement
  assert.equal(ratios, before);
});
