// Toll plaza pack (NHAI published car fees) lookup. Pure.
import { haversineM } from "../geo.js";

const num = (x) => (x == null || x === "" ? null : Number(x));

/** Rows {name, lat, lon, nh?, car_single, car_return, car_monthly} → frozen plaza list (rows without coordinates dropped). */
export function parseNhaiRows(rows) {
  return Object.freeze(rows.filter((r) => Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lon))).map((r, i) => Object.freeze({
    id: r.id ?? `toll-${i}`, name: r.name, lat: Number(r.lat), lon: Number(r.lon), nh: r.nh ?? null,
    fees: Object.freeze({ car: Object.freeze({ single: num(r.car_single), return: num(r.car_return), monthly: num(r.car_monthly) }) }),
  })));
}

export function nearestToll(pack, pt, radiusM = 300) {
  let best = null, bestD = radiusM;
  for (const p of pack) { const d = haversineM(p, pt); if (d <= bestD) { best = p; bestD = d; } }
  return best;
}

/** Car fee in rupees. FASTag pays the published fee; cash pays double (NHAI rule since 2021). */
export function carFee(plaza, { fastag = true, returnTrip = false } = {}) {
  const base = returnTrip ? plaza.fees.car.return : plaza.fees.car.single;
  if (base == null) return null;
  return fastag ? base : base * 2;
}
