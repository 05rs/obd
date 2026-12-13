import { test } from "node:test";
import assert from "node:assert/strict";
import { INITIAL_ALERTS, nextAlert, fmtDist, activeAlert, ALERT_RULES } from "../../js/drive/drive-alerts.js";
import { makeHazard } from "../../js/drive/hazards.js";

const cam = makeHazard({ id: "c1", kind: "camera", lat: 0, lon: 0, data: { limit: 80 } });
const breaker = makeHazard({ id: "b1", kind: "breaker", lat: 0, lon: 0, data: { slowTo: 20 } });
const toll = makeHazard({ id: "t1", kind: "toll", lat: 0, lon: 0, data: { name: "Kherki Daula", fee: 95 } });
const curve = makeHazard({ id: "k1", kind: "curve", lat: 0, lon: 0, data: { direction: "right", safeKmh: 45 } });
const row = (hazard, distM) => ({ hazard, distM });

test("fmtDist", () => {
  assert.equal(fmtDist(450), "450 m");
  assert.equal(fmtDist(1234), "1.2 km");
  assert.equal(fmtDist(18_400), "18 km");
});

test("camera alert text matches the mockup and fires once", () => {
  const ctx = { speedKmh: 87, limitKmh: 80, now: 1000 };
  let r = nextAlert(INITIAL_ALERTS, [row(cam, 450)], ctx);
  assert.equal(r.alert.title, "Speed camera in 450 m");
  assert.equal(r.alert.body, "Limit 80 km/h, you're at 87. Slow down.");
  assert.equal(r.alert.speech, "Speed camera in 450 metres. Limit 80, you are at 87. Slow down.");
  assert.equal(r.alert.level, "warn");
  r = nextAlert(r.state, [row(cam, 420)], { ...ctx, now: 6000 });
  assert.equal(r.alert, null, "already announced");
});

test("camera repeats at 200 m only when still speeding; not when within limit", () => {
  let r = nextAlert(INITIAL_ALERTS, [row(cam, 450)], { speedKmh: 87, limitKmh: 80, now: 0 });
  r = nextAlert(r.state, [row(cam, 190)], { speedKmh: 75, limitKmh: 80, now: 10_000 });
  assert.equal(r.alert, null);
  r = nextAlert(r.state, [row(cam, 180)], { speedKmh: 86, limitKmh: 80, now: 11_000 });
  assert.equal(r.alert.title, "Speed camera in 180 m");
  assert.equal(r.alert.level, "warn");
  const calm = nextAlert(INITIAL_ALERTS, [row(cam, 450)], { speedKmh: 70, limitKmh: 80, now: 0 });
  assert.equal(calm.alert.body, "Limit 80 km/h, you're at 70.");
  assert.equal(calm.alert.level, "info");
});

test("other kinds: wording, radii, cooldown between spoken alerts", () => {
  let r = nextAlert(INITIAL_ALERTS, [row(breaker, 1200), row(toll, 1900)], { speedKmh: 60, limitKmh: 80, now: 0 });
  assert.equal(r.alert.title, "Toll plaza in 1.9 km", "breaker is outside its 300 m radius, toll inside 2 km");
  assert.equal(r.alert.body, "Kherki Daula · ₹95 FASTag");
  r = nextAlert(r.state, [row(breaker, 280), row(curve, 390)], { speedKmh: 60, limitKmh: 80, now: 2000 });
  assert.equal(r.alert, null, "cooldown: nothing spoken within 4 s of the last alert");
  r = nextAlert(r.state, [row(breaker, 250), row(curve, 380)], { speedKmh: 60, limitKmh: 80, now: 4500 });
  assert.equal(r.alert.title, "Speed breaker in 250 m");
  assert.equal(r.alert.body, "Slow to 20.");
  r = nextAlert(r.state, [row(curve, 370)], { speedKmh: 60, limitKmh: 80, now: 9000 });
  assert.equal(r.alert.title, "Sharp curve right in 370 m");
  assert.equal(r.alert.body, "Safe at about 45 km/h.");
  assert.equal(ALERT_RULES.camera.firstM, 500);
});

test("activeAlert shows the nearest announced hazard with progress until it is passed", () => {
  let r = nextAlert(INITIAL_ALERTS, [row(cam, 450)], { speedKmh: 87, limitKmh: 80, now: 0 });
  const a = activeAlert(r.state, [row(cam, 250)], { speedKmh: 87, limitKmh: 80 });
  assert.equal(a.title, "Speed camera in 250 m");
  assert.ok(Math.abs(a.progress - 0.5) < 0.01);
  assert.equal(activeAlert(r.state, [], {}), null);
});
