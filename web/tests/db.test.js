import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryKv, idbKv } from "../js/db.js";
import { createTripStore } from "../js/log/trip-store.js";

/** The IndexedDB adapter must expose exactly the operations the stores use, so a missing method cannot hide behind memoryKv. */
test("idbKv and memoryKv expose the same operations", () => {
  const ops = (kv) => Object.keys(kv).sort();
  assert.deepEqual(ops(idbKv()), ops(memoryKv()));
  assert.deepEqual(ops(memoryKv()), ["del", "delRange", "get", "getAll", "put"]);
});

test("stale open trips are closed and flagged; the live one is left alone", async () => {
  const store = createTripStore(memoryKv());
  await store.putIndex({ id: "dead", name: "a", start: 1000, end: null, open: true, bytes: 10 });
  await store.putIndex({ id: "live", name: "b", start: 2000, end: null, open: true, bytes: 10 });
  assert.deepEqual(await store.closeStale("live"), ["dead"]);
  const dead = await store.getIndex("dead");
  assert.equal(dead.open, false); assert.equal(dead.end, 1000); assert.equal(dead.recovered, true);
  assert.equal((await store.getIndex("live")).open, true);
  assert.deepEqual(await store.enforceCap(0), ["dead"]);
});

test("patchIndex merges onto the stored record, not onto a stale copy", async () => {
  const store = createTripStore(memoryKv());
  await store.putIndex({ id: "t", name: "t", start: 1, exported: false, bridged: false });
  await store.patchIndex("t", { bridged: true });
  await store.patchIndex("t", { exported: true });
  assert.deepEqual(await store.getIndex("t"), { id: "t", name: "t", start: 1, exported: true, bridged: true });
  await store.patchIndex("missing", { exported: true });
  assert.equal(await store.getIndex("missing"), undefined);
});
