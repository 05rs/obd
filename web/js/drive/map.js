// MapLibre wrapper: heading-up follow mode with speed-based zoom, puck, accuracy ring, path and hazard pins.
const STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
const HOME = [77.04, 28.47];
const PUCK_OFFSET_PX = 70;
const KIND_COLOR = { camera: "#fbb315", anpr: "#9aa3b2", police: "#fbb315", breaker: "#9aa3b2", curve: "#9aa3b2", roadworks: "#fbb315", accident: "#e0393b", jam: "#e0393b", toll: "#338ced", rain: "#338ced", other: "#9aa3b2" };

export function zoomFor(speedKmh) {
  const v = speedKmh ?? 0;
  return v < 20 ? 17 : v < 50 ? 16.2 : v < 80 ? 15.4 : v < 110 ? 14.8 : 14.2;
}

function puckElement() {
  const el = document.createElement("div");
  el.className = "puck";
  el.innerHTML = `<svg viewBox="0 0 40 40" width="40" height="40"><path d="M20 4 L32 34 L20 27 L8 34 Z" fill="#f2f4f8" stroke="#0b0d11" stroke-width="2" stroke-linejoin="round"/></svg>`;
  return el;
}

export class DriveMap {
  constructor(container, { styleUrl = STYLE_URL, animate = true } = {}) {
    this.headingUp = true; this.autoZoom = true; this.lastFix = null; this.animate = animate; this.followed = false;
    this.map = new maplibregl.Map({ container, style: styleUrl, center: HOME, zoom: 15, attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false });
    this.map.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: "metric" }), "bottom-left");
    // Screen-relative rotation: heading-up shows the arrow pointing up; north-up rotates it by the heading.
    this.puck = new maplibregl.Marker({ element: puckElement(), rotationAlignment: "viewport" }).setLngLat(HOME).addTo(this.map);
    if (typeof ResizeObserver !== "undefined") { this.ro = new ResizeObserver(() => this.map.resize()); this.ro.observe(container); }
    this.map.on("dragstart", () => { this.autoZoom = false; this.onModeChange?.(); });
    this.map.on("wheel", () => { this.autoZoom = false; this.onModeChange?.(); });
    this.map.on("zoomstart", (e) => { if (e.originalEvent) { this.autoZoom = false; this.onModeChange?.(); } });
    this.ready = new Promise((resolve, reject) => {
      this.map.once("load", resolve);
      // Only a WebGL or style failure is fatal; slow tile/glyph fetches just delay readiness.
      this.map.on("error", (e) => { const msg = e?.error?.message ?? ""; if (!this.map.loaded() && /webgl|style/i.test(msg)) reject(e.error); });
    }).then(() => this.addLayers());
  }

  addLayers() {
    const m = this.map;
    if (m.getLayer("background")) m.setPaintProperty("background", "background-color", "#0b0d11");
    m.addSource("accuracy", { type: "geojson", data: point(HOME) });
    m.addLayer({ id: "accuracy", type: "circle", source: "accuracy", paint: { "circle-radius": 10, "circle-color": "rgba(242,244,248,.10)", "circle-stroke-color": "rgba(242,244,248,.25)", "circle-stroke-width": 1 } });
    m.addSource("path", { type: "geojson", data: { type: "Feature", geometry: { type: "LineString", coordinates: [] } } });
    m.addLayer({ id: "path", type: "line", source: "path", paint: { "line-color": "#c7d0df", "line-width": 6, "line-opacity": .55 }, layout: { "line-cap": "round", "line-join": "round" } });
    m.addSource("hazards", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    m.addLayer({ id: "hazards", type: "circle", source: "hazards", paint: {
      "circle-radius": ["case", ["get", "nearest"], 11, 8], "circle-color": "#14171d",
      "circle-stroke-width": ["case", ["get", "nearest"], 3, 2], "circle-stroke-color": ["get", "color"] } });
    m.addLayer({ id: "hazard-labels", type: "symbol", source: "hazards", layout: { "text-field": ["get", "glyph"], "text-size": 11, "text-font": ["Noto Sans Bold"], "text-allow-overlap": true }, paint: { "text-color": ["get", "color"] } });
  }

  setFix(fix, { heading, speedKmh }) {
    this.lastFix = fix;
    const lngLat = [fix.lon, fix.lat];
    this.puck.setLngLat(lngLat);
    if (heading != null) this.puck.setRotation(this.headingUp ? 0 : heading);
    const opts = { center: lngLat, duration: 900, easing: (t) => t, offset: [0, this.headingUp ? PUCK_OFFSET_PX : 0] };
    if (this.headingUp && heading != null) opts.bearing = heading;
    if (!this.headingUp) opts.bearing = 0;
    if (this.autoZoom) opts.zoom = zoomFor(speedKmh);
    if (this.animate && this.followed) this.map.easeTo(opts); else this.map.jumpTo(opts);
    this.followed = true;
    if (this.map.getSource("accuracy")) {
      this.map.getSource("accuracy").setData(point(lngLat));
      const mpp = (78271.516 * Math.cos((fix.lat * Math.PI) / 180)) / 2 ** this.map.getZoom(); // 512 px tiles
      this.map.setPaintProperty("accuracy", "circle-radius", Math.max(6, Math.min(80, (fix.accuracyM ?? 10) / mpp)));
    }
  }

  setPath(points) {
    this.map.getSource("path")?.setData({ type: "Feature", geometry: { type: "LineString", coordinates: points.map((p) => [p.lon, p.lat]) } });
  }

  setHazards(rows) {
    const features = rows.filter((r) => r.hazard.kind !== "rain").map((r, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: [r.hazard.lon, r.hazard.lat] },
      properties: { kind: r.hazard.kind, color: KIND_COLOR[r.hazard.kind] ?? KIND_COLOR.other, glyph: GLYPH[r.hazard.kind] ?? "!", nearest: i === 0 } }));
    this.map.getSource("hazards")?.setData({ type: "FeatureCollection", features });
  }

  /** Cycle: heading-up + auto zoom → north-up → back. */
  toggleMode() {
    if (this.headingUp && this.autoZoom) this.headingUp = false;
    else { this.headingUp = true; this.autoZoom = true; }
    if (this.lastFix) this.setFix(this.lastFix, { heading: this.lastHeading, speedKmh: this.lastSpeed });
    this.onModeChange?.();
  }
  modeLabel() { return this.headingUp ? (this.autoZoom ? "Heading up, auto zoom" : "Heading up") : "North up"; }
  remember(heading, speedKmh) { this.lastHeading = heading; this.lastSpeed = speedKmh; }
  resize() { this.map.resize(); }
  destroy() { this.ro?.disconnect(); this.map.remove(); }
}

const GLYPH = { camera: "C", anpr: "A", police: "P", breaker: "B", curve: "S", roadworks: "W", accident: "!", jam: "J", toll: "₹", other: "?" };
const point = (lngLat) => ({ type: "Feature", geometry: { type: "Point", coordinates: lngLat } });
