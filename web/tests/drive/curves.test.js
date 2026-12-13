import { test } from "node:test";
import assert from "node:assert/strict";
import { findSharpCurves, radiusFromThree, safeSpeedKmh } from "../../js/drive/curves.js";
import { destination } from "../../js/drive/geo.js";

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const O = { lat: 28.5, lon: 77.0 };

/** Straight north 300 m, then a 90° right-hand arc of radius r, then straight east 300 m. */
function hookRight(r, startAlong = 0) {
  const pts = [];
  for (let d = 0; d <= 300; d += 20) pts.push(destination(O, 0, startAlong + d));
  const arcStart = destination(O, 0, startAlong + 300), centre = destination(arcStart, 90, r);
  for (let a = 5; a <= 90; a += 5) pts.push(destination(centre, 270 + a, r));
  const arcEnd = destination(centre, 0, r);
  for (let d = 20; d <= 300; d += 20) pts.push(destination(arcEnd, 90, d));
  return pts;
}

test("radius from three points", () => {
  const c = { lat: 28.5, lon: 77 };
  const a = destination(c, 0, 100), b = destination(c, 90, 100), d = destination(c, 180, 100);
  near(radiusFromThree(a, b, d), 100, 1);
  assert.equal(radiusFromThree(destination(c, 0, 0), destination(c, 0, 50), destination(c, 0, 100)), Infinity);
});

test("safe speed from radius", () => {
  assert.equal(safeSpeedKmh(100), 55);
  assert.equal(safeSpeedKmh(60), 45);
});

test("one sharp right-hander is found with its radius and direction", () => {
  const curves = findSharpCurves(hookRight(80));
  assert.equal(curves.length, 1);
  const c = curves[0];
  near(c.radiusM, 80, 15);
  assert.equal(c.direction, "right");
  near(c.alongM, 300 + (Math.PI * 80) / 4, 60);
  assert.equal(c.safeKmh, safeSpeedKmh(c.radiusM));
});

test("gentle bends and straights are ignored", () => {
  assert.equal(findSharpCurves(hookRight(400)).length, 0);
  const straight = Array.from({ length: 30 }, (_, i) => destination(O, 0, i * 25));
  assert.equal(findSharpCurves(straight).length, 0);
});
