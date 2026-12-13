import { test } from "node:test";
import assert from "node:assert/strict";
import { INITIAL_GEAR, gearStep, gearFor } from "../js/gear.js";

function learn(state, ratio, n, speed = 40) {
  let st = state;
  for (let i = 0; i < n; i++) st = gearStep(st, { rpm: ratio * speed * (1 + (i % 2 ? 0.01 : -0.01)), speed, throttle: 20 });
  return st;
}

test("learns ratio clusters and reports gear by rank", () => {
  let st = learn(INITIAL_GEAR, 100, 6, 20);
  assert.equal(gearFor(st, 2000, 20), null, "not enough gears learned yet");
  st = learn(st, 65, 6, 40);
  st = learn(st, 45, 6, 60);
  assert.equal(st.clusters.length, 3);
  assert.equal(gearFor(st, 2000, 20), 1);
  assert.equal(gearFor(st, 2600, 40), 2);
  assert.equal(gearFor(st, 2700, 60), 3);
});

test("unknown ratio, low speed and unsteady throttle", () => {
  let st = learn(learn(learn(INITIAL_GEAR, 100, 6, 20), 65, 6, 40), 45, 6, 60);
  assert.equal(gearFor(st, 1600, 20), null, "ratio 80 matches nothing");
  assert.equal(gearFor(st, 1000, 10), null, "too slow");
  const before = st.clusters.map((c) => c.n);
  st = gearStep(st, { rpm: 3000, speed: 30, throttle: 60 });   // throttle jump: ignored
  st = gearStep(st, { rpm: 3000, speed: 30, throttle: 20 });   // throttle jump back: ignored
  assert.deepEqual(st.clusters.map((c) => c.n), before);
  assert.equal(gearStep(st, { rpm: null, speed: 30, throttle: 20 }), st);
});
