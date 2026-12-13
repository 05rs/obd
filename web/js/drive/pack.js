// Region packs (roads + hazards + tolls) cached in IndexedDB; gzip packs are inflated with DecompressionStream.
const DB = "obd-drive", STORE = "packs";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const tx = async (mode, fn) => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode), req = fn(t.objectStore(STORE));
    t.oncomplete = () => db.close();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { db.close(); reject(req.error); };
  });
};
export const idbGet = (key) => tx("readonly", (s) => s.get(key));
export const idbSet = (key, value) => tx("readwrite", (s) => s.put(value, key));
export const idbDelete = (key) => tx("readwrite", (s) => s.delete(key));

export async function fetchPack(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Pack ${url}: HTTP ${res.status}`);
  if (!url.endsWith(".gz")) return res.json();
  const text = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).text();
  return JSON.parse(text);
}

/** Cached pack by id, fetched from `url` when missing or when refresh is requested. */
export async function ensurePack(id, url, { refresh = false } = {}) {
  if (!refresh) { const cached = await idbGet(id).catch(() => null); if (cached) return cached; }
  const pack = await fetchPack(url);
  await idbSet(id, pack).catch(() => { /* quota: run from memory */ });
  return pack;
}

export function packSummary(pack) {
  if (!pack) return "no pack loaded";
  const kinds = {};
  for (const h of pack.hazards ?? []) kinds[h.kind] = (kinds[h.kind] ?? 0) + 1;
  const parts = Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(", ");
  return `${pack.meta?.name ?? pack.meta?.id ?? "pack"} · ${(pack.ways ?? []).length} roads · ${parts || "no hazards"} · ${(pack.tolls ?? []).length} tolls · built ${pack.meta?.built ?? "?"}`;
}
