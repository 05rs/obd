import { test } from "node:test";
import assert from "node:assert/strict";
import { haversineM, bearingDeg, destination, snapToPolyline, polylineLengthM, compassName, angleDiff } from "../../js/drive/geo.js";

const DELHI = { lat: 28.6139, lon: 77.209 }, JAIPUR = { lat: 26.9124, lon: 75.7873 };
const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("haversine and bearing Delhi → Jaipur", () => {
  near(haversineM(DELHI, JAIPUR) / 1000, 235, 6);
  near(bearingDeg(DELHI, JAIPUR), 216, 6);
  assert.equal(haversineM(DELHI, DELHI), 0);
});

test("destination round trip", () => {
  const p = destination(DELHI, 90, 1000);
  near(haversineM(DELHI, p), 1000, 1);
  near(bearingDeg(DELHI, p), 90, 0.5);
});

test("snap to polyline: distance, position along, segment", () => {
  const line = [{ lat: 28, lon: 77 }, { lat: 28, lon: 77.01 }, { lat: 28.01, lon: 77.01 }];
  const len = polylineLengthM(line);
  near(len, 982 + 1112, 10);
  const mid = destination({ lat: 28, lon: 77.005 }, 0, 50);   // 50 m north of the first leg's middle
  const s = snapToPolyline(mid, line);
  near(s.distM, 50, 1);
  assert.equal(s.index, 0);
  near(s.t, 0.5, 0.01);
  near(s.alongM, 491, 5);
  const beyond = snapToPolyline({ lat: 28.02, lon: 77.01 }, line);
  assert.equal(beyond.index, 1);
  near(beyond.alongM, len, 5);
  near(beyond.distM, 1112, 10, "clamped to the end point");
});

test("compass names and angle difference", () => {
  assert.equal(compassName(312), "NW");
  assert.equal(compassName(0), "N");
  assert.equal(compassName(95), "E");
  assert.equal(compassName(359), "N");
  assert.equal(angleDiff(350, 10), 20);
  assert.equal(angleDiff(90, 270), 180);
});
