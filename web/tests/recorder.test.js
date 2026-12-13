import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryKv } from "../js/db.js";
import { createTripStore } from "../js/log/trip-store.js";
import { Recorder } from "../js/log/recorder.js";

function fakeClock(t0 = 1_700_000_000_000) {
  let t = t0, perf = 5000;
  return { now: () => t, perf: () => perf, visibility: () => "visible", advance(ms) { t += ms; perf += ms; }, get t() { return t; } };
}
const info = { app: "0.10.0", build: "abc", vin: "V", adapter: "ELM327 v2.1", protocol: "A6", batch: 2, pids: ["0C", "0D"], settings: { tankL: 42 } };
const snap = (clock, fresh, cycleMs = 100) => ({ ts: clock.t, values: fresh, fresh, cycleMs });
const ctx = (speed, km) => ({ v: { SPEED: speed }, gear: 2, air: { kmpl: 12 }, trip: { distanceKm: km, fuelL: km / 12, tripAvgKmpl: 12 }, d: {}, rangeKm: null, rangeBasis: null });
const rows = async (store, id) => (await store.readText(id)).trim().split("\n").map((l) => JSON.parse(l));

async function setup(opts = {}) {
  const clock = fakeClock(), store = createTripStore(memoryKv());
  const rec = new Recorder({ store, clock, flushMs: 10_000, ...opts });
  await rec.start(info);
  return { clock, store, rec };
}

test("header first, then one v row per cycle with monotonic time, flushed every 10 s", async () => {
  const { clock, store, rec } = await setup();
  for (let i = 0; i < 120; i++) { clock.advance(100); rec.onSnapshot(snap(clock, { RPM: 800 + i, SPEED: 0 })); }
  await rec.idle();
  const all = await rows(store, rec.id);
  assert.equal(all[0].k, "hdr"); assert.equal(all[0].schema, 2); assert.equal(all[0].vin, "V"); assert.deepEqual(all[0].settings, { tankL: 42 });
  const v = all.filter((r) => r.k === "v");
  assert.ok(v.length >= 100 && v.length < 120, `flushed ${v.length} of 120`);
  assert.equal(v[0].m, 100); assert.equal(v[1].m, 200); assert.deepEqual(v[0].v, { RPM: 800, SPEED: 0 });
  await rec.flush();
  assert.equal((await rows(store, rec.id)).filter((r) => r.k === "v").length, 120);
});

test("derived rows are throttled to one per second and keep max speed in the index", async () => {
  const { clock, store, rec } = await setup();
  for (let i = 0; i < 30; i++) { clock.advance(100); rec.onSnapshot(snap(clock, { SPEED: i * 3 })); rec.onDerived(ctx(i * 3, i * 0.01), clock.t); }
  await rec.flush();
  const d = (await rows(store, rec.id)).filter((r) => r.k === "d");
  assert.equal(d.length, 3);
  assert.equal(d[1].gear, 2);
  assert.equal(rec.index.maxSpeed, 87);
});

test("a gap longer than 2 s between cycles is recorded as an event", async () => {
  const { clock, store, rec } = await setup();
  clock.advance(100); rec.onSnapshot(snap(clock, { RPM: 800 }));
  clock.advance(4000); rec.onSnapshot(snap(clock, { RPM: 810 }));
  await rec.flush();
  const gap = (await rows(store, rec.id)).find((r) => r.k === "e" && r.e === "gap");
  assert.equal(gap.ms, 4000); assert.equal(gap.vis, "visible");
});

test("engine restart closes the trip and opens a new one with a suffix", async () => {
  const { clock, store, rec } = await setup();
  const first = rec.id;
  clock.advance(100); rec.onSnapshot(snap(clock, { RUN_TIME: 600, SPEED: 20 })); rec.onDerived(ctx(20, 3.2), clock.t);
  clock.advance(100); rec.onSnapshot(snap(clock, { RUN_TIME: 2, SPEED: 0 }));
  await rec.flush();
  assert.notEqual(rec.id, first);
  assert.ok(rec.index.name.endsWith("-2"), rec.index.name);
  const old = await rows(store, first);
  assert.equal(old.at(-1).k, "end"); assert.equal(old.at(-1).reason, "restart"); assert.equal(old.at(-1).km, 3.2);
  assert.equal((await store.getIndex(first)).open, false);
  const fresh = await rows(store, rec.id);
  assert.equal(fresh[0].k, "hdr"); assert.equal(fresh[1].k, "v"); assert.deepEqual(fresh[1].v, { RUN_TIME: 2, SPEED: 0 });
});

test("end writes the summary, closes the index and flags short trips; events and fixes are rows", async () => {
  const { clock, store, rec } = await setup();
  clock.advance(100); rec.onSnapshot(snap(clock, { SPEED: 30 }));
  rec.onFix({ lat: 1, lon: 2, speedKmh: 30, heading: 10, accuracyM: 5 }, { wayId: 9, limit: { kmh: 60, source: "class" } });
  rec.event("alert", { kind: "camera", distM: 450, title: "Speed camera in 450 m", level: "warn" });
  rec.event("footer", { level: "warn", title: "Low idle vacuum" });
  rec.event("footer", { level: "ok", title: "All systems normal" });
  const id = rec.id, idx = await rec.end({ reason: "disconnect", coolant: { thermostatAt: 88 } });
  const all = await rows(store, id);
  assert.equal(all.at(-1).k, "end"); assert.equal(all.at(-1).coolant.thermostatAt, 88);
  assert.equal(all.find((r) => r.k === "g").way, 9);
  assert.equal(idx.open, false); assert.equal(idx.short, true); assert.equal(idx.rows, all.length);
  assert.deepEqual(idx.alerts.map((a) => a.title), ["Speed camera in 450 m", "Low idle vacuum"]);
  assert.ok(idx.bytes > 100);
  assert.deepEqual(await store.list().then((l) => l.map((r) => r.id)), [id]);
});

test("gps off: fixes are not recorded; pending fill-ups are written after the header", async () => {
  const clock = fakeClock(), store = createTripStore(memoryKv());
  const rec = new Recorder({ store, clock, gps: false });
  await rec.start({ ...info, fills: [{ litres: 30, rupees: 2900, odoKm: 45000, full: true }] });
  rec.onFix({ lat: 1, lon: 2 }, {});
  await rec.flush();
  const all = await rows(store, rec.id);
  assert.equal(all.filter((r) => r.k === "g").length, 0);
  assert.equal(all[1].k, "fill"); assert.equal(all[1].litres, 30);
});
