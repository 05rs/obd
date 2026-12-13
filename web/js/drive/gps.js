// Position sources: the browser's Geolocation API, and a replay source for demos. Fix = {lat, lon, speedKmh, heading, accuracyM, ts}.
import { haversineM, bearingDeg, polylineLengthM } from "./geo.js";

const MIN_MOVE_M = 5;

export function headingFromFixes(prev, cur) {
  if (!prev) return null;
  return haversineM(prev, cur) >= MIN_MOVE_M ? bearingDeg(prev, cur) : null;
}

export class BrowserGps {
  static supported() { return typeof navigator !== "undefined" && "geolocation" in navigator; }
  constructor() { this.id = null; this.prev = null; this.anchor = null; }
  start(onFix, onError) {
    this.id = navigator.geolocation.watchPosition((pos) => {
      const c = pos.coords;
      const fix = { lat: c.latitude, lon: c.longitude, accuracyM: c.accuracy, ts: pos.timestamp,
        speedKmh: c.speed == null || Number.isNaN(c.speed) ? null : c.speed * 3.6,
        heading: c.heading == null || Number.isNaN(c.heading) ? null : c.heading };
      if (fix.heading == null) {
        const derived = headingFromFixes(this.anchor, fix);
        fix.heading = derived ?? this.prev?.heading ?? null;
        if (derived != null || !this.anchor) this.anchor = fix;   // keep the anchor until we have moved 5 m
      } else this.anchor = fix;
      this.prev = fix;
      onFix(fix);
    }, (err) => onError?.(err), { enableHighAccuracy: true, maximumAge: 1000, timeout: 15_000 });
  }
  stop() { if (this.id != null) navigator.geolocation.clearWatch(this.id); this.id = null; }
}

/** Point and heading at a distance along a track. */
export function pointAlong(track, alongM) {
  let acc = 0;
  for (let i = 1; i < track.length; i++) {
    const seg = haversineM(track[i - 1], track[i]);
    if (acc + seg >= alongM) {
      const t = seg === 0 ? 0 : (alongM - acc) / seg, a = track[i - 1], b = track[i];
      return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t, heading: bearingDeg(a, b) };
    }
    acc += seg;
  }
  const a = track[track.length - 2], b = track[track.length - 1];
  return { ...b, heading: bearingDeg(a, b) };
}

/** Replays `track` at the speed reported by speedKmh() (the simulated car), once a second, looping. */
export class FakeGps {
  constructor({ track, speedKmh, intervalMs = 1000, accuracyM = 4 }) {
    this.track = track; this.speedKmh = speedKmh; this.intervalMs = intervalMs; this.accuracyM = accuracyM;
    this.alongM = 0; this.total = polylineLengthM(track); this.timer = null;
  }
  start(onFix) { this.onFix = onFix; this.timer = setInterval(() => this.step(), this.intervalMs); this.step(); }
  stop() { clearInterval(this.timer); this.timer = null; }
  step() {
    if (!this.total || this.track.length < 2) return;
    const v = this.speedKmh() ?? 0, next = this.alongM + (v / 3.6) * (this.intervalMs / 1000), looped = next >= this.total;
    this.alongM = next % this.total;
    const p = pointAlong(this.track, this.alongM);
    this.onFix({ lat: p.lat, lon: p.lon, heading: p.heading, speedKmh: v, accuracyM: this.accuracyM, ts: Date.now(), looped });
  }
}
