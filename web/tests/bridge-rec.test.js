import { test } from "node:test";
import assert from "node:assert/strict";
import { BridgeRec } from "../js/log/bridge-rec.js";
import { memoryKv } from "../js/db.js";
import { createTripStore } from "../js/log/trip-store.js";
import { Recorder } from "../js/log/recorder.js";

function fakeSocket() {
  const sockets = [];
  const factory = () => { const ws = { sent: [], send(d) { this.sent.push(JSON.parse(d)); }, close() { this.closed = true; } }; sockets.push(ws); return ws; };
  return { sockets, factory };
}
const timers = { pending: [], setTimer(fn, ms) { const t = { fn, ms }; timers.pending.push(t); return t; }, clearTimer(t) { timers.pending = timers.pending.filter((x) => x !== t); }, fire() { const p = timers.pending.splice(0); p.forEach((t) => t.fn()); } };

test("begin announces the trip with the header, rows are mirrored, pings get pongs, end closes", () => {
  const { sockets, factory } = fakeSocket();
  let now = 1000;
  const rec = new BridgeRec({ wsFactory: factory, perf: () => now, ...timers });
  rec.begin({ k: "hdr", vin: "V" });
  rec.row({ k: "v", m: 10, v: { RPM: 800 } });              // queued until open
  sockets[0].onopen();
  assert.deepEqual(sockets[0].sent[0], { type: "trip.begin", hdr: { k: "hdr", vin: "V" }, perf: 1000, resumed: false });
  assert.deepEqual(sockets[0].sent[1], { type: "web.row", row: { k: "v", m: 10, v: { RPM: 800 } } });
  now = 1234;
  sockets[0].onmessage({ data: JSON.stringify({ type: "clock.ping", ns: 55 }) });
  assert.deepEqual(sockets[0].sent[2], { type: "clock.pong", ns: 55, perf: 1234 });
  sockets[0].onmessage({ data: JSON.stringify({ type: "trip.ack", id: "trip-20261213-0905" }) });
  assert.equal(rec.tripId, "trip-20261213-0905");
  rec.row({ k: "hdr" });                                       // header rows never go as web.row
  rec.begin({ k: "hdr", vin: "V", restart: true });            // engine restart: a fresh trip.begin on the same socket
  assert.deepEqual(sockets[0].sent.at(-1), { type: "trip.begin", hdr: { k: "hdr", vin: "V", restart: true }, perf: 1234, resumed: false });
  assert.equal(sockets.length, 1);
  rec.end({ km: 1 }, "disconnect");
  assert.deepEqual(sockets[0].sent.at(-1), { type: "trip.end", summary: { km: 1 }, reason: "disconnect" });
  assert.equal(sockets[0].closed, true);
  rec.row({ k: "v" });
  assert.equal(rec.queue.length, 0, "rows after end are dropped");
});

test("a dropped socket reconnects while the trip lasts and re-announces as resumed", () => {
  const { sockets, factory } = fakeSocket();
  const rec = new BridgeRec({ wsFactory: factory, perf: () => 1, ...timers });
  rec.begin({ k: "hdr" });
  sockets[0].onopen(); sockets[0].onmessage({ data: JSON.stringify({ type: "trip.ack", id: "t1" }) });
  sockets[0].onclose();
  rec.row({ k: "e", e: "footer" });
  assert.equal(sockets.length, 1);
  timers.fire();
  assert.equal(sockets.length, 2);
  sockets[1].onopen();
  assert.equal(sockets[1].sent[0].type, "trip.begin"); assert.equal(sockets[1].sent[0].resumed, true);
  assert.deepEqual(sockets[1].sent[1].row, { k: "e", e: "footer" });
  rec.end(null);
  timers.fire();
  assert.equal(sockets.length, 2, "no reconnect after end");
});

test("recorder onRow/onHdr hooks fire for every row including the header", async () => {
  const store = createTripStore(memoryKv()), rows = [], hdrs = [];
  const clock = { t: 1, now() { return this.t; }, perf() { return this.t; }, visibility: () => "visible" };
  const rec = new Recorder({ store, clock, onRow: (r) => rows.push(r.k) });
  rec.onHdr = (h) => hdrs.push(h.vin);
  await rec.start({ vin: "V", settings: {} });
  rec.onSnapshot({ ts: 2, fresh: { RPM: 800 } });
  rec.event("footer", { level: "ok" });
  await rec.end();
  assert.deepEqual(rows, ["hdr", "v", "e", "end"]);
  assert.deepEqual(hdrs, ["V"]);
});
