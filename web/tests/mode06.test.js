import { test } from "node:test";
import assert from "node:assert/strict";
import { replyBytes, parseSupportedMids, parseMode06, readMode06, isCanProtocol } from "../js/mode06.js";

test("CAN protocol detection from ATDPN", () => {
  assert.equal(isCanProtocol("A6"), true); assert.equal(isCanProtocol("6"), true); assert.equal(isCanProtocol("A3"), false); assert.equal(isCanProtocol(""), false);
});

test("reply bytes drop ISO-TP framing; supported MIDs follow the PID bitmask scheme", () => {
  assert.deepEqual(replyBytes("00A 0: 46 01 8E 0B 00 B4 1: 00 00 FF FF"), [0x46, 0x01, 0x8E, 0x0B, 0x00, 0xB4, 0x00, 0x00, 0xFF, 0xFF]);
  assert.deepEqual(parseSupportedMids("46 00 C0 00 00 01"), [0x01, 0x02, 0x20]);
  assert.deepEqual(parseSupportedMids("NO DATA"), []);
  assert.deepEqual(parseSupportedMids("46 20 80 00 00 00", 0x20), [0x21]);
});

test("records scale by unit id, mark pass/fail and handle two records in one reply", () => {
  const recs = parseMode06("46 01 8E 0B 00 B4 00 00 FF FF 01 8F 16 02 58 01 F4 FF FF");
  assert.equal(recs.length, 2);
  assert.deepEqual(recs[0], { mid: 1, tid: 0x8E, uas: 0x0B, val: 0.18, min: 0, max: 65.535, unit: "V", pass: true });
  assert.equal(recs[1].unit, "°C"); assert.equal(recs[1].val, 20); assert.equal(recs[1].min, 10);
  assert.equal(parseMode06("46 01 01 99 00 05 00 01 00 03")[0].unit, "raw");
  assert.equal(parseMode06("46 01 01 99 00 05 00 01 00 03")[0].pass, false);
});

test("readMode06 walks the supported MIDs with a pause between requests", async () => {
  const sent = [], replies = { "0600": "46 00 C0 00 00 01", "0620": "46 20 80 00 00 00", "0601": "46 01 8E 0B 00 B4 00 00 FF FF", "0602": "46 02 8E 0B 00 C8 00 00 FF FF", "0621": "46 21 01 24 00 05 00 00 00 FF" };
  let pauses = 0;
  const r = await readMode06(async (c) => { sent.push(c); return replies[c] ?? "NO DATA"; }, { protocol: "A6", pause: async () => { pauses++; } });
  assert.deepEqual(sent, ["0600", "0620", "0601", "0602", "0621"]);
  assert.equal(r.tests.length, 3); assert.ok(pauses >= 3);
  assert.deepEqual(await readMode06(async () => "", { protocol: "A3" }), { unsupported: "protocol" });
  assert.deepEqual(await readMode06(async () => "?", { protocol: "A6" }), { unsupported: "no reply" });
});

test("the fake Ford answers mode 06 through the poller, including a multi-frame reply", async () => {
  const { ElmLink } = await import("../js/elm.js");
  const { FakeElmTransport } = await import("../js/fake-elm.js");
  const { Poller } = await import("../js/poller.js");
  const link = new ElmLink(new FakeElmTransport({ maxBatch: 2 }), { timeoutMs: 120 });
  await link.open(); await link.initialise();
  const p = new Poller(link, {}); await p.start();
  const r = await p.readMode06(0);
  assert.equal(r.tests.length, 4);
  assert.deepEqual(r.tests.map((t) => t.mid), [1, 1, 2, 0x21]);
  assert.equal(r.tests[1].val, 0.2); assert.equal(r.tests[1].max, 1);
  assert.equal(r.tests[2].unit, "V"); assert.equal(r.tests[2].pass, true);
});
