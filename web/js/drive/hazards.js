// Unified hazard model and projection onto the road ahead. Pure.
import { snapToPolyline, segmentBearingAt, bearingDeg, haversineM, angleDiff } from "./geo.js";

export const KINDS = Object.freeze(["camera", "anpr", "police", "breaker", "curve", "roadworks", "accident", "jam", "toll", "rain", "other"]);
const DEFAULTS = Object.freeze({ maxAheadM: 20_000, corridorM: 150, headingTolDeg: 60 });
const BEHIND_SLACK_M = 30;

/** Hazard: {id, kind, lat, lon, bearing (direction of travel it applies to, or null), data, source, confidence}. */
export function makeHazard({ id, kind, lat, lon, bearing = null, data = {}, source = "osm", confidence = 0.7 }) {
  return Object.freeze({ id, kind, lat, lon, bearing, data: Object.freeze({ ...data }), source, confidence });
}

/** Rows [{hazard, distM, offsetM}] for hazards within the corridor along `path.points`, nearest first. */
export function projectAhead(path, hazards, opts = {}) {
  const { maxAheadM, corridorM, headingTolDeg } = { ...DEFAULTS, ...opts };
  const pts = path.points;
  if (!pts || pts.length < 2) return [];
  const startBearing = segmentBearingAt(pts, 0);
  const rows = [];
  for (const h of hazards) {
    const s = snapToPolyline(h, pts);
    if (s.distM > corridorM || s.alongM > maxAheadM) continue;
    if (s.index === 0 && s.t === 0 && haversineM(h, pts[0]) > BEHIND_SLACK_M && angleDiff(bearingDeg(h, pts[0]), startBearing) < 90) continue;
    if (h.bearing != null && angleDiff(h.bearing, segmentBearingAt(pts, s.index)) > headingTolDeg) continue;
    rows.push({ hazard: h, distM: s.alongM, offsetM: s.distM });
  }
  return rows.sort((a, b) => a.distM - b.distM);
}
