// Drive view orchestrator: GPS fix → map match → path ahead → hazard rows → panel, map, ahead list, alerts, speech.
import { DriveMap } from "./map.js";
import { buildIndex, matchFix, pathAhead } from "./matcher.js";
import { projectAhead, makeHazard } from "./hazards.js";
import { findSharpCurves } from "./curves.js";
import { resolveLimit, overLimit } from "./limits.js";
import { INITIAL_ALERTS, nextAlert, activeAlert, fmtDist, ALERT_RULES } from "./drive-alerts.js";
import { compassName, destination, haversineM } from "./geo.js";
import { parseNhaiRows, nearestToll, carFee } from "./providers/tolls.js";
import { rainHazards, openMeteoUrl } from "./providers/weather.js";
import { incidentsUrl, parseIncidents, snapUrl, parseSnapLimits } from "./providers/tomtom.js";
import { Tile } from "../tiles.js";
import { COLUMNS } from "../tile-map.js";
import { TILE_UPDATERS } from "../tile-updaters.js";
import { segmentsMarkup, fillSegments } from "../speed-cluster.js";
import { fmtInt } from "../format.js";

const RAIN_EVERY_MS = 15 * 60_000, INCIDENTS_EVERY_MS = 2 * 60_000, SNAP_MIN_MS = 60_000, RAIN_SAMPLES_M = [8_000, 18_000];
const PREFILTER_DEG = 0.003, CURVE_CACHE_MAX = 20;
const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MAX_ROWS = 6, FALLBACK_PATH_M = 2000;
const PANEL_KEYS = ["COOLANT", "BATTERY", "ECONOMY", "RANGE", "DISTANCE"];
const NEXT_TOLL = { key: "NEXT_TOLL", label: "Next toll", unit: "", derived: true };
const ROW_TITLE = { camera: "Speed camera", anpr: "Traffic camera", police: "Police check", breaker: "Speed breaker", curve: "Sharp curve", roadworks: "Roadworks", accident: "Accident", jam: "Slow traffic", toll: "Toll plaza", rain: "Rain", other: "Hazard" };
const ICON = {
  camera: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="12" rx="2"/><circle cx="12" cy="13" r="3.5"/><path d="M9 7l1.5-2h3L15 7"/></svg>',
  breaker: '<svg viewBox="0 0 24 24"><path d="M3 17h3c1-5 11-5 12 0h3"/></svg>',
  curve: '<svg viewBox="0 0 24 24"><path d="M6 20v-7a5 5 0 0 1 5-5h6"/><path d="M14 5l3 3-3 3"/></svg>',
  roadworks: '<svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".6"/></svg>',
  rain: '<svg viewBox="0 0 24 24"><path d="M7 15a4 4 0 0 1 .5-8 5.5 5.5 0 0 1 10.4 1.5A3.3 3.3 0 0 1 17.5 15z"/><path d="M9 18l-1 3M13 18l-1 3M17 18l-1 3"/></svg>',
  toll: '<svg viewBox="0 0 24 24"><path d="M7 5h10M7 9h10M7 5c6 0 6 7 0 7h-1l7 7"/></svg>',
  accident: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v6"/><circle cx="12" cy="16.5" r=".6"/></svg>',
  jam: '<svg viewBox="0 0 24 24"><path d="M4 8h16M4 12h16M4 16h16"/></svg>',
  police: '<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/></svg>',
};

export class DriveView {
  constructor({ root, settings, speech, dash }) {
    this.root = root; this.settings = settings; this.speech = speech; this.dash = dash;
    this.alertState = INITIAL_ALERTS; this.fix = null; this.index = null; this.hazards = []; this.tolls = [];
    this.remote = { incidents: [], limits: new Map(), rain: [], rainAt: 0, incidentsAt: 0, snapWay: null, snapAt: 0, snapDisabled: false };
    this.lastPanel = { limit: null, rows: [] };
    this.curveCache = new Map(); this.obd = null; this.spoken = false; this.onStatus = null;
    this.buildDom();
  }

