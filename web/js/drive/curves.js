// Sharp-curve detection from road geometry. Pure.
import { toXY, haversineM } from "./geo.js";

const G = 9.81, LATERAL_G = 0.25;
const DEFAULTS = Object.freeze({ minRadiusM: 150, stepM: 20, chordM: 40 });

/** Circumradius (m) of the circle through three points; Infinity when collinear. */
export function radiusFromThree(a, b, c) {
  const A = toXY(a, b), C = toXY(c, b);
  const ab = Math.hypot(A.x, A.y), bc = Math.hypot(C.x, C.y), ca = Math.hypot(C.x - A.x, C.y - A.y);
  const cross = A.x * C.y - A.y * C.x; // twice the signed area
  if (Math.abs(cross) < 1e-6) return Infinity;
  return (ab * bc * ca) / (2 * Math.abs(cross));
}

/** Comfortable speed for a radius at 0.25 g lateral, rounded to 5 km/h. */
export const safeSpeedKmh = (radiusM) => Math.round((Math.sqrt(LATERAL_G * G * radiusM) * 3.6) / 5) * 5;

/** Resample a polyline every `stepM` metres; returns [{lat, lon, alongM}]. */
export function resample(points, stepM) {
  if (points.length === 0) return [];
  const out = [{ ...points[0], alongM: 0 }];
  let carry = 0, along = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], len = haversineM(a, b);
    let d = stepM - carry;
    while (d <= len) {
      const t = d / len;
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t, alongM: along + d });
      d += stepM;
    }
    carry = (carry + len) % stepM;
    along += len;
  }
  return out;
}

/** [{lat, lon, alongM, radiusM, direction: "left"|"right", safeKmh}] for bends tighter than minRadiusM. */
export function findSharpCurves(points, opts = {}) {
  const { minRadiusM, stepM, chordM } = { ...DEFAULTS, ...opts };
  const s = resample(points, stepM), k = Math.max(1, Math.round(chordM / stepM));
  const hits = [];
  for (let i = k; i < s.length - k; i++) {
    const r = radiusFromThree(s[i - k], s[i], s[i + k]);
    if (r >= minRadiusM) continue;
    const A = toXY(s[i - k], s[i]), C = toXY(s[i + k], s[i]);
    const cross = (-A.x) * (C.y) - (-A.y) * (C.x); // (b−a) × (c−b)
    hits.push({ i, r, direction: cross < 0 ? "right" : "left" });
  }
  const curves = [];
  for (const h of hits) {
    const last = curves[curves.length - 1];
    if (last && h.i - last.lastI <= 2) { last.lastI = h.i; if (h.r < last.r) Object.assign(last, { r: h.r, i: h.i, direction: h.direction }); }
    else curves.push({ ...h, lastI: h.i });
  }
  return curves.map(({ i, r, direction }) => Object.freeze({ lat: s[i].lat, lon: s[i].lon, alongM: s[i].alongM, radiusM: Math.round(r), direction, safeKmh: safeSpeedKmh(r) }));
}
