import { test } from "node:test";
import assert from "node:assert/strict";
import { MotionDetector, verticalMs2, attachMotion } from "../js/log/motion.js";

/** 50 Hz samples: phone flat (gravity on z), a bump of `peak` m/s² at `atMs`. */
function feed(det, { ms, peakAt = [], peak = 6 }) {
  const out = [];
  for (let t = 0; t <= ms; t += 20) {
    const bump = peakAt.some((p) => Math.abs(t - p) <= 40) ? peak : 0;
    const w = det.push({ t, ax: 0.1, ay: 0.2, az: 9.81 + bump });
    if (w) out.push(w);
  }
  return out;
}

test("vertical acceleration follows the gravity direction, not the phone axes", () => {
  assert.ok(Math.abs(verticalMs2({ ax: 0, ay: 0, az: 12 }, { x: 0, y: 0, z: 9.81 }) - 2.19) < 0.01);
  assert.ok(Math.abs(verticalMs2({ ax: 12, ay: 0, az: 0 }, { x: 9.81, y: 0, z: 0 }) - 2.19) < 0.01, "phone mounted on its side");
  assert.equal(verticalMs2({ ax: 1, ay: 1, az: 1 }, { x: 0, y: 0, z: 0 }), 0);
});

test("a bump above the threshold yields one window with 1 s before and after, max one per 3 s", () => {
  const det = new MotionDetector({ thresholdMs2: 3 });
  const wins = feed(det, { ms: 8000, peakAt: [3000, 3500, 6500] });
  assert.equal(wins.length, 2, "second bump 0.5 s later is inside the gap");
  const w = wins[0];
  assert.equal(w.t0, 2960); assert.ok(w.peak > 3);
  assert.equal(w.ax.length, w.az.length); assert.ok(w.az.length >= 95 && w.az.length <= 105, `samples ${w.az.length}`);
  assert.equal(w.hz, 50); assert.ok(Math.abs(w.gz - 9.81) < 0.5 && Math.abs(w.gx - 0.1) < 0.1);
  assert.equal(wins[1].t0, 6460);
});

test("smooth driving produces no windows; attach() needs the DeviceMotion API", () => {
  assert.deepEqual(feed(new MotionDetector(), { ms: 5000 }), []);
  assert.equal(attachMotion(() => {}, { win: {} }), null);
  const listeners = {};
  const win = { DeviceMotionEvent: function () {}, addEventListener: (n, f) => (listeners[n] = f), removeEventListener: (n) => delete listeners[n] };
  const got = [];
  const stop = attachMotion((w) => got.push(w), { win, detector: new MotionDetector({ thresholdMs2: 3 }) });
  for (let t = 0; t <= 4000; t += 20) listeners.devicemotion({ timeStamp: t, accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 + (Math.abs(t - 2000) <= 40 ? 8 : 0) } });
  assert.equal(got.length, 1);
  stop(); assert.equal(listeners.devicemotion, undefined);
});
