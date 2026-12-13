// Demo route and hazard pack for `?mock=1&gps=1`: a synthetic NH 48-like road south-west of Gurugram. All data invented.
import { destination } from "./geo.js";
import { pointAlong } from "./gps.js";
import { polylineLengthM, bearingDeg } from "./geo.js";
import { buildIndex, matchFix, pathAhead } from "./matcher.js";

const START = { lat: 28.47, lon: 77.04 }, HEADING = 225;

/** ~15 km: long straights, one sharp right-hander, a gentle S-bend. */
export function demoTrack() {
  const pts = [START];
  let p = START, h = HEADING;
  const go = (d, step = 100) => { for (let i = 0; i < d; i += step) { p = destination(p, h, step); pts.push(p); } };
  const arc = (deg, r) => { const steps = Math.abs(deg) / 5; for (let i = 0; i < steps; i++) { h += deg / steps; p = destination(p, h, (Math.abs(deg) * Math.PI / 180 * r) / steps); pts.push(p); } };
  go(4000); arc(12, 600); go(2500); arc(-12, 600); go(2000);
  arc(90, 90);                                  // the sharp right-hander
  go(1500); arc(-90, 400); go(4500);
  return pts;
}

const cam = ({ lat, lon, heading }) => ({ lat, lon, bearing: Math.round(heading) });
const pos = ({ lat, lon }) => ({ lat, lon });

/** Hazards placed by distance along the track. */
export function demoPack() {
  const track = demoTrack();
  const at = (alongM, side = 0) => { const p = pointAlong(track, alongM); const q = destination(p, (p.heading + 90) % 360, side); return { lat: q.lat, lon: q.lon, heading: p.heading }; };
  const toll = { ...pos(at(6500, 6)), name: "Kherki Daula (demo)", nh: "NH 48", car_single: 95, car_return: 140, car_monthly: 3100 };
  return {
    meta: { id: "demo-nh48", name: "Demo NH 48", built: "2026-12-13", demo: true },
    ways: [{ id: 1, highway: "trunk", ref: "NH 48", name: "Delhi–Jaipur Highway", maxspeed: "80", oneway: true, nodes: track.map((_, i) => i + 1), points: track }],
    hazards: [
      { id: "demo-cam-1", kind: "camera", ...cam(at(2500, 5)), data: { limit: 80 }, source: "demo", confidence: 0.8 },
      { id: "demo-breaker-1", kind: "breaker", ...pos(at(4000, 0)), data: { slowTo: 20, type: "hump" }, source: "demo", confidence: 0.75 },
      { id: "demo-works-1", kind: "roadworks", ...pos(at(9800, 4)), data: { description: "1 lane closed" }, source: "demo", confidence: 0.9 },
      { id: "demo-cam-2", kind: "camera", ...cam(at(12_500, 5)), data: { limit: 80 }, source: "demo", confidence: 0.8 },
      { id: "demo-breaker-2", kind: "breaker", ...pos(at(14_200, 0)), data: { slowTo: 20, type: "table" }, source: "demo", confidence: 0.75 },
    ],
    tolls: [toll],
  };
}

/** A replay track taken from a real pack: the longest way whose ref matches, extended along connected roads. */
export function trackFromPack(pack, refPattern = /NH\s?48\b/i, { maxM = 40_000 } = {}) {
  const all = (pack?.ways ?? []).filter((w) => w.points?.length > 1);
  let ways = all.filter((w) => refPattern.test(w.ref ?? ""));
  if (!ways.length) ways = all.filter((w) => w.highway === "motorway" || w.highway === "trunk");
  if (!ways.length) return null;
  const start = ways.reduce((a, b) => (polylineLengthM(b.points) > polylineLengthM(a.points) ? b : a));
  const index = buildIndex(pack.ways);
  const m = matchFix(index, { ...start.points[0], heading: bearingDeg(start.points[0], start.points[1]) });
  return m ? pathAhead(index, m, { maxM }).points : start.points;
}
