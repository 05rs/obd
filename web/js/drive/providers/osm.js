// Overpass JSON → ways (geometry + tags we need) and hazards (cameras, breakers, toll booths). Pure.
import { makeHazard } from "../hazards.js";
import { parseMaxspeed } from "../limits.js";

const CALMING_SLOW_TO = { bump: 20, hump: 20, table: 30, cushion: 30, chicane: 30, choker: 30, rumble_strip: 40, island: 30 };
const ROAD_CLASSES = new Set(["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential"]);

function nodeHazard(el) {
  const t = el.tags ?? {}, base = { id: `n${el.id}`, lat: el.lat, lon: el.lon };
  const bearing = /^\d+(\.\d+)?$/.test(t.direction ?? "") ? Number(t.direction) % 360 : null;
  if (t.highway === "speed_camera") return makeHazard({ ...base, kind: "camera", bearing, confidence: 0.8, data: { limit: parseMaxspeed(t.maxspeed) } });
  if (t.man_made === "surveillance" && (t["surveillance:zone"] === "traffic" || t["surveillance:type"] === "ALPR"))
    return makeHazard({ ...base, kind: "anpr", bearing, confidence: 0.5, data: { limit: null } });
  if (t.traffic_calming && CALMING_SLOW_TO[t.traffic_calming] != null)
    return makeHazard({ ...base, kind: "breaker", confidence: 0.75, data: { slowTo: CALMING_SLOW_TO[t.traffic_calming], type: t.traffic_calming } });
  if (t.barrier === "toll_booth") return makeHazard({ ...base, kind: "toll", confidence: 0.8, data: { name: t.name ?? null, operator: t.operator ?? null } });
  return null;
}

function way(el) {
  const t = el.tags ?? {};
  if (!ROAD_CLASSES.has(t.highway) || !el.geometry?.length) return null;
  const reversed = t.oneway === "-1", points = el.geometry.map((g) => ({ lat: g.lat, lon: g.lon })), nodes = el.nodes ?? [];
  if (points.length < 2) return null;
  return { id: el.id, highway: t.highway, ref: t.ref ?? null, name: t.name ?? null, maxspeed: t.maxspeed ?? null,
    oneway: reversed || t.oneway === "yes" || t.oneway === "1" || t.oneway === "true" || t.junction === "roundabout",
    nodes: reversed ? [...nodes].reverse() : nodes, points: reversed ? points.reverse() : points };
}

export function parseOverpass(json) {
  const ways = [], hazards = [];
  for (const el of json?.elements ?? []) {
    if (el.type === "node") { const h = nodeHazard(el); if (h) hazards.push(h); }
    else if (el.type === "way") { const w = way(el); if (w) ways.push(w); }
  }
  return { ways, hazards };
}
