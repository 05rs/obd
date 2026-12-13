import { test } from "node:test";
import assert from "node:assert/strict";
import { headingFromFixes, pointAlong } from "../../js/drive/gps.js";
import { demoTrack, demoPack } from "../../js/drive/fake-drive.js";
import { destination, haversineM, polylineLengthM } from "../../js/drive/geo.js";
import { buildIndex, matchFix, pathAhead } from "../../js/drive/matcher.js";
import { projectAhead, makeHazard } from "../../js/drive/hazards.js";

test("headingFromFixes needs movement", () => {
  const a = { lat: 28.5, lon: 77 };
  assert.equal(headingFromFixes(null, a), null);
  assert.equal(headingFromFixes(a, destination(a, 90, 2)), null);
  assert.ok(Math.abs(headingFromFixes(a, destination(a, 90, 20)) - 90) < 0.5);
});

test("pointAlong interpolates and reports the segment heading", () => {
  const track = [{ lat: 28.5, lon: 77 }, destination({ lat: 28.5, lon: 77 }, 0, 1000), destination(destination({ lat: 28.5, lon: 77 }, 0, 1000), 90, 1000)];
  const p = pointAlong(track, 1500);
  assert.ok(Math.abs(p.heading - 90) < 0.5);
  assert.ok(Math.abs(haversineM(p, track[1]) - 500) < 1);
  assert.ok(Math.abs(pointAlong(track, 5000).lat - track[2].lat) < 1e-9, "clamps to the end");
});

test("demo route: 15 km, matchable, hazards project onto it in order", () => {
  const track = demoTrack(), pack = demoPack();
  const len = polylineLengthM(track);
  assert.ok(len > 14_000 && len < 17_000, `length ${len}`);
  const index = buildIndex(pack.ways);
  const fix = pointAlong(track, 1000);
  const m = matchFix(index, { lat: fix.lat, lon: fix.lon, heading: fix.heading });
  assert.equal(m.wayId, 1); assert.equal(m.forward, true);
  const path = pathAhead(index, m);
  const rows = projectAhead(path, pack.hazards.map((h) => makeHazard(h)));
  assert.deepEqual(rows.map((r) => r.hazard.kind), ["camera", "breaker", "roadworks", "camera", "breaker"]);
  assert.ok(Math.abs(rows[0].distM - 1500) < 60, `camera at ${rows[0].distM}`);
});

test("trackFromPack follows the longest NH 48 way onto connected roads", async () => {
  const { trackFromPack } = await import("../../js/drive/fake-drive.js");
  const O = { lat: 28.5, lon: 77.0 };
  const line = (from, b, len) => Array.from({ length: 5 }, (_, i) => destination(from, b, (len * i) / 4));
  const pack = { ways: [
    { id: 1, ref: "NH 48", highway: "trunk", nodes: [1, 2, 3, 4, 5], points: line(O, 0, 2000), oneway: false },
    { id: 2, ref: "NH 48", highway: "trunk", nodes: [5, 6, 7, 8, 9], points: line(destination(O, 0, 2000), 0, 1000), oneway: false },
    { id: 3, ref: "NH 8", highway: "trunk", nodes: [20, 21, 22, 23, 24], points: line({ lat: 27, lon: 76 }, 0, 5000), oneway: false },
  ] };
  const track = trackFromPack(pack);
  assert.ok(Math.abs(polylineLengthM(track) - 3000) < 20);
  assert.equal(trackFromPack({ ways: [] }), null);
});
