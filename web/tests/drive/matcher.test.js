import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, matchFix, pathAhead } from "../../js/drive/matcher.js";
import { destination, haversineM, polylineLengthM } from "../../js/drive/geo.js";

const O = { lat: 28.5, lon: 77.0 };
const line = (from, bearing, lenM, n = 6) => Array.from({ length: n }, (_, i) => destination(from, bearing, (lenM * i) / (n - 1)));
const endA = destination(O, 0, 1000);
const ways = [
  { id: 1, highway: "trunk", ref: "NH 48", nodes: [1, 2, 3, 4, 5, 6], points: line(O, 0, 1000), oneway: false },
  { id: 2, highway: "trunk", ref: "NH 48", nodes: [6, 7, 8, 9, 10, 11], points: line(endA, 0, 1000), oneway: false },
  { id: 3, highway: "secondary", ref: null, nodes: [6, 12, 13, 14, 15, 16], points: line(endA, 90, 1000), oneway: false },
];
const index = buildIndex(ways);

test("matchFix picks the way under the fix and the direction of travel", () => {
  const fix = destination(destination(O, 0, 400), 90, 8);
  const m = matchFix(index, { ...fix, heading: 5 });
  assert.equal(m.wayId, 1);
  assert.equal(m.forward, true);
  assert.ok(m.distM < 10);
  const back = matchFix(index, { ...fix, heading: 185 });
  assert.equal(back.forward, false);
  assert.equal(matchFix(index, { lat: 28.6, lon: 77.2, heading: 0 }), null, "nothing within 60 m");
});

test("pathAhead continues onto the straightest connected way, not the side road", () => {
  const fix = destination(O, 0, 400);
  const m = matchFix(index, { ...fix, heading: 0 });
  const path = pathAhead(index, m, { maxM: 5000 });
  const len = polylineLengthM(path.points);
  assert.ok(Math.abs(len - 1600) < 20, `path length ${len}`);
  assert.deepEqual(path.wayIds, [1, 2]);
  assert.ok(haversineM(path.points[0], fix) < 1, "path starts at the vehicle");
  assert.equal(path.ref, "NH 48");
});

test("long straight segments are matchable mid-way", () => {
  const far = destination(O, 90, 5000);
  const idx = buildIndex([{ id: 9, highway: "trunk", ref: "X", nodes: [1, 2], points: [O, far], oneway: false }]);
  const m = matchFix(idx, { ...destination(destination(O, 90, 2500), 0, 10), heading: 90 });
  assert.equal(m?.wayId, 9);
});

test("pathAhead going backwards follows the way to its start", () => {
  const fix = destination(O, 0, 400);
  const m = matchFix(index, { ...fix, heading: 180 });
  const path = pathAhead(index, m, { maxM: 5000 });
  assert.ok(Math.abs(polylineLengthM(path.points) - 400) < 10);
});
