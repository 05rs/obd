import { test } from "node:test";
import assert from "node:assert/strict";
import { ElmLink } from "../js/elm.js";
import { FakeElmTransport } from "../js/fake-elm.js";
import { Poller, planCycle, planTiered } from "../js/poller.js";

async function fordLink(opts = {}) {
  const t = new FakeElmTransport({ maxBatch: 2, ...opts });
  const link = new ElmLink(t, { timeoutMs: 120 });
  await link.open();
  await link.initialise();
  return { link, t };
}

test("planCycle: fast every cycle, slow rotates", () => {
  assert.deepEqual(planCycle(["0C", "0D"], ["05", "2F", "46"], 0, 2), ["0C", "0D", "05", "2F"]);
  assert.deepEqual(planCycle(["0C", "0D"], ["05", "2F", "46"], 1, 2), ["0C", "0D", "46", "05"]);
  assert.deepEqual(planCycle(["0C"], [], 3, 2), ["0C"]);
});

test("planTiered: priority every cycle, medium and slow rotate independently", () => {
  const opts = { mediumPerCycle: 2, slowPerCycle: 1 };
  assert.deepEqual(planTiered(["0C", "0D"], ["04", "11", "0B"], ["05", "2F"], 0, opts), ["0C", "0D", "04", "11", "05"]);
  assert.deepEqual(planTiered(["0C", "0D"], ["04", "11", "0B"], ["05", "2F"], 1, opts), ["0C", "0D", "0B", "04", "2F"]);
  assert.deepEqual(planTiered(["0C"], [], [], 5, opts), ["0C"]);
});

test("start discovers Ford set, VIN, settles batch at 2, hides excluded pids", async () => {
  const { link } = await fordLink();
  const p = new Poller(link, { hidden: ["0D", "21", "31"] });
  await p.start();
  assert.equal(p.vin, "MAJ0FAKEVIN000001");
  assert.equal(p.batchSize, 2);
  assert.ok(p.supported.includes("0C") && p.supported.includes("2F") && p.supported.includes("4C"));
  assert.ok(!p.supported.includes("0D") && !p.supported.includes("10"));
});

test("poll yields fast values, MIL from advertised set, requests ≤2 pids", async () => {
  const { link, t } = await fordLink();
  const p = new Poller(link, { hidden: ["0D"] });
  await p.start();
  const n = t.log.length;
  let snap = await p.pollOnce();
  assert.ok(snap.values.RPM > 700);
  for (let i = 0; i < 4; i++) snap = await p.pollOnce();   // medium PIDs rotate in over a few cycles
  assert.ok(snap.values.ABSOLUTE_LOAD != null && snap.values.THROTTLE_POS != null);
  assert.equal(snap.mil, false);
  assert.equal(snap.dtcCount, 0);
  assert.ok(typeof snap.values.ELM_VOLTAGE === "number");
  for (const c of t.log.slice(n)) if (c.startsWith("01")) assert.ok(c.length <= 6, c);
});

test("steady-state cycle has no timeouts", async () => {
  const { link } = await fordLink();
  const p = new Poller(link, {});
  await p.start();
  const t0 = Date.now();
  await p.pollOnce();
  assert.ok(Date.now() - t0 < 120);
});

test("history ring buffer fills and is capped", async () => {
  const { link } = await fordLink();
  const p = new Poller(link, { historyLen: 3 });
  await p.start();
  for (let i = 0; i < 5; i++) await p.pollOnce();
  assert.equal(p.history.RPM.length, 3);
});

test("batch hint skips the silent ladder steps", async () => {
  const { link, t } = await fordLink();
  const p = new Poller(link, { batchHint: 2 });
  const t0 = Date.now();
  await p.start();
  assert.equal(p.batchSize, 2);
  assert.ok(Date.now() - t0 < 100, "no probe timeouts when hint is right");
  assert.ok(!t.log.some((c) => c.startsWith("01") && c.length > 6));
});

test("wrong hint falls back down the ladder", async () => {
  const { link } = await fordLink();
  const p = new Poller(link, { batchHint: 6, probeTimeoutMs: 60 });
  await p.start();
  assert.equal(p.batchSize, 2);
});
