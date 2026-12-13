// Dashboard orchestrator: speed cluster + 4×5 tile grid + footer. Runs the pure analysers and feeds the components.
import { Tile } from "./tiles.js";
import { SpeedCluster } from "./speed-cluster.js";
import { COLUMNS, PORTRAIT_KEYS, resolveSlot } from "./tile-map.js";
import { SPEC_BY_PID } from "./pids.js";
import { statusFor } from "./settings.js";
import { derive } from "./derive.js";
import { litMap } from "./relevance.js";
import { footerMessage, idleVacuumThreshold } from "./alerts.js";
import { renderSensors } from "./sensors-sheet.js";
import { BigView } from "./big-view.js";
import { INITIAL_COOLANT, coolantStep, coolantReport } from "./coolant.js";
import { INITIAL_BATTERY, batteryStep, batteryReport } from "./battery.js";
import { INITIAL_TRIP, tripStep, tripReport } from "./trip.js";
import { INITIAL_GEAR, gearStep, captureGear } from "./gear.js";
import { INITIAL_FUELCAL, fuelCalStep, blendCal } from "./fuelcal.js";
import { estimateAirflow, fuelFlowLh, economyL100, economyKmpl, powerHp, torqueNm, vacuumKpa } from "./airflow.js";
import { TILE_UPDATERS, HISTORY_SOURCE, DERIVED_KEYS } from "./tile-updaters.js";
import { drawSpark } from "./spark.js";

const $ = (id) => document.getElementById(id);
const DERIVED_HISTORY_LEN = 300;

export class Dashboard {
  constructor(settings) {
    this.settings = settings;
    this.names = new Set();
    this.tiles = {};
    this.derivedHistory = {};
    this.alertTile = null;
    this.onTileTap = null;
    this.footerOverride = null;
    this.lastCtx = null;
    this.resetTrip();
  }

  resetTrip() {
    this.coolantState = INITIAL_COOLANT; this.batteryState = INITIAL_BATTERY;
    this.tripState = INITIAL_TRIP; this.gearState = INITIAL_GEAR; this.fuelCalState = INITIAL_FUELCAL; this.lastFoldKm = 0;
    this.derivedHistory = {};
    this.lastTrip = null; this.lastTs = null; this.analysis = null; this.vacLowSince = null;
  }

  build(supportedPids) {
    this.names = new Set([...supportedPids.map((p) => SPEC_BY_PID[p].name), "ELM_VOLTAGE"]);
    const s = this.settings;
    this.cluster = new SpeedCluster(s);
    $("speed").replaceChildren(this.cluster.el);
    this.big = new BigView($("big"), s);
    const grid = $("grid");
    grid.replaceChildren();
    this.tiles = {};
    for (const col of COLUMNS) {
      const colEl = document.createElement("div");
      colEl.className = "col";
      colEl.innerHTML = `<div class="col-h">${col.title}</div>`;
      for (const slot of col.slots) {
        const spec = resolveSlot(slot, this.names);
        const tile = new Tile(spec, s);
        if (PORTRAIT_KEYS.includes(spec.key)) tile.el.classList.add("p-keep");
        tile.el.addEventListener("click", () => this.onTileTap?.(spec));
        colEl.appendChild(tile.el);
        this.tiles[spec.key] = tile;
      }
      grid.appendChild(colEl);
    }
    for (const [key, tile] of Object.entries(this.cluster.tiles)) tile.el.addEventListener("click", () => this.onTileTap?.(tile.spec, key));
  }

  update(snap, history) {
    if (!this.cluster) return;
    const v = snap.values, s = this.settings, ts = snap.ts ?? Date.now();
    const a = ts === this.lastTs && this.analysis ? this.analysis : this.analyse(v, s, ts, history);
    const { coolant, battery, air, trip, gear, tankL, rangeKm } = a;
    const base = derive(snap, history, s);
    const d = { ...base, coolant, battery, trip: { ...trip, rangeKm }, vacuum: this.trackVacuum(v, base, ts) };
    const lit = litMap(snap, d, s);
    this.cluster.update({ speed: v.SPEED, gear, rpm: v.RPM, throttle: v.THROTTLE_POS, pedal: v.ACCELERATOR_POS_D,
      accelG: v.SPEED == null ? null : trip.accelG, best100s: trip.best100s, rpmStatus: statusFor("RPM", v.RPM, s) });
    const ctx = { v, s, d, air, trip, gear, tankL, rangeKm };
    for (const [key, tile] of Object.entries(this.tiles)) {
      const u = TILE_UPDATERS[key]?.(ctx);
      if (u) tile.update({ ...u, lit: lit[key] ?? true });
    }
    this.big?.update(ctx, lit);
    if (ts !== this.lastTs) this.recordDerived(ts, ctx);
    this.lastTs = ts;
    this.lastCtx = ctx;
    this.engineFooter = footerMessage(snap, d, s);
    this.updateFooter(this.engineFooter);
    this.lastTrip = trip; this.lastHistory = history; this.lastCoolant = coolant;
    if ($("sensors-sheet").open) renderSensors($("sensors"), this.names, v);
    if ($("spark-sheet").open) this.drawSparkSheet();
  }

