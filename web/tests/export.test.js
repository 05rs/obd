import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryKv } from "../js/db.js";
import { createTripStore } from "../js/log/trip-store.js";
import { buildTripFile, gunzipText, fileName, validFileName, deliver } from "../js/log/export.js";

test("trip file is gzipped JSONL with labels appended and a sha256", async () => {
  const store = createTripStore(memoryKv());
  await store.appendChunk("t1", 1, '{"k":"hdr","schema":2}\n{"k":"v","v":{"RPM":800}}\n');
  await store.appendLabels("t1", [{ k: "lbl", ref: 5, v: "false" }]);
  const rec = { id: "t1", name: "trip-20261213-0905" };
  const f = await buildTripFile(store, rec);
  assert.equal(f.name, "trip-20261213-0905.jsonl.gz");
  assert.ok(validFileName(f.name));
  assert.equal(f.bytes[0], 0x1f); assert.equal(f.bytes[1], 0x8b);
  assert.match(f.sha256, /^[0-9a-f]{64}$/);
  assert.equal(f.rows, 3);
  const text = await gunzipText(f.bytes);
  assert.equal(text.trim().split("\n").at(-1), '{"k":"lbl","ref":5,"v":"false"}');
  await assert.rejects(() => buildTripFile(store, { id: "missing", name: "x" }), /no data/);
  assert.equal(fileName({ name: "trip-20261213-0905-2" }), "trip-20261213-0905-2.jsonl.gz");
});

test("deliver prefers the share sheet with files and falls back to a download", async () => {
  const file = { name: "trip-20261213-0905.jsonl.gz", bytes: new Uint8Array([1, 2, 3]) };
  const shared = [];
  const nav = { canShare: ({ files }) => files.length === 1, share: async (d) => { shared.push(d.files[0].name); } };
  assert.equal(await deliver(file, { nav, doc: null }), "shared");
  assert.deepEqual(shared, [file.name]);
  const clicks = [];
  const doc = { createElement: () => ({ click() { clicks.push(this.download); }, remove() {} }), body: { appendChild() {} } };
  globalThis.URL.createObjectURL ??= () => "blob:x"; globalThis.URL.revokeObjectURL ??= () => {};
  assert.equal(await deliver(file, { nav: { canShare: () => false }, doc }), "downloaded");
  assert.deepEqual(clicks, [file.name]);
  await assert.rejects(() => deliver(file, { nav: { canShare: () => true, share: async () => { throw Object.assign(new Error("cancelled"), { name: "AbortError" }); } }, doc }), /cancelled/);
});
