// Replay a recorded trip through analyseStep, the same function the dashboard runs, and compare with what the car
// screen computed (the `d` rows). Pure: no files, no clock. The CLI in web/tools/replay.js wraps this.
import { INITIAL_ANALYSIS, analyseStep } from "../analysis.js";
import { pickDerived } from "./rows.js";
import { DEFAULTS } from "../settings.js";

const HISTORY_LEN = 300;
export const RAW_COLUMNS = Object.freeze(["RPM", "SPEED", "THROTTLE_POS", "ACCELERATOR_POS_D", "ENGINE_LOAD", "ABSOLUTE_LOAD", "INTAKE_PRESSURE", "COOLANT_TEMP", "FUEL_LEVEL", "CONTROL_MODULE_VOLTAGE"]);

export function parseJsonl(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { rows.push({ k: "bad", line }); }
  }
  return rows;
}

/**
 * @param rows parsed trip rows in file order
 * @param opts { fromS, toS: window in trip seconds; freezeSettings: ignore recorded settings patches; set: settings overrides }
 * @returns { hdr, derived: [{t, m, raw, ...pickDerived}], recorded: d rows, patches, diff }
 */
export function replayTrip(rows, { fromS = null, toS = null, freezeSettings = false, set = {} } = {}) {
  const hdr = rows.find((r) => r.k === "hdr") ?? { settings: {} };
  let settings = { ...DEFAULTS, ...(hdr.settings ?? {}), ...set };
  let state = INITIAL_ANALYSIS, values = {};
  const history = {}, derived = [], recorded = [], patches = [];
  const inWindow = (r) => (fromS == null || r.m >= fromS * 1000) && (toS == null || r.m <= toS * 1000);
  for (const r of rows) {
    if (r.k === "e" && r.e === "settings") {
      const { k, t, m, e, ...patch } = r;
      patches.push({ m, patch });
      if (!freezeSettings) settings = { ...settings, ...patch };
      continue;
    }
    if (r.k === "d") { if (inWindow(r)) recorded.push(r); continue; }
    if (r.k !== "v") continue;
    values = { ...values, ...r.v };
    for (const [name, val] of Object.entries(r.v)) {
      if (val == null) continue;
      const arr = history[name] ?? (history[name] = []);
      arr.push([r.t, val]);
      if (arr.length > HISTORY_LEN) arr.shift();
    }
    const a = analyseStep(state, values, settings, r.t, history);
    state = a.state;
    if (!inWindow(r)) continue;
    const ctx = { v: values, s: settings, d: a.d, air: a.air, trip: a.trip, gear: a.gear, tankL: a.tankL, rangeKm: a.rangeKm, rangeBasis: a.rangeBasis };
    derived.push({ t: r.t, m: r.m, raw: Object.fromEntries(RAW_COLUMNS.map((c) => [c, values[c] ?? null])), ...pickDerived(ctx) });
  }
  return { hdr, derived, recorded, patches, diff: diffDerived(derived, recorded) };
}

/** Per field: how many recorded rows were compared, how many disagree, and the largest numeric gap. */
export function diffDerived(derived, recorded) {
  const byT = new Map(derived.map((d) => [d.t, d]));
  const fields = {};
  let matched = 0;
  for (const rec of recorded) {
    const ours = byT.get(rec.t);
    if (!ours) continue;
    matched++;
    for (const [f, want] of Object.entries(rec)) {
      if (f === "k" || f === "t" || f === "m") continue;
      const got = ours[f], st = fields[f] ?? (fields[f] = { n: 0, mismatches: 0, maxAbs: 0 });
      st.n++;
      if (typeof want === "number" && typeof got === "number") { const gap = Math.abs(want - got); if (gap > 1e-9) { st.mismatches++; st.maxAbs = Math.max(st.maxAbs, gap); } }
      else if (want !== got) st.mismatches++;
    }
  }
  return { matched, unmatched: recorded.length - matched, fields };
}

export function toCsv(derived) {
  if (!derived.length) return "";
  const first = derived[0], dCols = Object.keys(first).filter((k) => k !== "raw");
  const head = [...dCols, ...RAW_COLUMNS].join(",");
  const lines = derived.map((d) => [...dCols.map((c) => fmt(d[c])), ...RAW_COLUMNS.map((c) => fmt(d.raw[c]))].join(","));
  return [head, ...lines].join("\n") + "\n";
}
const fmt = (x) => (x == null ? "" : String(x));
