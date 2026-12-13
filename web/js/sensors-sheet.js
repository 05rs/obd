// "All sensors" sheet: every supported PID as a plain label/value row, refreshed while open.
import { fmtValue } from "./format.js";
import { FUEL_STATUS_TEXT, OBD_STANDARD_TEXT, SPEC_BY_NAME } from "./pids.js";

const ENUMS = { FUEL_STATUS: FUEL_STATUS_TEXT, OBD_STANDARD: OBD_STANDARD_TEXT };
const ELM = { label: "Adapter voltage", unit: "V" };

function text(name, v) {
  if (v == null) return "–";
  if (ENUMS[name]) return ENUMS[name][v] ?? `code ${v}`;
  const spec = name === "ELM_VOLTAGE" ? ELM : SPEC_BY_NAME[name];
  return `${fmtValue(v, spec.unit)} ${spec.unit}`.trim();
}

export function renderSensors(container, names, values) {
  const rows = [...names].map((n) => {
    const spec = n === "ELM_VOLTAGE" ? ELM : SPEC_BY_NAME[n];
    return `<dt>${spec.label}</dt><dd>${text(n, values[n])}</dd>`;
  });
  container.innerHTML = rows.join("") || `<dt class="muted">No sensors</dt><dd></dd>`;
}
