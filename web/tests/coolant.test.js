import { test } from "node:test";
import assert from "node:assert/strict";
import { INITIAL_COOLANT, coolantStep, coolantReport } from "../js/coolant.js";
import { DEFAULTS } from "../js/settings.js";

const S = DEFAULTS;
const T0 = 1_000_000;
/** Feed samples every 5 s; `fn(i)` gives temp, `ctx(i)` extra fields. */
function run(temps, ctx = () => ({}), state = INITIAL_COOLANT, start = 0) {
  let st = state, last = null;
  temps.forEach((temp, k) => {
    const i = start + k;
    last = { ts: T0 + i * 5000, temp, rpm: 820, speed: null, runTime: i * 5, ...ctx(i) };
    st = coolantStep(st, last);
  });
  return { st, last };
}
const ramp = (from, to, n) => Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));

test("cold start vs warm restart", () => {
  let { st } = run([14, 15], () => ({ ambient: 12 }));
  assert.equal(st.coldStart, true);
  assert.equal(st.startTemp, 14);
  ({ st } = run([61, 62], () => ({ ambient: 12 })));
  assert.equal(st.coldStart, false);
  ({ st } = run([61, 62]));
  assert.equal(st.coldStart, null, "unknown without ambient/intake");
});

test("warm-up: rate, eta and closed-loop point", () => {
  // 2 °C/min = 1 °C per 30 s = 1/6 per 5 s sample
  const temps = ramp(30, 60, 181);
  const { st, last } = run(temps, (i) => ({ fuelStatus: temps[i] >= 52 ? 2 : 1 }));
  assert.equal(st.closedLoopAt, 52);
  const r = coolantReport(st, { ...last, settings: S });
  assert.equal(r.phase, "warming");
  assert.ok(Math.abs(r.rate - 2) < 0.1, `rate ${r.rate}`);
  assert.equal(r.sub, "+2.0 °C/min · ~10 min");
  assert.equal(r.attention, false);
});

test("cold-start sub-line while still cold", () => {
  const { st, last } = run([14, 14.5, 15], () => ({ ambient: 12 }));
  const r = coolantReport(st, { ...last, settings: S });
  assert.equal(r.phase, "cold");
  assert.equal(r.sub, "cold start from 14 °C");
});

test("thermostat knee: rise then plateau", () => {
  const temps = [...ramp(60, 89, 60), ...Array(30).fill(89), 88.5, 88.5];
  const { st, last } = run(temps);
  assert.equal(st.thermostatAt, 89);
  const r = coolantReport(st, { ...last, settings: S });
  assert.equal(r.sub, "thermostat open 89 °C");
  assert.ok(r.marks.some((m) => m.kind === "thermostat"));
});

test("fan cycling at idle: peaks and troughs, fan-on inference", () => {
  const temps = [...ramp(90, 104, 30), ...ramp(104, 97, 15), ...ramp(97, 104, 15), ...ramp(104, 100, 9)];
  const { st, last } = run(temps);
  assert.ok(st.fanCycles.length >= 1, "a cycle was recorded");
  assert.equal(st.fanCycles[0].peak, 104);
  assert.equal(st.fanCycles[0].trough, 97);
  const r = coolantReport(st, { ...last, settings: S });
  assert.equal(r.sub, "fan on (inferred)");
  assert.equal(r.attention, true);
  // once the temperature turns back up, show the cycle band instead
  const up = run([101, 102, 103], undefined, st, temps.length);
  const r2 = coolantReport(up.st, { ...up.last, settings: S });
  assert.equal(r2.sub, "fan cycling 97–104 °C");
});

test("no fan inference while driving", () => {
  const temps = [...ramp(90, 104, 30), ...ramp(104, 100, 9)];
  const { st, last } = run(temps, () => ({ speed: 60, rpm: 2500 }));
  const r = coolantReport(st, { ...last, settings: S });
  assert.notEqual(r.sub, "fan on (inferred)");
});

test("warnings: stuck open, fan not cutting in, stuck closed", () => {
  let { st, last } = run(Array(170).fill(68), (i) => ({ runTime: 60 + i * 5 }));
  let r = coolantReport(st, { ...last, settings: S });
  assert.deepEqual(r.warnings, ["Stuck-open thermostat? · 68 °C after 15 min"]);
  assert.equal(r.attention, true);

  ({ st, last } = run(ramp(98, 107, 40)));
  r = coolantReport(st, { ...last, settings: S });
  assert.ok(r.warnings.includes("Fan not cutting in · 107 °C"), r.warnings.join("|"));

  ({ st, last } = run(ramp(70, 103, 70), () => ({ speed: 50, rpm: 2200 })));
  r = coolantReport(st, { ...last, settings: S });
  assert.ok(r.warnings.includes("Stuck-closed thermostat? · 103 °C"), r.warnings.join("|"));
});

test("hot phase shows trend; restart resets the trip", () => {
  let { st, last } = run(ramp(100, 112, 25), () => ({ speed: 50 }));
  let r = coolantReport(st, { ...last, settings: S });
  assert.equal(r.phase, "hot");
  assert.match(r.sub, /^rising \d+\.\d °C\/min$/);
  const again = run([40], () => ({ runTime: 3 }), st);
  assert.equal(again.st.samples.length, 1);
  assert.equal(again.st.fanCycles.length, 0);
});

test("samples are decimated and capped", () => {
  let st = INITIAL_COOLANT;
  for (let i = 0; i < 2000; i++) st = coolantStep(st, { ts: T0 + i * 1000, temp: 90, rpm: 800, runTime: i });
  assert.ok(st.samples.length <= 720);
  assert.equal(st.samples.length, 400, "one sample per 5 s over 2000 s");
});