  buildDom() {
    this.root.innerHTML = `
      <section class="card map-card"><div id="map"></div>
        <div class="chip compass" id="chip-compass">–</div><button class="chip mode" id="chip-mode">Heading up, auto zoom</button>
        <div class="chip road" id="chip-road" hidden></div></section>
      <section class="card ahead"><div class="ahead-h">Ahead on this road</div><ul id="ahead-list"></ul><div class="ahead-empty" id="ahead-empty">No hazards known ahead</div></section>
      <section class="card drive-panel">
        <div class="dp-top">
          <div class="dp-speed"><b id="dp-speed">–</b><small>km/h</small></div>
          <div class="limit-sign" id="limit-sign" data-source=""><b id="limit-val">–</b></div>
          <div class="gear"><div class="gear-box" id="dp-gear">–</div><div class="gear-label">Gear<i class="dx">◇</i></div></div>
        </div>
        <div class="rpm-row"><span>Engine speed</span><span class="rpm-val"><b id="dp-rpm">–</b> rpm</span></div>
        <div class="segments" id="dp-segments">${segmentsMarkup(this.settings)}</div>
        <div class="dp-tiles" id="dp-tiles"></div>
      </section>`;
    const specs = PANEL_KEYS.map((k) => COLUMNS.flatMap((c) => c.slots.flat()).find((t) => t.key === k));
    this.tiles = Object.fromEntries([...specs, NEXT_TOLL].map((spec) => [spec.key, new Tile({ ...spec, bar: spec.key === "NEXT_TOLL" ? undefined : spec.bar }, this.settings)]));
    this.root.querySelector("#dp-tiles").append(...Object.values(this.tiles).map((t) => t.el));
    this.segs = [...this.root.querySelectorAll("#dp-segments .seg b")];
    this.root.querySelector("#chip-mode").onclick = () => this.map?.toggleMode();
  }

  async start({ gpsSource, pack }) {
    this.setPack(pack);
    this.mapReady = false;
    try {
      this.map = new DriveMap(this.root.querySelector("#map"), { animate: !new URLSearchParams(location.search).has("noanim") });
      this.map.onModeChange = () => { this.root.querySelector("#chip-mode").textContent = this.map.modeLabel(); };
      this.map.ready.then(() => { this.mapReady = true; document.body.dataset.map = "ready"; if (this.fix) this.tick(); })
        .catch((err) => { document.body.dataset.map = "error"; this.onStatus?.({ mapError: err?.message ?? String(err) }); });
    } catch (err) { this.map = null; this.onStatus?.({ mapError: err?.message ?? String(err) }); }
    this.gps = gpsSource;
    gpsSource.start((fix) => this.onFix(fix), (err) => this.onStatus?.({ gpsError: err?.message ?? String(err) }));
  }

  stop() {
    this.gps?.stop(); this.gps = null;
    this.map?.destroy(); this.map = null; this.mapReady = false;
    this.fix = null; this.alertState = INITIAL_ALERTS; this.dash.setFooterOverride(null);
  }

  setPack(pack) {
    this.pack = pack ?? { ways: [], hazards: [], tolls: [] };
    this.index = buildIndex(this.pack.ways ?? []);
    this.tolls = parseNhaiRows(this.pack.tolls ?? []);
    const matched = new Set();
    this.hazards = (this.pack.hazards ?? []).map((h) => {
      if (h.kind !== "toll") return makeHazard(h);
      const plaza = nearestToll(this.tolls, h, 500);
      if (plaza) matched.add(plaza.id);
      return makeHazard({ ...h, data: { ...h.data, name: plaza?.name ?? h.data?.name ?? null, fee: plaza ? carFee(plaza) : null } });
    });
    for (const p of this.tolls) if (!matched.has(p.id)) this.hazards.push(makeHazard({ id: p.id, kind: "toll", lat: p.lat, lon: p.lon, source: "nhai", confidence: 0.8, data: { name: p.name, fee: carFee(p) } }));
    this.curveCache.clear();
  }

  onObd(ctx) { this.obd = ctx; this.renderPanel({ speed: ctx.v.SPEED ?? this.fix?.speedKmh ?? null, ...this.lastPanel }); }
  onFix(fix) {
    if (fix.looped) this.alertState = INITIAL_ALERTS;   // demo replay: announce again on the next lap
    this.fix = fix; this.onStatus?.({ gps: fix }); this.tick();
  }
  /** Trip recorder hook: onLog("fix", {fix, wayId, limit}) per fix, onLog("alert", {...}) when an alert is spoken. */
  onLog = null;

