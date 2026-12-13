// One IndexedDB for the app: region packs, trip index and trip chunks. The `kv` interface hides IndexedDB so the
// stores can be tested against memoryKv(). Keys are strings; getAll returns values in key order within a bound.
export const DB_NAME = "obd-drive", DB_VERSION = 2;
export const STORES = Object.freeze(["packs", "trips", "tripChunks"]);

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => { for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s); };
    req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); resolve(req.result); };
    req.onerror = () => reject(req.error);
    req.onblocked = () => { /* another tab holds the old version; it closes on versionchange and onsuccess follows */ };
  });
}
const tx = async (store, mode, fn) => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => db.close();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { db.close(); reject(req.error); };
  });
};

/** IndexedDB-backed key-value access: get/put/del by key, getAll(values) for a key bound. */
export const idbKv = () => Object.freeze({
  get: (store, key) => tx(store, "readonly", (s) => s.get(key)),
  put: (store, key, value) => tx(store, "readwrite", (s) => s.put(value, key)),
  del: (store, key) => tx(store, "readwrite", (s) => s.delete(key)),
  getAll: (store, lower, upper) => tx(store, "readonly", (s) => s.getAll(lower == null ? undefined : IDBKeyRange.bound(lower, upper ?? lower + "\uffff"))),
  delRange: (store, lower, upper) => tx(store, "readwrite", (s) => s.delete(IDBKeyRange.bound(lower, upper ?? lower + "\uffff"))),
});

/** Same interface in memory, for tests and for browsers without IndexedDB. */
export function memoryKv() {
  const maps = new Map();
  const m = (store) => maps.get(store) ?? maps.set(store, new Map()).get(store);
  return Object.freeze({
    get: async (store, key) => m(store).get(key),
    put: async (store, key, value) => { m(store).set(key, value); },
    del: async (store, key) => { m(store).delete(key); },
    getAll: async (store, lower, upper) => [...m(store).entries()].filter(([k]) => lower == null || (k >= lower && k <= (upper ?? lower + "\uffff")))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v),
    delRange: async (store, lower, upper) => { for (const k of [...m(store).keys()]) if (k >= lower && k <= (upper ?? lower + "\uffff")) m(store).delete(k); },
  });
}

/** Ask the browser not to evict our data under storage pressure (trips are the only copy). */
export async function requestPersistentStorage() {
  try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; }
}