  /** Advance every stateful analyser exactly once per snapshot; a re-render with the same snapshot reuses the result. */
  analyse(v, s, ts, history) {
    const coolant = this.analyseCoolant(v, ts, s);
    const battery = this.analyseBattery(v, ts);
    const air = airflowBundle(v, s);
    this.tripState = tripStep(this.tripState, { ts, speed: v.SPEED, rpm: v.RPM, fuelFlowLh: air.fuelLh, runTime: v.RUN_TIME });
    const trip = tripReport(this.tripState, ts);
    const g = gearStep(this.gearState, s.gearRatios, { rpm: v.RPM, speed: v.SPEED, throttle: v.THROTTLE_POS, ts });
    this.gearState = g.state;
    if (g.ratios !== s.gearRatios && ts - (this.lastGearSaveTs ?? 0) > 30_000) { this.lastGearSaveTs = ts; this.onSettings?.({ gearRatios: g.ratios }); }
    const tankL = v.FUEL_LEVEL != null ? (v.FUEL_LEVEL / 100) * s.tankL : null;
    const { rangeKm, rangeBasis } = this.range(tankL, trip, s);
    this.foldLongRun(trip, s);
    this.autoCalibrate(v, trip, s);
    this.analysis = { coolant, battery, air, trip, gear: g.gear, tankL, rangeKm, rangeBasis };
    return this.analysis;
  }

  /** Range from the trip's own average once it has 5 km, else from the remembered long-run average. */
  range(tankL, trip, s) {
    if (tankL == null) return { rangeKm: null, rangeBasis: null };
    if (trip.distanceKm >= 5 && trip.tripAvgKmpl) return { rangeKm: tankL * trip.tripAvgKmpl, rangeBasis: "trip" };
    if (s.longRunKmpl) return { rangeKm: tankL * s.longRunKmpl, rangeBasis: "long-run" };
    return { rangeKm: null, rangeBasis: null };
  }

  /** Every 5 km, fold the trip average into the persisted long-run km/L (so Range works from the next start). */
  foldLongRun(trip, s) {
    if (!trip.tripAvgKmpl || trip.distanceKm - this.lastFoldKm < 5) return;
    this.lastFoldKm = trip.distanceKm;
    const next = s.longRunKmpl == null ? trip.tripAvgKmpl : s.longRunKmpl + 0.2 * (trip.tripAvgKmpl - s.longRunKmpl);
    this.onSettings?.({ longRunKmpl: Math.round(next * 100) / 100 });
  }

  /** Fuel-level drop vs estimated litres burned → calibration factor, blended into settings. */
  autoCalibrate(v, trip, s) {
    const r = fuelCalStep(this.fuelCalState, { levelPct: v.FUEL_LEVEL, distanceKm: trip.distanceKm, estFuelL: trip.fuelL, tankL: s.tankL });
    this.fuelCalState = r.state;
    if (!r.calibration) return;
    const k = Math.round(blendCal(s.fuelCal, r.calibration.k) * 1000) / 1000;
    this.onSettings?.({ fuelCal: k, fuelCalNote: `auto · ${r.calibration.measuredL.toFixed(1)} L measured vs ${r.calibration.estimatedL.toFixed(1)} L estimated` });
  }

  /** Settings button: store the live ratio for gear `index` (0-based). Returns the new table or null when not moving. */
  captureGear(index) {
    const v = this.lastCtx?.v; if (!v) return null;
    const next = captureGear(this.settings.gearRatios, index, v.RPM, v.SPEED);
    if (next === this.settings.gearRatios) return null;
    this.onSettings?.({ gearRatios: next });
    return next;
  }

  /** How long idle vacuum has stayed below the (load-aware) threshold; resets when it recovers or we drive off. */
  trackVacuum(v, d, ts) {
    const vac = vacuumKpa(v.INTAKE_PRESSURE, v.BAROMETRIC_PRESSURE);
    const low = d.idle?.kind === "idle" && vac != null && vac < idleVacuumThreshold(v.ENGINE_LOAD);
    if (!low) { this.vacLowSince = null; return { lowForMs: 0 }; }
    if (this.vacLowSince == null) this.vacLowSince = ts;
    return { lowForMs: ts - this.vacLowSince };
  }

