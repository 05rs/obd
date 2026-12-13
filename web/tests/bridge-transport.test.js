import { test } from "node:test";
import assert from "node:assert/strict";
import { BridgeTransport, probeBridge } from "../js/bridge-transport.js";

/** Minimal fake WebSocket: opens on the next tick, records sends, lets tests push messages/close. */
class FakeWs {
  constructor(url, { fail = false } = {}) { this.url = url; this.sent = []; this.binaryType = "blob"; this.fail = fail; FakeWs.last = this;
    setTimeout(() => (fail ? this.onerror?.(new Event("error")) : this.onopen?.()), 0); }
  send(d) { this.sent.push(d); }
  close() { this.closed = true; this.onclose?.({ reason: "closed by client" }); }
}

test("opens, forwards text and binary frames, writes commands", async () => {
  const t = new BridgeTransport({ wsFactory: (u) => new FakeWs(u) });
  const got = [];
  t.onData((s) => got.push(s));
  await t.open();
  assert.equal(FakeWs.last.binaryType, "arraybuffer");
  FakeWs.last.onmessage({ data: "41 0C 1A F8\r\r>" });
  FakeWs.last.onmessage({ data: new TextEncoder().encode("OK\r>").buffer });
  assert.deepEqual(got, ["41 0C 1A F8\r\r>", "OK\r>"]);
  await t.write("010C\r");
  assert.deepEqual(FakeWs.last.sent, ["010C\r"]);
});

test("probeBridge reports whether the bridge answers", async () => {
  assert.equal(await probeBridge({ wsFactory: (u) => new FakeWs(u) }), true);
  assert.equal(await probeBridge({ wsFactory: (u) => new FakeWs(u, { fail: true }) }), false);
  assert.equal(await probeBridge({ wsFactory: () => { throw new Error("no WebSocket"); } }), false);
});

test("refused connection gives a user-facing error naming the bridge app", async () => {
  const t = new BridgeTransport({ wsFactory: (u) => new FakeWs(u, { fail: true }) });
  await assert.rejects(t.open(), /OBD Bridge not reachable .*Open the OBD Bridge app/);
});

test("a close after opening is reported as a drop; writes then fail", async () => {
  const t = new BridgeTransport({ wsFactory: (u) => new FakeWs(u) });
  await t.open();
  let dropped = null;
  t.onError = (e) => (dropped = e.message);
  FakeWs.last.onclose({ reason: "adapter disconnected" });
  assert.equal(dropped, "adapter disconnected");
  await assert.rejects(t.write("ATZ\r"), /bridge closed/);
});
