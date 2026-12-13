import { test } from "node:test";
import assert from "node:assert/strict";
import { projectAhead, makeHazard } from "../../js/drive/hazards.js";
import { destination } from "../../js/drive/geo.js";

const START = { lat: 28.5, lon: 77.0 };
const path = { points: Array.from({ length: 11 }, (_, i) => destination(START, 0, i * 1000)) }; // 10 km due north
const at = (alongM, eastM = 0, extra = {}) => {
  const p = destination(destination(START, 0, alongM), 90, eastM);
  return makeHazard({ id: `${alongM}-${eastM}`, kind: "camera", lat: p.lat, lon: p.lon, ...extra });
};

test("hazards inside the corridor ahead, ordered by distance", () => {
  const rows = projectAhead(path, [at(5000, 10), at(2000, 20), at(8000, -30)]);
  assert.deepEqual(rows.map((r) => Math.round(r.distM / 100) * 100), [2000, 5000, 8000]);
});

test("too far sideways, behind us, or beyond the horizon are excluded", () => {
  const behind = makeHazard({ id: "b", kind: "camera", ...destination(START, 180, 500) });
  const rows = projectAhead(path, [at(2000, 300), behind, at(9000, 0), at(25000, 0)], { maxAheadM: 20000 });
  assert.deepEqual(rows.map((r) => r.hazard.id), ["9000-0"]);
});

test("directional cameras only count when they watch our direction of travel", () => {
  const rows = projectAhead(path, [at(3000, 5, { bearing: 180 }), at(4000, 5, { bearing: 10 }), at(5000, 5, { bearing: null })]);
  assert.deepEqual(rows.map((r) => r.hazard.id), ["4000-5", "5000-5"]);
});

test("makeHazard fills defaults and freezes", () => {
  const h = makeHazard({ id: "x", kind: "toll", lat: 1, lon: 2 });
  assert.equal(h.source, "osm");
  assert.equal(h.confidence, 0.7);
  assert.deepEqual(h.data, {});
  assert.ok(Object.isFrozen(h));
});
