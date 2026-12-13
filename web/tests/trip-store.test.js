import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryKv } from "../js/db.js";
import { createTripStore } from "../js/log/trip-store.js";

const rec = (id, start, bytes = 0) => ({ id, name: id, start, end: start + 1000, bytes, open: false });

test("index records list newest first and can be deleted with their chunks", async () => {
  const store = createTripStore(memoryKv());
  await store.putIndex(rec("a", 1000)); await store.putIndex(rec("b", 3000)); await store.putIndex(rec("c", 2000));
  assert.deepEqual((await store.list()).map((r) => r.id), ["b", "c", "a"]);
  await store.appendChunk("a", 1, '{"k":"hdr"}\n'); await store.appendChunk("a", 2, '{"k":"v"}\n');
  await store.deleteTrip("a");
  assert.equal(await store.getIndex("a"), undefined);
  assert.equal(await store.readText("a"), "");
});

test("chunks come back in sequence order with labels last, across more than ten chunks", async () => {
  const store = createTripStore(memoryKv());
  for (const seq of [10, 2, 1, 11, 3]) await store.appendChunk("t", seq, `${seq}\n`);
  await store.appendLabels("t", [{ k: "lbl", ref: 5, v: "useful" }]);
  await store.appendLabels("t", [{ k: "fill", litres: 30 }]);
  assert.equal(await store.readText("t"), '1\n2\n3\n10\n11\n{"k":"lbl","ref":5,"v":"useful"}\n{"k":"fill","litres":30}\n');
  assert.deepEqual(await store.labels("t"), [{ k: "lbl", ref: 5, v: "useful" }, { k: "fill", litres: 30 }]);
});

test("size cap evicts oldest closed trips first and never the open one", async () => {
  const store = createTripStore(memoryKv());
  await store.putIndex(rec("old", 1000, 60)); await store.putIndex(rec("mid", 2000, 60));
  await store.putIndex({ ...rec("live", 500, 60), open: true });
  const gone = await store.enforceCap(150);
  assert.deepEqual(gone, ["old"]);
  assert.deepEqual((await store.list()).map((r) => r.id).sort(), ["live", "mid"]);
  assert.equal(await store.totalBytes(), 120);
});
