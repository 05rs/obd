// Cut a window out of a trip for a committed regression fixture. --anonymise drops the VIN, the GPS track and positions.
export function sliceRows(rows, { fromS = 0, toS = Infinity, anonymise = false } = {}) {
  const lo = fromS * 1000, hi = toS * 1000;
  const out = [];
  for (const r of rows) {
    if (r.k === "hdr") { out.push(anonymise ? { ...r, vin: null, adapter: null, sliced: { fromS, toS } } : { ...r, sliced: { fromS, toS } }); continue; }
    if (r.k === "lbl") { if (r.ref >= lo && r.ref <= hi) out.push(r); continue; }
    if (r.m == null || r.m < lo || r.m > hi) continue;
    if (anonymise) {
      if (r.k === "g") continue;
      if (r.k === "mo") { const { lat, lon, ...rest } = r; out.push(rest); continue; }
      if (r.k === "fill") { const { odoKm, ...rest } = r; out.push(rest); continue; }
    }
    out.push(r);
  }
  return out;
}
export const toJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
