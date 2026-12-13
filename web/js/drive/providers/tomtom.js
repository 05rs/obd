// TomTom Traffic Incidents (v5) and Snap-to-Roads speed limits. Key-gated: nothing is requested without a key.
import { makeHazard } from "../hazards.js";

const KIND_BY_CATEGORY = { 1: "accident", 6: "jam", 7: "roadworks", 8: "roadworks", 9: "roadworks", 14: "accident" };
const FIELDS = "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description,code},roadNumbers,delay,length}}}";

export function incidentsUrl(bbox, key) {
  if (!key) throw new Error("TomTom key required");
  const { minLon, minLat, maxLon, maxLat } = bbox;
  return `https://api.tomtom.com/traffic/services/5/incidentDetails?key=${encodeURIComponent(key)}&bbox=${minLon},${minLat},${maxLon},${maxLat}&fields=${encodeURIComponent(FIELDS)}&language=en-GB&timeValidityFilter=present`;
}

export function parseIncidents(json) {
  return (json?.incidents ?? []).map((f, i) => {
    const c = f.geometry?.type === "Point" ? f.geometry.coordinates : f.geometry?.coordinates?.[0];
    if (!c) return null;
    const p = f.properties ?? {};
    return makeHazard({ id: `tt-${p.id ?? i}`, kind: KIND_BY_CATEGORY[p.iconCategory] ?? "other", lat: c[1], lon: c[0], source: "tomtom", confidence: 0.9,
      data: { description: p.events?.[0]?.description ?? null, category: p.iconCategory ?? null, delaySec: p.delay ?? null, road: p.roadNumbers?.[0] ?? null, lengthM: p.length ?? null } });
  }).filter(Boolean);
}

export function snapUrl(points, key) {
  if (!key) throw new Error("TomTom key required");
  const pts = points.map((p) => `${p.lat},${p.lon}`).join(";");
  return `https://api.tomtom.com/snapToRoads/1/snapToRoads?key=${encodeURIComponent(key)}&points=${encodeURIComponent(pts)}&fields=${encodeURIComponent("{route{properties{speedLimit,roadName}}}")}`;
}

export function parseSnapLimits(json) {
  return (json?.route ?? []).map((r) => {
    const raw = r.properties?.speedLimit ?? "", n = parseFloat(raw);
    const kmh = Number.isNaN(n) ? null : /mph/i.test(raw) ? Math.round(n * 1.609344) : Math.round(n);
    return { kmh, roadName: r.properties?.roadName ?? null };
  });
}
