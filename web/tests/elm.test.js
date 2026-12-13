import { test } from "node:test";
import assert from "node:assert/strict";
import { ElmLink, INIT_COMMANDS } from "../js/elm.js";
import { FakeElmTransport } from "../js/fake-elm.js";

test("send frames on prompt and strips echo/prompt", async () => {
  const link = new ElmLink(new FakeElmTransport(), { timeoutMs: 200 });
  await link.open();
  assert.equal(await link.send("ATI"), "ELM327 v2.1");
  assert.match(await link.send("ATRV"), /^\d+\.\d+V$/);
});

test("initialise runs init sequence and records ident/protocol", async () => {
  const t = new FakeElmTransport();
  const link = new ElmLink(t, { timeoutMs: 200 });
  await link.open();
  await link.initialise();
  assert.equal(link.ident, "ELM327 v2.1");
  assert.equal(link.protocol, "A6");
  for (const c of INIT_COMMANDS) assert.ok(t.log.includes(c), c);
});

test("silent command resolves to empty string after timeout, queue continues", async () => {
  const link = new ElmLink(new FakeElmTransport({ maxBatch: 2 }), { timeoutMs: 150 });
  await link.open();
  await link.initialise();
  const t0 = Date.now();
  const big = await link.send("01040B0C0D1149");
  assert.equal(big, "");
  assert.ok(Date.now() - t0 >= 140);
  assert.equal((await link.send("010D")).replace(/\s+/g, " "), "41 0D 00");
});

test("transport failure triggers onDrop and rejects pending", async () => {
  const t = new FakeElmTransport();
  const link = new ElmLink(t, { timeoutMs: 200 });
  let dropped = false;
  link.onDrop = () => { dropped = true; };
  await link.open();
  t.fail();
  await assert.rejects(link.send("ATI"));
  assert.equal(dropped, true);
});
