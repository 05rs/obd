// Trip persistence on top of the kv interface (IndexedDB in the app, memory in tests).
// "trips" holds one index record per trip; "tripChunks" holds JSONL text chunks keyed `${id}#<seq>` plus `${id}#labels`.
const TRIPS = "trips", CHUNKS = "tripChunks", SEQ_WIDTH = 9;
const chunkKey = (id, seq) => `${id}#${String(seq).padStart(SEQ_WIDTH, "0")}`;
const labelsKey = (id) => `${id}#labels`;
const toLine = (r) => JSON.stringify(r) + "\n";

export function createTripStore(kv) {
  const list = async () => (await kv.getAll(TRIPS)).sort((a, b) => b.start - a.start);
  return Object.freeze({
    putIndex: (rec) => kv.put(TRIPS, rec.id, rec),
    getIndex: (id) => kv.get(TRIPS, id),
    list,
    appendChunk: (id, seq, text) => kv.put(CHUNKS, chunkKey(id, seq), text),
    /** Whole trip as JSONL text: chunks in sequence order, labels (added after the drive) last. */
    readText: async (id) => (await kv.getAll(CHUNKS, `${id}#`)).join(""),
    labels: async (id) => ((await kv.get(CHUNKS, labelsKey(id))) ?? "").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    appendLabels: async (id, rows) => kv.put(CHUNKS, labelsKey(id), ((await kv.get(CHUNKS, labelsKey(id))) ?? "") + rows.map(toLine).join("")),
    deleteTrip: async (id) => { await kv.delRange(CHUNKS, `${id}#`); await kv.del(TRIPS, id); },
    /** Re-read then merge, so a concurrent bridged/exported/label update is not overwritten by a stale copy. */
    patchIndex: async (id, patch) => { const cur = await kv.get(TRIPS, id); if (cur) await kv.put(TRIPS, id, { ...cur, ...patch }); },
    /** Trips left `open` by a killed tab or a dead phone: close them so they can be shared, sent and evicted. */
    closeStale: async (liveId = null) => {
      const stale = (await kv.getAll(TRIPS)).filter((r) => r.open && r.id !== liveId);
      for (const r of stale) await kv.put(TRIPS, r.id, { ...r, open: false, end: r.end ?? r.start, recovered: true });
      return stale.map((r) => r.id);
    },
    totalBytes: async () => (await kv.getAll(TRIPS)).reduce((n, r) => n + (r.bytes ?? 0), 0),
    /** Evict oldest closed trips until the total is under `maxBytes`. Returns the deleted ids. */
    enforceCap: async (maxBytes) => {
      const all = (await list()).reverse(), gone = [];
      let total = all.reduce((n, r) => n + (r.bytes ?? 0), 0);
      for (const r of all) {
        if (total <= maxBytes) break;
        if (r.open) continue;
        await kv.delRange(CHUNKS, `${r.id}#`); await kv.del(TRIPS, r.id); gone.push(r.id); total -= r.bytes ?? 0;
      }
      return gone;
    },
  });
}
