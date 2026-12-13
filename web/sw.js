// Cache-first app shell so the installed app opens with no network (in the car).
const VERSION = "obd-drive-v14";
const TILES = "obd-drive-tiles-v1", TILE_LIMIT = 4000;
const SHELL = ["./", "index.html", "css/app.css", "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
  "fonts/barlow-semi-condensed-400.woff2", "fonts/barlow-semi-condensed-600.woff2",
  ...["app", "elm", "fake-elm", "pids", "poller", "settings", "ui", "derive", "relevance", "coolant", "battery", "trip", "gear", "airflow",
    "alerts", "tiles", "tile-map", "tile-updaters", "speed-cluster", "spark", "format", "sensors-sheet"].map((m) => `js/${m}.js`),
  ...["geo", "hazards", "curves", "limits", "drive-alerts", "matcher", "gps", "fake-drive", "speech", "pack", "map", "drive-view",
    "providers/osm", "providers/weather", "providers/tomtom", "providers/tolls"].map((m) => `js/drive/${m}.js`),
  ...["rows", "recorder", "trip-store", "export", "trips-sheet", "motion", "replay", "slice", "bridge-trips", "bridge-rec"].map((m) => `js/log/${m}.js`),
  "vendor/maplibre-gl.js", "vendor/maplibre-gl.css", "js/version.js", "js/bridge-transport.js", "js/big-view.js", "js/fuelcal.js", "js/analysis.js", "js/db.js", "js/mode06.js"];
const isTile = (url) => url.hostname === "tiles.openfreemap.org";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== TILES).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
let tilePuts = 0;
async function tileFetch(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) { await cache.put(req, res.clone()); if (++tilePuts % 50 === 0) trimTiles(cache).catch(() => {}); }
  return res;
}
/** Region packs: network first so a refresh really refreshes; cached copy only when offline. */
async function packFetch(req) {
  const cache = await caches.open(VERSION);
  try { const res = await fetch(req); if (res.ok) await cache.put(req, res.clone()); return res; }
  catch (err) { const hit = await cache.match(req); if (hit) return hit; throw err; }
}
async function trimTiles(cache) {
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - TILE_LIMIT))) await cache.delete(k);
}

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (isTile(url)) { e.respondWith(tileFetch(e.request)); return; }
  if (url.origin !== location.origin) return;
  if (url.pathname.includes("/packs/") || url.pathname.endsWith("/version.json")) { e.respondWith(packFetch(e.request)); return; }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit ?? fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return res;
  })));
});
