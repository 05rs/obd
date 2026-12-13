// Spherical geometry helpers for the drive view. Points are {lat, lon} in degrees; distances in metres. Pure.
export const EARTH_R = 6371008.8;
const RAD = Math.PI / 180, DEG = 180 / Math.PI;
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export function haversineM(a, b) {
  const dLat = (b.lat - a.lat) * RAD, dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a, b) {
  const φ1 = a.lat * RAD, φ2 = b.lat * RAD, dλ = (b.lon - a.lon) * RAD;
  const y = Math.sin(dλ) * Math.cos(φ2), x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return (Math.atan2(y, x) * DEG + 360) % 360;
}

export function destination(a, bearing, distM) {
  const δ = distM / EARTH_R, θ = bearing * RAD, φ1 = a.lat * RAD, λ1 = a.lon * RAD;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: φ2 * DEG, lon: ((λ2 * DEG + 540) % 360) - 180 };
}

export const angleDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
export const compassName = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

/** Local flat projection (metres) around an origin; good to a few km. */
export const toXY = (p, o) => ({ x: (p.lon - o.lon) * RAD * EARTH_R * Math.cos(o.lat * RAD), y: (p.lat - o.lat) * RAD * EARTH_R });

export function polylineLengthM(line) {
  let s = 0;
  for (let i = 1; i < line.length; i++) s += haversineM(line[i - 1], line[i]);
  return s;
}

export const segmentBearingAt = (line, i) => bearingDeg(line[Math.min(i, line.length - 2)], line[Math.min(i + 1, line.length - 1)]);

/** Closest point on a polyline: {distM, index (segment), t (0..1), point, alongM (from the start)}. */
export function snapToPolyline(pt, line) {
  if (line.length === 1) return { distM: haversineM(pt, line[0]), index: 0, t: 0, point: line[0], alongM: 0 };
  const o = pt, P = { x: 0, y: 0 };
  let best = null, along = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const A = toXY(line[i], o), B = toXY(line[i + 1], o);
    const dx = B.x - A.x, dy = B.y - A.y, len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
    const qx = A.x + t * dx, qy = A.y + t * dy, d = Math.hypot(qx, qy);
    const segLen = Math.sqrt(len2);
    if (!best || d < best.distM) best = { distM: d, index: i, t, alongM: along + t * segLen, point: lerp(line[i], line[i + 1], t) };
    along += segLen;
  }
  return best;
}

const lerp = (a, b, t) => ({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
