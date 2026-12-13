import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryKv } from "../js/db.js";
import { createTripStore } from "../js/log/trip-store.js";
import { BridgeTrips, syncTripsToBridge } from "../js/log/bridge-trips.js";
import { sha256Hex } from "../js/log/export.js";

/** Fake bridge: records put + chunks, acks when the byte count matches (optionally with a wrong hash or a refusal). */
function fakeBridge({ wrongHash = false, refuse = false, silent = false } = {}) {
  const log = { puts: [], bytes: 0, urls: [] };
  const factory = (url) => {
    log.urls.push(url);
    const ws = { send(d) { if (typeof d === "string") { log.puts.push(JSON.parse(d)); log.expect = log.puts.at(-1).bytes; return; } log.bytes += d.byteLength;
      if (log.bytes >= log.expect && !silent) setTimeout(() => ws.onmessage({ data: JSON.stringify(refuse ? { type: "trip.ack", name: log.puts.at(-1).name, ok: false, error: "disk full" }
        : { type: "trip.ack", name: log.puts.at(-1).name, sha256: wrongHash ? "00" : log.puts.at(-1).sha256, ok: true, pulled: false }) }), 0); }, close() { ws.closed = true; } };
    setTimeout(() => ws.onopen(), 0);
    return ws;
  };
  return { log, factory };
}
const file = async (name, n = 700_000) => { const bytes = new Uint8Array(n).map((_, i) => i % 251); return { name, bytes, sha256: await sha256Hex(bytes) }; };

test("sends trip.put, 256 KB chunks in order, resolves on a matching ack", async () => {
  const { log, factory } = fakeBridge();
  const b = new BridgeTrips({ wsFactory: factory });
  const f = await file("trip-20261213-0905.jsonl.gz");
  const ack = await b.send(f, { km: 12.3 });
  assert.equal(ack.ok, true);
  assert.equal(log.urls[0], "ws://127.0.0.1:8765/trips");
  assert.equal(log.puts[0].type, "trip.put"); assert.equal(log.puts[0].bytes, 700_000); assert.equal(log.puts[0].km, 12.3);
  assert.equal(log.bytes, 700_000);
  await assert.rejects(() => b.send({ ...f, name: "../x.jsonl.gz" }), /bad trip name/);
});

test("hash mismatch, refusal and silence are failures", async () => {
  const f = await file("trip-20261213-0905.jsonl.gz", 10);
  await assert.rejects(() => new BridgeTrips({ wsFactory: fakeBridge({ wrongHash: true }).factory }).send(f), /hash mismatch/);
  await assert.rejects(() => new BridgeTrips({ wsFactory: fakeBridge({ refuse: true }).factory }).send(f), /disk full/);
  await assert.rejects(() => new BridgeTrips({ wsFactory: fakeBridge({ silent: true }).factory, ackTimeoutMs: 30 }).send(f), /did not acknowledge/);
});

test("sync sends closed unbridged trips oldest first and marks them; stops at the first failure", async () => {
  const store = createTripStore(memoryKv());
  for (const [id, start, extra] of [["c", 3000, {}], ["a", 1000, {}], ["b", 2000, { bridged: true }], ["open", 4000, { open: true }]]) {
    await store.putIndex({ id, name: `trip-20261213-090${start / 1000}`, start, end: start + 10, km: 1, open: false, bridged: false, ...extra });
    await store.appendChunk(id, 1, '{"k":"hdr"}\n');
  }
  const { log, factory } = fakeBridge();
  const r = await syncTripsToBridge(store, new BridgeTrips({ wsFactory: factory }));
  assert.deepEqual([r.sent, r.waiting, r.error], [2, 2, null]);
  assert.deepEqual(log.puts.map((p) => p.name), ["trip-20261213-0901.jsonl.gz", "trip-20261213-0903.jsonl.gz"]);
  assert.equal((await store.getIndex("a")).bridged, true); assert.equal((await store.getIndex("open")).bridged, false);
  await store.putIndex({ ...(await store.getIndex("a")), bridged: false });
  const r2 = await syncTripsToBridge(store, new BridgeTrips({ wsFactory: fakeBridge({ refuse: true }).factory }));
  assert.equal(r2.sent, 0); assert.match(r2.error, /disk full/);
});