  tick() {
    const fix = this.fix;
    if (!fix || !this.index) return;
    const speed = this.obd?.v.SPEED ?? fix.speedKmh ?? null;
    const known = fix.heading ?? this.lastHeading ?? null;   // null = unknown: the matcher must not assume north
    if (fix.heading != null) this.lastHeading = fix.heading;
    const heading = known ?? 0;
    const match = matchFix(this.index, { ...fix, heading: known });
    const path = match ? pathAhead(this.index, match) : { points: [fix, destination(fix, heading, FALLBACK_PATH_M)], wayIds: [], ref: null, name: null, highway: null };
    const way = match ? this.index.byId.get(match.wayId) : null;
    const rows = this.rowsFor(path);
    const limit = resolveLimit({ provider: way ? this.remote.limits.get(way.id) ?? null : null, osmMaxspeed: way?.maxspeed, highway: way?.highway });
    this.lastPanel = { limit, rows };
    if (fix !== this.loggedFix) { this.loggedFix = fix; this.onLog?.("fix", { fix, wayId: match?.wayId ?? null, limit }); }
    this.renderPanel({ speed, limit, rows });
    this.renderAhead(rows);
    if (this.map && this.mapReady) {
      this.map.remember(heading, speed);
      this.map.setFix(fix, { heading, speedKmh: speed });
      this.map.setPath(path.points);
      this.map.setHazards(rows);
    }
    this.root.querySelector("#chip-compass").textContent = `${compassName(heading)} ${Math.round(heading)}°`;
    const road = this.root.querySelector("#chip-road");
    road.hidden = !(path.ref || path.name); road.textContent = path.ref ?? path.name ?? "";
    this.runAlerts(rows, { speedKmh: speed, limitKmh: limit?.kmh ?? null, now: fix.ts ?? Date.now() });
    this.maybeFetchRemote(fix, heading, path);
  }

