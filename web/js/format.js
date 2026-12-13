// Number formatting shared by tiles and the speed cluster.
const INT_UNITS = new Set(["", "rpm", "s", "km", "min", "km/h", "%"]);

export function fmtValue(v, unit, digits) {
  if (v == null || Number.isNaN(v)) return "–";
  if (digits != null) return v.toFixed(digits);
  if (INT_UNITS.has(unit)) return String(Math.round(v));
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

export const fmtInt = (v) => (v == null ? "–" : Math.round(v).toLocaleString("en-US"));
export const signed = (v, digits = 1) => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`);
export const fmtClock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = String(m).padStart(2, "0"), ss = String(sec).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
};
