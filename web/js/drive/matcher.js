// Map matching against the region pack: find the way under a GPS fix and build the path ahead. Pure.
import { snapToPolyline, segmentBearingAt, angleDiff, bearingDeg, haversineM } from "./geo.js";

const CELL_DEG = 0.01, MAX_SNAP_M = 60, MAX_TURN_DEG = 100, SAME_REF_BONUS_DEG = 25;
const cellKey = (lat, lon) => `${Math.floor(lat / CELL_DEG)},${Math.floor(lon / CELL_DEG)}`;

/** Spatial grid over way geometry plus node → way connectivity (first/last node only). */
export function buildIndex(ways) {
  const cells = new Map(), byNode = new Map(), byId = new Map();
  for (const w of ways) {
    if (!w.points || w.points.length < 2) continue;
    byId.set(w.id, w);
    const seen = new Set();
    const add = (lat, lon) => { const k = cellKey(lat, lon); if (seen.has(k)) return; seen.add(k); (cells.get(k) ?? cells.set(k, []).get(k)).push(w.id); };
    for (let i = 0; i < w.points.length; i++) {
      const p = w.points[i];
      add(p.lat, p.lon);
      if (i === 0) continue;
      const q = w.points[i - 1], steps = Math.ceil(Math.max(Math.abs(p.lat - q.lat), Math.abs(p.lon - q.lon)) / (CELL_DEG / 2));
      for (let s = 1; s < steps; s++) add(q.lat + ((p.lat - q.lat) * s) / steps, q.lon + ((p.lon - q.lon) * s) / steps);
    }
    if (w.nodes?.length) {
      for (const [nodeId, end] of [[w.nodes[0], "start"], [w.nodes[w.nodes.length - 1], "end"]])
        (byNode.get(nodeId) ?? byNode.set(nodeId, []).get(nodeId)).push({ wayId: w.id, end });
    }
  }
  return Object.freeze({ cells, byNode, byId });
}

function nearbyWayIds(index, lat, lon) {
  const ids = new Set(), i0 = Math.floor(lat / CELL_DEG), j0 = Math.floor(lon / CELL_DEG);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const id of index.cells.get(`${i0 + di},${j0 + dj}`) ?? []) ids.add(id);
  return ids;
}

/** {wayId, index, t, point, distM, forward, bearing} or null when no way is within 60 m. */
export function matchFix(index, fix, { maxDistM = MAX_SNAP_M } = {}) {
  let best = null;
  for (const id of nearbyWayIds(index, fix.lat, fix.lon)) {
    const w = index.byId.get(id), s = snapToPolyline(fix, w.points);
    if (s.distM > maxDistM) continue;
    const segBearing = segmentBearingAt(w.points, s.index);
    const headingPenalty = fix.heading == null ? 0 : Math.min(angleDiff(fix.heading, segBearing), angleDiff(fix.heading, (segBearing + 180) % 360)) / 3;
    const score = s.distM + headingPenalty;
    if (!best || score < best.score) {
      const forward = fix.heading == null ? true : angleDiff(fix.heading, segBearing) <= 90;
      best = { wayId: id, index: s.index, t: s.t, point: s.point, distM: s.distM, forward, bearing: forward ? segBearing : (segBearing + 180) % 360, score };
    }
  }
  return best;
}

/** Follow the matched way in the direction of travel, then the straightest connected way, up to maxM. */
export function pathAhead(index, match, { maxM = 20_000, maxWays = 40 } = {}) {
  const first = index.byId.get(match.wayId);
  const points = [match.point], wayIds = [first.id], visited = new Set([first.id]);
  let total = 0;
  const push = (p) => { const d = haversineM(points[points.length - 1], p); if (d === 0) return true; if (total + d > maxM) return false; points.push(p); total += d; return true; };
  let way = first, forward = match.forward;
  let rest = forward ? way.points.slice(match.index + 1) : way.points.slice(0, match.index + 1).reverse();
  for (const p of rest) if (!push(p)) return finish(points, wayIds, first);
  while (wayIds.length < maxWays) {
    if (!way.nodes?.length) break;
    const endNode = forward ? way.nodes[way.nodes.length - 1] : way.nodes[0];
    const heading = points.length > 1 ? bearingDeg(points[points.length - 2], points[points.length - 1]) : match.bearing;
    let next = null;
    for (const { wayId, end } of index.byNode.get(endNode) ?? []) {
      if (visited.has(wayId)) continue;
      const w = index.byId.get(wayId), fwd = end === "start";
      if (!w || (!fwd && w.oneway)) continue;
      const pts = fwd ? w.points : [...w.points].reverse();
      const turn = angleDiff(heading, bearingDeg(pts[0], pts[1])) - (w.ref && w.ref === first.ref ? SAME_REF_BONUS_DEG : 0);
      if (turn > MAX_TURN_DEG) continue;
      if (!next || turn < next.turn) next = { w, fwd, pts, turn };
    }
    if (!next) break;
    way = next.w; forward = next.fwd; visited.add(way.id); wayIds.push(way.id);
    for (const p of next.pts.slice(1)) if (!push(p)) return finish(points, wayIds, first);
  }
  return finish(points, wayIds, first);
}

const finish = (points, wayIds, first) => Object.freeze({ points, wayIds, ref: first.ref ?? null, name: first.name ?? null, highway: first.highway ?? null });