  rowsFor(path) {
    const pts = path.points;
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const p of pts) { if (p.lat < minLat) minLat = p.lat; if (p.lat > maxLat) maxLat = p.lat; if (p.lon < minLon) minLon = p.lon; if (p.lon > maxLon) maxLon = p.lon; }
    const inBox = (h) => h.lat >= minLat - PREFILTER_DEG && h.lat <= maxLat + PREFILTER_DEG && h.lon >= minLon - PREFILTER_DEG && h.lon <= maxLon + PREFILTER_DEG;
    const all = [...this.hazards.filter(inBox), ...this.remote.incidents.filter(inBox), ...this.curvesFor(path)];
    const here = pts[0];
    const rain = this.remote.rain.map((r) => ({ hazard: r, distM: haversineM(here, r), offsetM: 0 })).filter((r) => r.distM <= 20_000);
    return [...projectAhead(path, all), ...rain].sort((a, b) => a.distM - b.distM).slice(0, MAX_ROWS);
  }

  curvesFor(path) {
    const key = path.wayIds.join(",") || "free";
    if (!this.curveCache.has(key)) {
      const curves = findSharpCurves(path.points).map((c) => makeHazard({ id: `curve-${c.lat.toFixed(4)},${c.lon.toFixed(4)}`, kind: "curve", lat: c.lat, lon: c.lon,
        source: "geometry", confidence: 0.7, data: { direction: c.direction, safeKmh: c.safeKmh, radiusM: c.radiusM } }));
      this.curveCache.set(key, curves);
      if (this.curveCache.size > CURVE_CACHE_MAX) this.curveCache.delete(this.curveCache.keys().next().value);
    }
    return this.curveCache.get(key);
  }

  runAlerts(rows, ctx) {
    const r = nextAlert(this.alertState, rows, ctx);
    this.alertState = r.state;
    if (r.alert) {
      this.spoken = this.speech.speak(r.alert.speech);
      this.onLog?.("alert", { kind: r.alert.hazard.kind, id: r.alert.hazard.id, distM: Math.round(r.alert.distM), title: r.alert.title, level: r.alert.level, speech: r.alert.speech, spoken: this.spoken });
    }
    const active = activeAlert(this.alertState, rows, ctx);
    const right = { off: "Voice off", blocked: "Tap the screen to enable voice", spoken: "Voice alert played", ducked: "Voice alert played (music ducked)", unsupported: "No speech on this device" }[this.spoken] ?? "";
    this.dash.setFooterOverride(active ? { level: active.level === "warn" ? "warn" : "info", title: active.title, body: active.body, progress: active.progress, right } : null);
  }

  renderPanel({ speed, limit, rows }) {
    const q = (id) => this.root.querySelector(id);
    q("#dp-speed").textContent = speed == null ? "–" : String(Math.round(speed));
    const st = overLimit(speed, limit?.kmh);
    if (st && st !== "ok") q(".dp-speed").dataset.status = st; else delete q(".dp-speed").dataset.status;
    q("#limit-val").textContent = limit ? String(limit.kmh) : "–";
    q("#limit-sign").dataset.source = limit?.source ?? "";
    q("#dp-gear").textContent = this.obd?.gear == null ? "–" : String(this.obd.gear);
    q("#dp-rpm").textContent = fmtInt(this.obd?.v.RPM);
    fillSegments(this.segs, this.obd?.v.RPM);
    if (this.obd) for (const k of PANEL_KEYS) { const u = TILE_UPDATERS[k]?.(this.obd); if (u) this.tiles[k].update(u); }
    const toll = rows.find((r) => r.hazard.kind === "toll");
    this.tiles.NEXT_TOLL.update(toll ? { value: toll.hazard.data.fee ?? 0, text: toll.hazard.data.fee != null ? `₹${toll.hazard.data.fee}` : "–", sub: `${toll.hazard.data.name ?? "Toll plaza"} · ${fmtDist(toll.distM)}` }
      : { value: null, text: "–", sub: "none ahead" });
  }

  renderAhead(rows) {
    const ul = this.root.querySelector("#ahead-list");
    this.root.querySelector("#ahead-empty").hidden = rows.length > 0;
    ul.innerHTML = rows.map((r, i) => {
      const h = r.hazard, inRange = r.distM <= (ALERT_RULES[h.kind] ?? ALERT_RULES.other).firstM;
      return `<li class="ahead-row${i === 0 && inRange ? " hot" : ""}" data-kind="${esc(h.kind)}"><i class="ic">${ICON[h.kind] ?? ICON.accident}</i>
        <div class="ar-text"><b>${esc(rowTitle(h))}</b><span>${esc(rowSub(h))}</span></div><div class="ar-dist">${fmtDistParts(r.distM)}</div></li>`;
    }).join("");
  }

  maybeFetchRemote(fix, heading, path) {
    const now = Date.now(), s = this.settings, r = this.remote;
    if (!s.weather) r.rain = [];
    else if (now - r.rainAt > RAIN_EVERY_MS) { r.rainAt = now; this.fetchRain(fix, heading).catch(() => {}); }
    if (!s.tomtomKey) { r.incidents = []; r.limits.clear(); r.snapDisabled = false; return; }
    if (now - r.incidentsAt > INCIDENTS_EVERY_MS) { r.incidentsAt = now; this.fetchIncidents(path).catch(() => {}); }
    const wayId = path.wayIds[0] ?? null;
    if (wayId != null && !r.snapDisabled && wayId !== r.snapWay && !r.limits.has(wayId) && now - r.snapAt > SNAP_MIN_MS) {
      r.snapWay = wayId; r.snapAt = now; this.fetchLimit(fix, wayId).catch(() => {});
    }
  }
  async fetchRain(fix, heading) {
    const samples = await Promise.all(RAIN_SAMPLES_M.map(async (distM) => {
      const p = destination(fix, heading, distM);
      const json = await okJson(await fetch(openMeteoUrl(p.lat.toFixed(3), p.lon.toFixed(3))));
      return { distM, lat: p.lat, lon: p.lon, hourly: json.hourly };
    }));
    this.remote.rain = rainHazards(samples, Date.now());
  }
  async fetchIncidents(path) {
    const lats = path.points.map((p) => p.lat), lons = path.points.map((p) => p.lon), pad = 0.02;
    const bbox = { minLon: (Math.min(...lons) - pad).toFixed(4), minLat: (Math.min(...lats) - pad).toFixed(4), maxLon: (Math.max(...lons) + pad).toFixed(4), maxLat: (Math.max(...lats) + pad).toFixed(4) };
    const res = await fetch(incidentsUrl(bbox, this.settings.tomtomKey));
    if (res.status === 401 || res.status === 403) { this.remote.incidentsAt = Date.now() + 30 * 60_000; this.onStatus?.({ providerError: "TomTom rejected the key" }); return; }
    this.remote.incidents = parseIncidents(await okJson(res));
  }
  async fetchLimit(fix, wayId) {
    const res = await fetch(snapUrl([fix], this.settings.tomtomKey));
    if (res.status === 401 || res.status === 403) { this.remote.snapDisabled = true; return; }
    const [first] = parseSnapLimits(await okJson(res));
    if (first?.kmh) this.remote.limits.set(wayId, first.kmh);
  }

  setVisible(visible) { this.root.hidden = !visible; if (visible) requestAnimationFrame(() => this.map?.resize()); }
}

const okJson = async (res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); };
const rowTitle = (h) => (h.kind === "curve" ? `Sharp curve ${h.data.direction ?? ""}`.trim() : h.kind === "rain" ? `${h.data.intensity ?? "Heavy"} rain` : h.kind === "toll" ? (h.data.name ?? "Toll plaza") : ROW_TITLE[h.kind] ?? "Hazard");
function rowSub(h) {
  const d = h.data;
  switch (h.kind) {
    case "camera": return d.limit != null ? `limit ${d.limit} km/h` : "camera";
    case "anpr": return "number-plate camera";
    case "breaker": return d.slowTo ? `slow to ${d.slowTo}` : "";
    case "curve": return d.safeKmh ? `safe at ~${d.safeKmh}` : "";
    case "toll": return d.fee != null ? `₹${d.fee} FASTag` : "toll plaza";
    case "rain": return d.from ? `from ${d.from}` : "";
    default: return d.description ?? "";
  }
}
const fmtDistParts = (m) => { const [n, u] = fmtDist(m).split(" "); return `<b>${n}</b><small>${u}</small>`; };
