// Speed-limit resolution: provider > OSM maxspeed > MoRTH-style default by road class. Pure.
export const DEFAULT_LIMITS = Object.freeze({
  motorway: 120, motorway_link: 60, trunk: 100, trunk_link: 60, primary: 80, primary_link: 50, secondary: 80, secondary_link: 50,
  tertiary: 60, tertiary_link: 40, unclassified: 60, residential: 50, living_street: 30, service: 30,
});
const ZONES = Object.freeze({ "IN:urban": 50, "IN:rural": 80, "IN:motorway": 120, "IN:trunk": 100, "IN:nh": 100, "IN:sh": 80 });
const MPH_TO_KMH = 1.609344;
const OVER_LIMIT_CRIT_KMH = 10;

export function parseMaxspeed(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (s === "" || s === "none" || s === "signals" || s === "variable") return null;
  if (ZONES[s] != null) return ZONES[s];
  const m = /^(\d+(?:\.\d+)?)\s*(mph|km\/h|kph)?$/i.exec(s);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return Math.round(m[2]?.toLowerCase() === "mph" ? n * MPH_TO_KMH : n);
}

export function resolveLimit({ provider = null, osmMaxspeed = null, highway = null } = {}) {
  if (provider != null) return { kmh: provider, source: "provider" };
  const osm = parseMaxspeed(osmMaxspeed);
  if (osm != null) return { kmh: osm, source: "osm" };
  if (highway && DEFAULT_LIMITS[highway] != null) return { kmh: DEFAULT_LIMITS[highway], source: "default" };
  return null;
}

export function overLimit(speedKmh, limitKmh) {
  if (speedKmh == null || limitKmh == null) return null;
  if (speedKmh > limitKmh + OVER_LIMIT_CRIT_KMH) return "crit";
  return speedKmh > limitKmh ? "warn" : "ok";
}
