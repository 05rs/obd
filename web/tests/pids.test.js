import { test } from "node:test";
import assert from "node:assert/strict";
import { SPEC_BY_PID, decodePayload, hexBytes } from "../js/pids.js";
import { parseBitmask, discoverSupported } from "../js/pids.js";
import { parseDtcs, parseMilStatus, parseVin } from "../js/pids.js";

test("table has core pids with units", () => {
  assert.equal(SPEC_BY_PID["0C"].name, "RPM");
  assert.equal(SPEC_BY_PID["0C"].unit, "rpm");
  assert.equal(SPEC_BY_PID["0C"].nbytes, 2);
  assert.equal(SPEC_BY_PID["5C"].name, "OIL_TEMP");
  assert.ok(Object.keys(SPEC_BY_PID).length >= 40);
});

test("decodePayload single and multi pid", () => {
  assert.deepEqual(decodePayload("41 0C 1A F8", ["0C"]), { "0C": 1726 });
  assert.deepEqual(decodePayload("41 0C 1A F8 0D 3C 05 7B", ["0C", "0D", "05"]), { "0C": 1726, "0D": 60, "05": 83 });
});

test("decodePayload drops CAN headers, errors, partial", () => {
  assert.deepEqual(decodePayload("7E8 03 41 0D 3C", ["0D"]), { "0D": 60 });
  assert.deepEqual(decodePayload("410D3C", ["0D"]), { "0D": 60 });
  assert.deepEqual(decodePayload("NO DATA", ["0C"]), {});
  assert.deepEqual(decodePayload("", ["0C"]), {});
  assert.deepEqual(decodePayload("41 0D 3C", ["0C", "0D"]), { "0D": 60 });
});

test("signed fuel trim and o2 voltage", () => {
  assert.deepEqual(decodePayload("41 06 80", ["06"]), { "06": 0 });
  assert.ok(decodePayload("41 06 FF", ["06"])["06"] > 99);
  assert.deepEqual(decodePayload("41 14 5A FF", ["14"]), { "14": 0.45 });
});

test("hexBytes ignores non-hex tokens", () => {
  assert.deepEqual(hexBytes("014 0: 49 02 01 57"), [0x49, 0x02, 0x01, 0x57]);
});

test("parseBitmask on the real 0100 reply", () => {
  const pids = parseBitmask("00", "41 00 BE 3E B8 13");
  assert.deepEqual([...pids].sort(), ["01","03","04","05","06","07","0B","0C","0D","0E","0F","11","13","14","15","1C","1F","20"]);
  assert.equal(parseBitmask("00", "NO DATA").size, 0);
});

test("discoverSupported walks blocks and drops markers", async () => {
  const replies = { "0100": "41 00 BE 3E B8 13", "0120": "41 20 80 07 A0 11", "0140": "41 40 7E D0 00 00" };
  const pids = await discoverSupported(async (c) => replies[c] ?? "NO DATA");
  for (const p of ["21", "2F", "3C", "42", "4C"]) assert.ok(pids.has(p), p);
  for (const p of ["00", "20", "40", "60"]) assert.ok(!pids.has(p), p);
});

test("parseDtcs", () => {
  assert.deepEqual(parseDtcs("43 01 33 C1 23 00 00"), ["P0133", "U0123"]);
  assert.deepEqual(parseDtcs("43 00"), []);
  assert.deepEqual(parseDtcs("NO DATA"), []);
});

test("parseMilStatus", () => {
  assert.deepEqual(parseMilStatus("41 01 83 07 65 04"), { mil: true, count: 3 });
  assert.deepEqual(parseMilStatus("41 01 00 07 65 04"), { mil: false, count: 0 });
  assert.deepEqual(parseMilStatus("NO DATA"), { mil: null, count: null });
});

test("parseVin multi-frame", () => {
  assert.equal(parseVin("014 0: 49 02 01 57 56 57 1: 5A 5A 5A 31 4A 5A 58 2: 57 30 30 30 30 30 31"), "WVWZZZ1JZXW000001");
  assert.equal(parseVin("NO DATA"), null);
});

test("parseMonitors counts supported and ready monitors", async () => {
  const { parseMonitors } = await import("../js/pids.js");
  assert.deepEqual(parseMonitors("41 01 00 07 E5 00"), { supported: 8, ready: 8, spark: true });
  assert.deepEqual(parseMonitors("41 01 81 07 E5 85"), { supported: 8, ready: 5, spark: true });
  assert.deepEqual(parseMonitors("41 01 00 0F E5 00"), { supported: 8, ready: 8, spark: false });
  assert.equal(parseMonitors("NO DATA"), null);
});