  analyseCoolant(v, ts, settings) {
    const sample = { ts, temp: v.COOLANT_TEMP, rpm: v.RPM, speed: v.SPEED, runTime: v.RUN_TIME, fuelStatus: v.FUEL_STATUS,
      ambient: v.AMBIENT_AIR_TEMP, intake: v.INTAKE_TEMP };
    this.coolantState = coolantStep(this.coolantState, sample);
    return coolantReport(this.coolantState, { ...sample, settings });
  }

  analyseBattery(v, ts) {
    const sample = { ts, volts: v.CONTROL_MODULE_VOLTAGE ?? v.ELM_VOLTAGE ?? null, rpm: v.RPM };
    this.batteryState = batteryStep(this.batteryState, sample);
    return batteryReport(this.batteryState, sample);
  }

  /** Keep a short history of derived values so their tiles can show a sparkline too. */
  recordDerived(ts, ctx) {
    for (const [key, pick] of Object.entries(DERIVED_KEYS)) {
      const val = pick(ctx);
      if (val == null) continue;
      const arr = this.derivedHistory[key] ?? (this.derivedHistory[key] = []);
      arr.push([ts, val]);
      if (arr.length > DERIVED_HISTORY_LEN) arr.shift();
    }
  }

  /** Hazard alerts from the drive view show unless the engine footer is a warning or worse. */
  setFooterOverride(msg) { this.footerOverride = msg; if (this.engineFooter) this.updateFooter(this.engineFooter); }

  updateFooter(engine) {
    const urgent = engine.level === "crit" || engine.level === "warn";
    const m = !urgent && this.footerOverride ? this.footerOverride : engine;
    const f = $("footer");
    f.dataset.level = m.level;
    $("footer-title").textContent = m.title;
    $("footer-body").textContent = m.body;
    $("footer-right").textContent = m.right ?? "";
    $("footer-right").hidden = !m.right;
    $("footer-legend").hidden = Boolean(m.right);
    const bar = $("footer-progress");
    bar.hidden = m.progress == null;
    bar.style.width = `${Math.round((m.progress ?? 0) * 100)}%`;
    const alertM = engine;
    m === engine ? this.highlightTile(alertM) : this.highlightTile({ tile: null, level: "ok" });
  }

  highlightTile(m) {
    if (this.alertTile && this.alertTile !== m.tile) this.tiles[this.alertTile]?.setAlert(null);
    const level = m.level === "crit" || m.level === "warn" ? m.level : null;
    this.tiles[m.tile]?.setAlert(level);
    this.alertTile = level ? m.tile : null;
  }

  elapsedMs() { return this.lastTrip?.elapsedMs ?? 0; }

  openSpark(spec) {
    this.sparkSpec = spec;
    $("spark-title").textContent = spec.label + (spec.derived ? " ◇" : "");
    $("spark-sheet").showModal();
    requestAnimationFrame(() => this.drawSparkSheet());
  }

  drawSparkSheet() {
    const spec = this.sparkSpec; if (!spec) return;
    const series = this.derivedHistory[spec.key] ?? this.lastHistory?.[HISTORY_SOURCE[spec.key]] ?? [];
    const marks = spec.key === "COOLANT" ? this.lastCoolant?.marks ?? [] : [];
    const range = drawSpark($("spark-canvas"), series, marks, document.body);
    const span = series.length > 1 ? Math.round((series[series.length - 1][0] - series[0][0]) / 60000) : 0;
    $("spark-meta").textContent = range ? `${series.length} samples · last ${span} min · ${range.lo.toFixed(1)} to ${range.hi.toFixed(1)} ${spec.unit}` : "No history yet";
  }

  renderSensors(values) { renderSensors($("sensors"), this.names, values); }
}

/** Airflow-based estimates from MAP, intake temperature, rpm and lambda. */
function airflowBundle(v, s) {
  const airflowGs = estimateAirflow({ map: v.INTAKE_PRESSURE, iat: v.INTAKE_TEMP, rpm: v.RPM, disp: s.displacementL, ve: s.volumetricEff, baro: v.BAROMETRIC_PRESSURE });
  const fuelLh = fuelFlowLh(airflowGs, v.COMMANDED_EQUIV_RATIO ?? 1, s.fuelCal);
  const hp = powerHp(airflowGs);
  return { airflowGs, fuelLh, economy: economyL100(fuelLh, v.SPEED), kmpl: economyKmpl(fuelLh, v.SPEED), hp, nm: torqueNm(hp, v.RPM), vacuum: vacuumKpa(v.INTAKE_PRESSURE, v.BAROMETRIC_PRESSURE) };
}
