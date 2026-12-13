// Hazard alert scheduling and wording (footer + speech). Immutable state. Pure.
export const ALERT_RULES = Object.freeze({
  camera: { firstM: 500, repeatM: 200 }, anpr: { firstM: 500 }, police: { firstM: 500 }, breaker: { firstM: 300 }, curve: { firstM: 400 },
  roadworks: { firstM: 1000 }, accident: { firstM: 1000 }, jam: { firstM: 1000 }, toll: { firstM: 2000 }, rain: { firstM: 5000 }, other: { firstM: 500 },
});
const COOLDOWN_MS = 4000;
export const INITIAL_ALERTS = Object.freeze({ fired: {}, lastAt: -Infinity });

export function fmtDist(m) {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  if (m < 10_000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000)} km`;
}
const speechDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} metres` : m < 10_000 ? `${(m / 1000).toFixed(1)} kilometres` : `${Math.round(m / 1000)} kilometres`);
const rule = (kind) => ALERT_RULES[kind] ?? ALERT_RULES.other;
const isSpeeding = (hazard, ctx) => { const limit = hazard.data.limit ?? ctx.limitKmh; return limit != null && ctx.speedKmh != null && Math.round(ctx.speedKmh) > limit; };

/** {title, body, speech, level} for a hazard at a distance. */
export function alertText(hazard, distM, ctx = {}) {
  const d = hazard.data, dist = fmtDist(distM), sd = speechDist(distM), speed = ctx.speedKmh == null ? null : Math.round(ctx.speedKmh);
  switch (hazard.kind) {
    case "camera": {
      const limit = d.limit ?? ctx.limitKmh, speeding = isSpeeding(hazard, ctx);
      const body = limit != null && speed != null ? `Limit ${limit} km/h, you're at ${speed}.${speeding ? " Slow down." : ""}` : speed != null ? `You're at ${speed}.` : "";
      const speech = `Speed camera in ${sd}.` + (limit != null && speed != null ? ` Limit ${limit}, you are at ${speed}.${speeding ? " Slow down." : ""}` : "");
      return { title: `Speed camera in ${dist}`, body, speech, level: speeding ? "warn" : "info" };
    }
    case "anpr": return { title: `Traffic camera in ${dist}`, body: "number-plate camera", speech: `Traffic camera in ${sd}.`, level: "info" };
    case "police": return { title: `Police check in ${dist}`, body: "", speech: `Police check in ${sd}.`, level: "info" };
    case "breaker": return { title: `Speed breaker in ${dist}`, body: d.slowTo ? `Slow to ${d.slowTo}.` : "", speech: `Speed breaker in ${sd}.${d.slowTo ? ` Slow to ${d.slowTo}.` : ""}`, level: "info" };
    case "curve": return { title: `Sharp curve ${d.direction ?? ""} in ${dist}`.replace("  ", " "), body: d.safeKmh ? `Safe at about ${d.safeKmh} km/h.` : "",
      speech: `Sharp curve ${d.direction ?? ""} in ${sd}.${d.safeKmh ? ` Safe at about ${d.safeKmh}.` : ""}`, level: "info" };
    case "toll": {
      const body = d.name && d.fee != null ? `${d.name} · ₹${d.fee} FASTag` : d.name ?? (d.fee != null ? `₹${d.fee} FASTag` : "");
      return { title: `Toll plaza in ${dist}`, body, speech: `Toll plaza in ${sd}.${d.fee != null ? ` ${d.fee} rupees.` : ""}`, level: "info" };
    }
    case "roadworks": return { title: `Roadworks in ${dist}`, body: d.description ?? "", speech: `Roadworks in ${sd}.`, level: "info" };
    case "accident": return { title: `Accident ahead in ${dist}`, body: d.description ?? "", speech: `Accident ahead in ${sd}.`, level: "warn" };
    case "jam": return { title: `Slow traffic in ${dist}`, body: d.description ?? "", speech: `Slow traffic in ${sd}.`, level: "info" };
    case "rain": return { title: `${d.intensity ?? "Heavy"} rain in ${dist}`, body: d.from ? `from ${d.from}` : "", speech: `${d.intensity ?? "Heavy"} rain in ${sd}.`, level: "info" };
    default: return { title: `Hazard in ${dist}`, body: d.description ?? "", speech: `Hazard in ${sd}.`, level: "info" };
  }
}

/** Decide whether a new alert fires for this tick. Returns {state, alert|null}. */
export function nextAlert(state, rows, ctx) {
  if (ctx.now - state.lastAt < COOLDOWN_MS) return { state, alert: null };
  let pick = null;
  for (const r of rows) {
    const { firstM, repeatM } = rule(r.hazard.kind), f = state.fired[r.hazard.id] ?? { first: false, repeat: false };
    const first = !f.first && r.distM <= firstM;
    const repeat = f.first && !f.repeat && repeatM != null && r.distM <= repeatM && isSpeeding(r.hazard, ctx);
    if ((first || repeat) && (!pick || r.distM < pick.row.distM)) pick = { row: r, repeat };
  }
  if (!pick) return { state, alert: null };
  const id = pick.row.hazard.id, prev = state.fired[id] ?? { first: false, repeat: false };
  const fired = { ...state.fired, [id]: { first: true, repeat: prev.repeat || pick.repeat } };
  const alert = { ...alertText(pick.row.hazard, pick.row.distM, ctx), hazard: pick.row.hazard, distM: pick.row.distM };
  return { state: Object.freeze({ fired, lastAt: ctx.now }), alert };
}

/** The nearest already-announced hazard still ahead, with progress 0→1 towards it; null when none. */
export function activeAlert(state, rows, ctx) {
  const r = rows.find((x) => state.fired[x.hazard.id]?.first);
  if (!r) return null;
  const { firstM } = rule(r.hazard.kind);
  return { ...alertText(r.hazard, r.distM, ctx), hazard: r.hazard, distM: r.distM, progress: Math.max(0, Math.min(1, 1 - r.distM / firstM)) };
}
