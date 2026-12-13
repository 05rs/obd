// Typographic tile: label (◇ when derived), value + unit, sub-line, thin bar (plain | centred | marker | none).
import { fmtValue } from "./format.js";

const clampPct = (x) => Math.max(0, Math.min(100, x));

export class Tile {
  /** spec: {key, label, unit, derived?, digits?, bar?: {kind, lo, hi, centre?, marker?}} — bar numbers may be functions of settings. */
  constructor(spec, settings) {
    this.spec = { ...spec, unit: typeof spec.unit === "function" ? spec.unit(settings) : spec.unit };
    spec = this.spec;
    this.bar = resolveBar(spec.bar, settings);
    this.el = document.createElement("div");
    this.el.className = "tile stale";
    this.el.dataset.key = spec.key;
    const barHtml = this.bar.kind === "none" ? "" : `<div class="t-bar ${this.bar.kind}"><i class="fill"></i>${this.bar.kind === "marker" ? '<i class="mark"></i>' : ""}</div>`;
    this.el.innerHTML = `<div class="t-label">${spec.label}${spec.derived ? '<i class="dx" title="calculated from other sensors">◇</i>' : ""}</div>
      <div class="t-value"><b>–</b><small>${spec.unit}</small><span class="t-right"></span></div>
      <div class="t-sub"></div>${barHtml}`;
    this.num = this.el.querySelector(".t-value b");
    this.sub = this.el.querySelector(".t-sub");
    this.right = this.el.querySelector(".t-right");
    this.fill = this.el.querySelector(".fill");
    this.mark = this.el.querySelector(".mark");
    if (this.mark && this.bar.marker != null) this.mark.style.left = `${this.pct(this.bar.marker)}%`;
  }

  pct(v) { return clampPct(((v - this.bar.lo) / (this.bar.hi - this.bar.lo)) * 100); }

  update({ value, text, sub = "", right = "", status = null, lit = true, marker } = {}) {
    this.num.textContent = text ?? fmtValue(value, this.spec.unit, this.spec.digits);
    this.sub.textContent = sub;
    this.right.textContent = right;
    this.el.classList.toggle("stale", value == null);
    this.el.classList.toggle("dim", !lit && !(status === "warn" || status === "crit"));
    if (status && status !== "ok") this.el.dataset.status = status; else delete this.el.dataset.status;
    if (marker != null && this.mark) this.mark.style.left = `${this.pct(marker)}%`;
    this.drawBar(value);
  }

  drawBar(value) {
    if (!this.fill) return;
    if (this.bar.kind === "centred") {
      const c = this.pct(this.bar.centre ?? 0), p = value == null ? c : this.pct(value);
      this.fill.style.left = `${Math.min(c, p)}%`;
      this.fill.style.width = `${Math.abs(p - c)}%`;
      return;
    }
    this.fill.style.width = value == null ? "0%" : `${this.pct(value)}%`;
  }

  setAlert(level) { if (level) this.el.dataset.alert = level; else delete this.el.dataset.alert; }
}

function resolveBar(bar, settings) {
  if (!bar) return { kind: "none" };
  const num = (x) => (typeof x === "function" ? x(settings) : x);
  return { kind: bar.kind, lo: num(bar.lo), hi: num(bar.hi), centre: num(bar.centre), marker: num(bar.marker) };
}
