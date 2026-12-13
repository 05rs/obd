// Settings → Trips: list recorded trips, share/download/delete them, label alerts after the drive.
import { buildTripFile, deliver } from "./export.js";
import { labelRow } from "./rows.js";
import { fmtClock } from "../format.js";

const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const LABELS = Object.freeze([["useful", "Useful"], ["false", "False alarm"], ["skip", "Skip"]]);

export function fmtBytes(n) {
  if (n == null) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
export const fmtDate = (ms) => { const d = new Date(ms); return `${d.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

/** One-line summary: "12.3 km · 0.8 L · 15.4 km/L · 42 min · max 87 km/h · 250 KB". */
export function tripSummary(rec) {
  const dur = rec.end ? fmtClock(rec.end - rec.start) : "recording";
  const parts = [`${(rec.km ?? 0).toFixed(1)} km`, `${(rec.fuelL ?? 0).toFixed(1)} L`, rec.kmpl != null ? `${rec.kmpl.toFixed(1)} km/L` : null,
    dur, rec.maxSpeed ? `max ${Math.round(rec.maxSpeed)} km/h` : null, fmtBytes(rec.bytes)];
  return parts.filter(Boolean).join(" · ");
}
/** Where the trip has got to: recording | on phone | shared | on bridge | on computer. */
export const tripState = (rec) => (rec.open ? "recording" : rec.pulled ? "on computer" : rec.bridged ? "on bridge" : rec.exported ? "shared" : "on phone");

export class TripsSheet {
  constructor({ root, store, onHint, onChange }) {
    this.root = root; this.store = store; this.onHint = onHint ?? (() => {}); this.onChange = onChange ?? (() => {});
    this.expanded = null;
    root.addEventListener("click", (e) => this.onClick(e));
  }

  async render() {
    const trips = await this.store.list();
    const list = this.root.querySelector("#trips-list");
    list.innerHTML = trips.length ? trips.map((r) => this.rowMarkup(r)).join("") : `<p class="muted">No trips recorded yet. Trips are recorded automatically while connected.</p>`;
    const fresh = trips.filter((r) => !r.open && !r.exported).length;
    const total = trips.reduce((n, r) => n + (r.bytes ?? 0), 0);
    this.root.querySelector("#trips-meta").textContent = `${trips.length} trip${trips.length === 1 ? "" : "s"} · ${fmtBytes(total)} on the phone`;
    const all = this.root.querySelector("#trips-share-new");
    all.disabled = fresh === 0; all.textContent = fresh ? `Share ${fresh} new` : "Share new";
  }

  rowMarkup(r) {
    const open = this.expanded === r.id, alerts = r.alerts ?? [];
    return `<div class="trip-row" data-id="${esc(r.id)}" data-state="${esc(tripState(r))}">
      <div class="trip-head" data-act="toggle"><b>${esc(fmtDate(r.start))}</b><span class="state">${esc(tripState(r))}</span>${r.short ? '<span class="state">short</span>' : ""}</div>
      <div class="trip-sum">${esc(tripSummary(r))}</div>
      <div class="trip-actions"><button class="btn" data-act="share" ${r.open ? "disabled" : ""}>Share</button><button class="btn ghost" data-act="download" ${r.open ? "disabled" : ""}>Save</button>
        <span class="spacer"></span><button class="btn ghost danger" data-act="delete" ${r.open ? "disabled" : ""}>Delete</button></div>
      ${open ? this.alertsMarkup(alerts) : ""}</div>`;
  }

  alertsMarkup(alerts) {
    if (!alerts.length) return `<p class="muted small">No alerts in this trip.</p>`;
    return `<div class="trip-alerts">${alerts.map((a, i) => `<div class="alert-row" data-i="${i}"><span class="at">${esc(fmtClock(a.m))}</span><span class="title" data-level="${esc(a.level)}">${esc(a.title || a.kind)}</span>
      ${a.label ? `<span class="state">${esc(LABELS.find(([k]) => k === a.label)?.[1] ?? a.label)}</span>` : LABELS.map(([k, t]) => `<button class="btn ghost" data-act="label" data-v="${k}">${t}</button>`).join("")}</div>`).join("")}</div>`;
  }

  async onClick(e) {
    const btn = e.target.closest("[data-act]"); if (!btn) return;
    const rowEl = btn.closest(".trip-row"), id = rowEl?.dataset.id, act = btn.dataset.act;
    if (act === "share-new") return this.shareNew();
    if (!id) return;
    try {
      const rec = await this.store.getIndex(id); if (!rec) return this.render();
      if (act === "toggle") { this.expanded = this.expanded === id ? null : id; return this.render(); }
      if (act === "share" || act === "download") return this.send([rec], act === "share");
      if (act === "delete") { if (!confirm(`Delete this trip (${tripSummary(rec)})?`)) return; await this.store.deleteTrip(id); this.onChange(); return this.render(); }
      if (act === "label") return this.label(rec, Number(btn.closest(".alert-row").dataset.i), btn.dataset.v);
    } catch (err) { this.onHint(err?.name === "AbortError" ? "Share cancelled." : `Trips: ${err.message}`); }
  }

  /** Share (or download) trips; marks them exported on success. Several trips go to the share sheet as one set of files. */
  async send(recs, share) {
    const files = [];
    for (const r of recs) files.push({ rec: r, file: await buildTripFile(this.store, r) });
    if (share && files.length > 1 && navigator.canShare && typeof File !== "undefined") {
      const fs = files.map(({ file }) => new File([file.bytes], file.name, { type: "application/gzip" }));
      if (navigator.canShare({ files: fs })) { await navigator.share({ files: fs, title: `${fs.length} OBD Drive trips` }); return this.markExported(files.map((f) => f.rec)); }
    }
    for (const { file } of files) await deliver(file, { share });
    await this.markExported(files.map((f) => f.rec));
  }
  async markExported(recs) {
    for (const r of recs) await this.store.patchIndex(r.id, { exported: true });
    this.onHint(`${recs.length === 1 ? "Trip" : `${recs.length} trips`} exported. Copy the file into logs/trips/ on the computer.`);
    await this.render();
  }
  async shareNew() {
    const fresh = (await this.store.list()).filter((r) => !r.open && !r.exported);
    if (fresh.length) await this.send(fresh, true).catch((err) => this.onHint(err?.name === "AbortError" ? "Share cancelled." : `Trips: ${err.message}`));
  }

  /** Write a lbl row for alert `i` and remember the choice in the index so the row shows it. */
  async label(rec, i, v) {
    const a = rec.alerts[i]; if (!a) return;
    await this.store.appendLabels(rec.id, [labelRow(a.m, v)]);
    await this.store.patchIndex(rec.id, { exported: false, alerts: rec.alerts.map((x, j) => (j === i ? { ...x, label: v } : x)) });
    await this.render();
  }
}
