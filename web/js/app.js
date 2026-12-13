// App wiring: transport, connect/disconnect, header status, sheets, settings, wake lock.
import { ElmLink, WebSerialTransport } from "./elm.js";
import { BridgeTransport, probeBridge } from "./bridge-transport.js";
import { FakeElmTransport } from "./fake-elm.js";
import { Poller } from "./poller.js";
import { Dashboard } from "./ui.js";
import * as Settings from "./settings.js";
import { fmtClock } from "./format.js";
import { DriveView } from "./drive/drive-view.js";
import { Speech, BridgeVoice } from "./drive/speech.js";
import { BrowserGps, FakeGps } from "./drive/gps.js";
import { demoPack, demoTrack, trackFromPack } from "./drive/fake-drive.js";
import { ensurePack, packSummary } from "./drive/pack.js";
import { APP_VERSION, CACHE_VERSION } from "./version.js";
import { GEAR_SEED_FIGO_12 } from "./gear.js";
import { manualCal } from "./fuelcal.js";
import { idbKv, requestPersistentStorage } from "./db.js";
import { createTripStore } from "./log/trip-store.js";
import { Recorder } from "./log/recorder.js";
import { TripsSheet, fmtBytes } from "./log/trips-sheet.js";
import { attachMotion } from "./log/motion.js";
import { BridgeTrips, syncTripsToBridge } from "./log/bridge-trips.js";
import { BridgeRec } from "./log/bridge-rec.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const MOCK = params.has("mock");
const BRIDGE_TEST = MOCK && params.has("bridge");   // demo car, real bridge app: exercises native recording and trip upload without the car
const POLL_INTERVAL_MS = 150;

let settings = Settings.load();
let link = null, poller = null, wakeLock = null, sessionId = 0, recorder = null, buildSha = "", stopMotion = null, mode06Timer = null;
const MODE06_DELAY_MS = 5000, MODE06_REPEAT_MIN_MS = 10 * 60_000, MODE06_WARM_C = 70;
let usingBridge = false, bridgeSyncing = false;
const bridgeTrips = new BridgeTrips();
const bridgeRec = new BridgeRec();   // native recording on the bridge (sensors, raw ELM traffic) mirrors our rows
const tripStore = createTripStore(idbKv());
const dash = new Dashboard(settings);
dash.onTileTap = (spec) => dash.openSpark(spec);
/** Analysers persist what they learn (gear ratios, long-run economy, fuel calibration) through here. */
dash.onSettings = (patch) => {
  settings = Settings.save(settings, patch);
  dash.settings = settings; drive.settings = settings;
  recorder?.event("settings", patch);
  recorder?.updateInfo({ settings: loggableSettings(settings) });
  if ($("settings-sheet").open) { renderGearRows(); renderFuelNote(); }
};
dash.onFooter = (m) => recorder?.event("footer", { level: m.level, title: m.title, tile: m.tile ?? null });
const tripsSheet = new TripsSheet({ root: $("trips-sheet"), store: tripStore, onHint: hint, onChange: renderTripsStatus });
const speech = new Speech({ enabled: settings.voice, bridge: new BridgeVoice() });
const drive = new DriveView({ root: $("drive"), settings, speech, dash });
let pack = null;
drive.onStatus = ({ gps, gpsError, mapError, providerError }) => {
  if (mapError) { hint(/webgl/i.test(mapError) ? "Map unavailable on this device: WebGL is not available." : `Map unavailable: ${String(mapError).slice(0, 120)}`); return; }
  if (providerError) { hint(providerError); return; }
  const el = $("gps-stat");
  el.hidden = false;
  el.dataset.state = gps ? "live" : "off";
  $("gps-val").textContent = gps ? `±${Math.round(gps.accuracyM)} m` : gpsError ? "no fix" : "–";
};
drive.onLog = (kind, data) => { if (kind === "fix") recorder?.onFix(data.fix, { wayId: data.wayId, limit: data.limit }); else recorder?.event(kind, data); };

function setLink(state, text) {
  $("link-pill").dataset.state = state;
  $("link-text").textContent = text;
  $("connect-btn").textContent = state === "live" ? "Disconnect" : "Connect";
  $("connect-btn").disabled = state === "busy";
  for (const id of ["mil-stat", "codes-stat", "mon-stat", "trip-stat"]) $(id).hidden = state !== "live";
  if (state !== "live") { $("link-meta").textContent = ""; $("footer").dataset.level = "off"; $("footer-title").textContent = "Not connected"; $("footer-body").textContent = ""; }
}
function hint(text) { const h = $("hint"); h.hidden = !text; h.textContent = text ?? ""; }

async function makeTransport() {
  if (MOCK) return new FakeElmTransport({ maxBatch: 2, scenario: params.get("scenario") ?? "idle", latencyMs: 40 });
  if (settings.adapter === "bridge") return new BridgeTransport();
  if (settings.adapter === "auto" && (await probeBridge())) { hint("Using the OBD Bridge app."); return new BridgeTransport(); }
  if (!WebSerialTransport.supported()) throw new Error("Web Serial is not available. Start the OBD Bridge app and tap Connect again, or use Chrome ≥138 on Android.");
  return (await WebSerialTransport.remembered()) ?? (await WebSerialTransport.request());
}

async function connect() {
  const session = ++sessionId;
  try {
    setLink("busy", "Connecting…"); hint(null);
    const transport = await makeTransport();
    link = new ElmLink(transport);
    usingBridge = transport instanceof BridgeTransport || BRIDGE_TEST;
    speech.setBridgeMode(usingBridge);
    link.onDrop = () => { if (session === sessionId) onDrop("Connection lost"); };
    transport.onError = () => { if (session === sessionId) onDrop("Bluetooth link dropped"); };
    await link.open();
    setLink("busy", "Waking adapter…");
    await link.initialise();
    setLink("busy", "Reading ECU…");
    const p = new Poller(link, { batchHint: settings.batchHint });
    await p.start();
    poller = p;
    dash.resetTrip();
    if (poller.batchSize !== settings.batchHint) settings = Settings.save(settings, { batchHint: poller.batchSize });
    dash.build(poller.supported);
    renderVehicle();
    setLink("live", "Live");
    await startRecorder();
    poller.onSnapshot = (snap) => {
      recorder?.onSnapshot(snap);
      dash.update(snap, poller.history);
      if (dash.lastCtx) { drive.onObd(dash.lastCtx); recorder?.onDerived(dash.lastCtx, snap.ts); }
      renderStatus(snap);
    };
    poller.run(POLL_INTERVAL_MS).catch((err) => { if (session === sessionId) onDrop(err.message); });
    keepAwake(); // fire-and-forget: wake lock must never block the data loop
    goFullscreen();
    startDrive().catch((err) => hint(`Drive view: ${err.message}`));
    if (usingBridge) syncToBridge();   // earlier trips that never reached the bridge (app killed mid-upload, bridge was off)
  } catch (err) {
    console.error(err);
    await teardown(`error: ${err.message}`);
    setLink("off", "Not connected");
    hint(friendlyError(err));
  }
}

// ---- trip recorder ---------------------------------------------------------------
/** Settings as written to the trip header: everything except the TomTom key and the fill-up queue. */
function loggableSettings(s) { const { tomtomKey, pendingFills, ...rest } = s; return { ...rest, tomtomKey: tomtomKey ? "set" : "" }; }
/** Start recording the trip that this connection begins; pending fill-ups entered while disconnected go in first. */
async function startRecorder() {
  if (!settings.recordTrips || !poller) return;
  const fills = settings.pendingFills ?? [];
  const r = new Recorder({ store: tripStore, gps: settings.recordGps, onRow: usingBridge ? (row) => bridgeRec.row(row) : null });
  if (usingBridge) r.onHdr = (hdr) => bridgeRec.begin(hdr);   // also fires on an engine-restart rotation
  try {
    await tripStore.closeStale();   // a tab killed mid-trip leaves its record open; close it so it can be shared and evicted
    await r.start({ app: APP_VERSION, build: buildSha, vin: poller.vin, adapter: link?.ident ?? null, protocol: link?.protocol ?? null, batch: poller.batchSize,
      pids: poller.supported, settings: loggableSettings(settings), fills, mock: MOCK || undefined });
    recorder = r;
    if (fills.length) settings = Settings.save(settings, { pendingFills: [] });   // only once they are in the file
    stopMotion = attachMotion((w) => recorder?.note("mo", { ...w, speedKmh: poller?.latest.values.SPEED ?? null, lat: drive.fix?.lat ?? null, lon: drive.fix?.lon ?? null }));
    mode06Timer = setTimeout(() => readMonitors("start"), MODE06_DELAY_MS);   // after the dashboard is live, never before
    requestPersistentStorage();
    tripStore.enforceCap(settings.tripCapMb * 1024 * 1024).catch((err) => console.warn("trip cap", err));
  } catch (err) { console.warn("trip recorder", err); hint(`Trip recording unavailable: ${err.message}`); }
}
/** Close the trip with what the analysers concluded. */
/** Mode 06 monitor results into the trip; interleaved with the poll loop, so it takes a few seconds and never blocks it. */
async function readMonitors(when) {
  const p = poller, r = recorder;
  if (!p || !r) return;
  try { r.note("m6", { when, ...(await p.readMode06(POLL_INTERVAL_MS)) }); }
  catch (err) { r.note("m6", { when, unsupported: `error: ${err.message}` }); }
}
async function stopRecorder(reason) {
  const r = recorder;
  if (!r) return;
  clearTimeout(mode06Timer); mode06Timer = null;
  stopMotion?.(); stopMotion = null;
  // A warm engine after 10 min of driving: read the monitors again so the file has a before/after (only while the link is up).
  const warm = (dash.lastCtx?.v.COOLANT_TEMP ?? 0) >= MODE06_WARM_C && dash.elapsedMs() >= MODE06_REPEAT_MIN_MS && poller && !/^drop|^error/.test(reason);
  if (warm) await Promise.race([readMonitors("end"), new Promise((res) => setTimeout(res, 6000))]);
  recorder = null;
  const { marks, ...coolant } = dash.lastCoolant ?? {};
  const summary = { reason, coolant, battery: dash.lastCtx?.d?.battery ?? null };
  try { await r.end(summary); }
  catch (err) { console.warn("trip end", err); }
  bridgeRec.end({ ...summary, trip: dash.lastTrip ?? null }, reason);
  if ($("settings-sheet").open) renderTripsStatus();
}
async function renderTripsStatus() {
  try { const trips = await tripStore.list(); $("trips-status").textContent = `Trips: ${trips.length} · ${fmtBytes(trips.reduce((n, t) => n + (t.bytes ?? 0), 0))}`; }
  catch { $("trips-status").textContent = "Trips: storage unavailable"; }
}
function logFill() {
  const litres = Number($("fill-litres").value), rupees = Number($("fill-rupees").value), odoKm = Number($("fill-odo").value);
  if (!(litres > 0)) { hint("Enter the litres filled."); return; }
  const fill = { litres, rupees: rupees > 0 ? rupees : null, odoKm: odoKm > 0 ? odoKm : null, full: $("fill-full").checked, at: Date.now() };
  if (recorder) recorder.fill(fill);
  else settings = Settings.save(settings, { pendingFills: [...(settings.pendingFills ?? []), fill] });
  for (const id of ["fill-litres", "fill-rupees", "fill-odo"]) $(id).value = "";
  hint(recorder ? "Fill-up logged to this trip." : "Fill-up saved; it goes into the next trip.");
}
/** Finished trips go to the bridge app's private storage over /trips (a separate socket: the ELM pipe is untouched). */
async function syncToBridge({ manual = false } = {}) {
  if (bridgeSyncing) return;
  bridgeSyncing = true;
  try {
    const r = await syncTripsToBridge(tripStore, bridgeTrips);
    if (r.sent) hint(`${r.sent} trip${r.sent === 1 ? "" : "s"} saved to the OBD Bridge app.`);
    else if (r.error && (manual || r.waiting)) hint(manual ? `Bridge: ${r.error}` : `Trips not yet on the bridge (${r.waiting} waiting): ${r.error}`);
    else if (manual) hint("Every trip is already on the bridge.");
  } catch (err) { hint(`Bridge: ${err.message}`); }
  finally { bridgeSyncing = false; if ($("trips-sheet").open) tripsSheet.render(); if ($("settings-sheet").open) renderTripsStatus(); }
}
$("trips-bridge").onclick = () => syncToBridge({ manual: true });
window.addEventListener("pagehide", () => recorder?.flush());

/** Stop polling and close the link; a new session id makes callbacks from the old link no-ops. */
async function teardown(reason = "disconnect") {
  sessionId++;
  await stopRecorder(reason);
  if (usingBridge && !/^error/.test(reason)) syncToBridge();
  drive.stop();
  speech.setBridgeMode(false);
  dash.setFooterOverride(null);
  poller?.stop(); poller = null;
  try { await link?.close(); } catch { /* already closed */ }
  link = null;
  releaseWake();
}

async function disconnect() { await teardown(); setLink("off", "Not connected"); }

// ---- drive view ---------------------------------------------------------------
async function startDrive() {
  if (drive.gps) return;
  const session = sessionId, demo = MOCK && params.has("gps"), realPack = !demo || params.has("realpack");
  const packId = params.get("pack") ?? settings.packId;
  if (!realPack) pack = demoPack();
  else {
    try { pack = await ensurePack(packId, `packs/${packId}.json.gz`); }
    catch (err) { pack = null; console.warn("region pack", err.message); if (demo) pack = demoPack(); }
  }
  if (session !== sessionId || drive.gps) return;   // disconnected (or restarted) while the pack was loading
  $("pack-status").textContent = `Region pack: ${packSummary(pack)}`;
  // Demo replay: the synthetic route, or (with &realpack=1) the longest NH 48 stretch in the real pack.
  const track = demo ? (params.has("realpack") && trackFromPack(pack)) || demoTrack() : null;
  const gpsSource = demo ? new FakeGps({ track, speedKmh: () => poller?.latest.values.SPEED ?? 0 })
    : BrowserGps.supported() ? new BrowserGps() : null;
  if (!gpsSource) { hint("No GPS available in this browser."); return; }
  await drive.start({ gpsSource, pack });
}
function setView(view) {
  settings = Settings.save(settings, { view });
  recorder?.event("view", { view });
  document.querySelector("main").dataset.view = view;
  document.querySelectorAll("#view-switch button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
  drive.setVisible(view === "drive");
}

function onDrop(msg) {
  teardown(`drop: ${msg}`);
  setLink("off", "Disconnected");
  hint(`${msg}. Tap Connect to retry. If the adapter stays silent, unplug it from the car and plug it back in.`);
}

function friendlyError(err) {
  const m = String(err?.message ?? err);
  if (/No port selected|NotFoundError/i.test(m)) return "No adapter chosen. If the picker shows no devices, your adapter has no serial profile: install the OBD Bridge app and set Settings → Adapter connection to it.";
  if (/0100/.test(m)) return "Adapter answered but the car did not. Turn the ignition on, then tap Connect again.";
  if (/Failed to open|NetworkError|open/i.test(m)) return "Could not open the Bluetooth link. Is the adapter powered and paired? Is another app (Car Scanner) connected to it?";
  return m;
}

// ---- header status -------------------------------------------------------------
function renderStatus(snap) {
  const hz = poller?.rateHz;
  $("link-meta").textContent = `${hz ? hz.toFixed(1) + " Hz, " : ""}${poller?.supported.length ?? 0} sensors`;
  $("mil-val").textContent = snap.mil == null ? "–" : snap.mil ? "on" : "off";
  $("mil-stat").dataset.on = String(Boolean(snap.mil));
  $("codes-val").textContent = snap.dtcCount ?? "–";
  $("mon-val").textContent = snap.monitors ? `${snap.monitors.ready}/${snap.monitors.supported}` : "–";
}
function tick() {
  const now = new Date();
  $("clock").textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  if (poller) $("trip-val").textContent = fmtClock(dash.elapsedMs());
}
setInterval(tick, 1000); tick();

function renderVehicle() {
  const rows = { VIN: poller?.vin ?? "–", Adapter: link?.ident ?? "–", Protocol: link?.protocol ?? "–", "Batch size": poller?.batchSize ?? "–",
    Sensors: poller?.supported.join(" ") ?? "–" };
  $("vehicle-info").innerHTML = Object.entries(rows).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
}
function renderDebug() {
  const log = link?.rawLog.slice(-30) ?? [];
  $("debug-log").textContent = log.length ? log.map((r) => `${r.cmd.padEnd(8)} → ${r.reply || "(timeout)"}`).join("\n") : "—";
  $("debug-meta").textContent = poller?.latest.cycleMs != null ? `cycle ${poller.latest.cycleMs} ms` : "";
}

/** Needs the user gesture that started connect(); hides the Android status bar so the layout gets the full height. */
function goFullscreen() {
  if (!settings.fullscreen || document.fullscreenElement || !document.documentElement.requestFullscreen) return;
  document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
}

async function keepAwake() {
  if (!settings.keepAwake || !("wakeLock" in navigator)) return;
  try { wakeLock = await navigator.wakeLock.request("screen"); } catch { /* denied */ }
}
function releaseWake() { wakeLock?.release().catch(() => {}); wakeLock = null; }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && poller) keepAwake(); else recorder?.flush(); });

// ---- sheets & buttons -------------------------------------------------------------
$("connect-btn").onclick = () => (poller ? disconnect() : connect());
$("dtc-btn").onclick = () => $("dtc-sheet").showModal();
$("settings-btn").onclick = () => { fillSettings(); renderVehicle(); renderDebug(); renderTripsStatus(); $("settings-sheet").showModal(); };
$("trips-btn").onclick = async () => { $("settings-sheet").close(); await tripsSheet.render(); $("trips-sheet").showModal(); };
$("fill-log").onclick = logFill;
$("set-record").onchange = (e) => applySetting("recordTrips", e.target.checked);
$("set-record-gps").onchange = (e) => { applySetting("recordGps", e.target.checked); if (recorder) recorder.gps = e.target.checked; };
$("set-trip-cap").onchange = (e) => { const n = Number(e.target.value); if (!validNumber(e.target, n)) { e.target.value = settings.tripCapMb; return; } applySetting("tripCapMb", n); };
$("sensors-btn").onclick = () => { $("settings-sheet").close(); dash.renderSensors(poller?.latest.values ?? {}); $("sensors-sheet").showModal(); };
$("night-btn").onclick = () => {
  settings = Settings.save(settings, { nightPanel: !settings.nightPanel });
  dash.settings = settings;
  renderNight();
  if (poller) dash.update(poller.latest, poller.history);
};
function renderNight() { $("night-btn").setAttribute("aria-pressed", String(settings.nightPanel)); }
$("voice-btn").onclick = () => { settings = Settings.save(settings, { voice: !settings.voice }); speech.enabled = settings.voice; renderVoice(); if (settings.voice) speech.prime(true); };
document.addEventListener("pointerdown", () => speech.prime(false), { once: true, capture: true });
function renderVoice() { $("voice-btn").setAttribute("aria-pressed", String(settings.voice)); $("voice-btn").querySelector(".ico").textContent = settings.voice ? "🔈" : "🔇"; }
document.querySelectorAll("#view-switch button").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
$("set-adapter").onchange = (e) => { settings = Settings.save(settings, { adapter: e.target.value }); };
$("bridge-test").onclick = async () => {
  const out = $("bridge-result");
  out.textContent = "Testing ws://127.0.0.1:8765 …";
  const t = new BridgeTransport();
  try {
    const l = new ElmLink(t, { timeoutMs: 5000 });
    await l.open();
    const ati = await l.send("ATI");
    const rv = await l.send("ATRV");
    const r0100 = await l.send("0100");
    await l.close();
    out.textContent = `Bridge OK · adapter "${ati || "(no reply)"}" · ${rv || "–"} · 0100 → ${r0100 || "no reply (ignition off?)"}`;
  } catch (err) { out.textContent = `Bridge test failed: ${err.message}`; try { await t.close(); } catch { /* ignore */ } }
};
$("set-weather").onchange = (e) => { settings = Settings.save(settings, { weather: e.target.checked }); drive.settings = settings; };
$("set-tomtom").onchange = (e) => { settings = Settings.save(settings, { tomtomKey: e.target.value.trim() }); drive.settings = settings; };
$("pack-refresh").onclick = async () => {
  $("pack-status").textContent = "Region pack: downloading…";
  try { pack = await ensurePack(settings.packId, `packs/${settings.packId}.json.gz`, { refresh: true }); drive.setPack(pack); $("pack-status").textContent = `Region pack: ${packSummary(pack)}`; }
  catch (err) { $("pack-status").textContent = `Region pack: ${err.message}`; }
};
document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => b.closest("dialog").close()));
$("dtc-read").onclick = async () => {
  if (!poller) return hint("Connect first.");
  $("codes").innerHTML = `<span class="muted">Reading…</span>`;
  const codes = await poller.readDtcs();
  recorder?.event("dtc", { codes });
  $("codes").innerHTML = codes.length ? codes.map((c) => `<span class="code">${c}</span>`).join("") : `<span style="color:var(--good)">✓ No stored codes</span>`;
};
$("dtc-clear").onclick = async () => {
  if (!poller) return hint("Connect first.");
  if (!confirm("Clear all stored trouble codes and freeze-frame data?")) return;
  const ok = await poller.clearDtcs();
  recorder?.event("dtc-clear", { ok });
  $("codes").innerHTML = `<span>${ok ? "Codes cleared" : "Clear failed"}</span>`;
};

const FIELDS = [["set-tank", "tankL"], ["set-redline", "redline"], ["set-coolant", "coolantWarn"], ["set-disp", "displacementL"],
  ["set-ve", "volumetricEff"], ["set-torque", "peakTorqueNm"], ["set-idle", "idleThrottle"]];
/** Reject blank, non-finite or out-of-range numbers; a zero range would make bars divide by zero. */
function validNumber(input, n) {
  return input.value.trim() !== "" && Number.isFinite(n) && n >= Number(input.min) && n <= Number(input.max);
}
const ORDINAL = ["1st", "2nd", "3rd", "4th", "5th", "6th"];
function renderGearRows() {
  const moving = (poller?.latest.values.SPEED ?? 0) >= 15;
  $("gear-rows").innerHTML = settings.gearRatios.map((g, i) => `<div class="gear-row"><b>${ORDINAL[i]}</b>
    <span class="ratio">${g?.ratio ? g.ratio.toFixed(1) : "–"} rpm per km/h</span><span class="src" data-src="${g?.source ?? ""}">${g?.source ?? ""}</span>
    <button class="btn" data-gear="${i}" ${moving ? "" : "disabled"}>Set</button></div>`).join("");
  $("gear-rows").querySelectorAll("button[data-gear]").forEach((b) => (b.onclick = () => {
    const next = dash.captureGear(Number(b.dataset.gear));
    if (!next) hint("Drive at a steady speed above 15 km/h in that gear, then tap Set.");
  }));
}
function renderFuelNote() {
  const base = "Fuel, economy and range are estimated from airflow. Enter the car's trip average once to scale them to the car; the app also self-calibrates from the fuel-level drop over distance.";
  $("fuel-cal-note").textContent = settings.fuelCal === 1 && !settings.fuelCalNote ? base : `Calibration ×${settings.fuelCal.toFixed(2)} (${settings.fuelCalNote || "manual"}) · long-run ${settings.longRunKmpl ? settings.longRunKmpl.toFixed(1) + " km/L" : "not yet known"}`;
}
$("gear-reset").onclick = () => dash.onSettings({ gearRatios: GEAR_SEED_FIGO_12 });
$("set-econ-unit").onchange = (e) => applySetting("economyUnit", e.target.value);
$("fuel-match").onclick = () => {
  const cluster = Number($("set-cluster-kmpl").value);
  const ctx = dash.lastCtx, ours = ctx?.trip?.tripAvgKmpl ?? ctx?.air?.kmpl ?? null;
  if (!cluster || ours == null) { hint(ours == null ? "Drive a little first so there is an estimate to match." : "Enter the cluster's km/L."); return; }
  const k = manualCal(ours * settings.fuelCal, cluster);   // ours already includes the current factor; k replaces it
  dash.onSettings({ fuelCal: Math.round(k * 1000) / 1000, fuelCalNote: `manual · matched to ${cluster} km/L` });
};
setInterval(() => { if ($("settings-sheet").open) renderGearRows(); }, 2000);

function fillSettings() {
  for (const [id, key] of FIELDS) $(id).value = settings[key];
  $("set-econ-unit").value = settings.economyUnit;
  renderGearRows(); renderFuelNote();
  $("set-keep-awake").checked = settings.keepAwake;
  $("set-fullscreen").checked = settings.fullscreen;
  $("set-weather").checked = settings.weather;
  $("set-adapter").value = settings.adapter;
  $("set-tomtom").value = settings.tomtomKey;
  $("set-record").checked = settings.recordTrips;
  $("set-record-gps").checked = settings.recordGps;
  $("set-trip-cap").value = settings.tripCapMb;
}
function applySetting(key, raw) {
  settings = Settings.save(settings, { [key]: raw });
  dash.settings = settings; drive.settings = settings;
  recorder?.updateInfo({ settings: loggableSettings(settings) });
  if (poller) { dash.build(poller.supported); dash.update(poller.latest, poller.history); }
}
for (const [id, key] of FIELDS) {
  $(id).onchange = (e) => {
    const n = Number(e.target.value);
    if (!validNumber(e.target, n)) { e.target.value = settings[key]; return; }
    applySetting(key, n);
  };
}
$("set-keep-awake").onchange = (e) => applySetting("keepAwake", e.target.checked);
$("set-fullscreen").onchange = (e) => applySetting("fullscreen", e.target.checked);

// ---- boot --------------------------------------------------------------------
renderNight(); renderVoice(); setView(params.get("view") ?? settings.view);
renderVersion();
async function renderVersion() {
  let build = "";
  try { const v = await (await fetch("version.json", { cache: "no-store" })).json(); buildSha = String(v.sha).slice(0, 7); build = ` · build ${buildSha} · ${String(v.built).slice(0, 16).replace("T", " ")} UTC`; }
  catch { build = " · local build"; }
  $("app-version").textContent = `OBD Drive v${APP_VERSION} (${CACHE_VERSION})${build}`;
}
if ("serviceWorker" in navigator && !MOCK && location.protocol === "https:") {
  // Apply updates immediately: when a new service worker takes over and no car is connected, reload to the new version.
  navigator.serviceWorker.register("sw.js").then((reg) => {
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => {});
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    if (poller) { hint("Update installed · it will show after the next launch."); return; }
    reloading = true; location.reload();
  });
}
if (MOCK) { hint(BRIDGE_TEST ? "Demo mode with the OBD Bridge app: simulated car, real recording and sync." : "Demo mode: simulated adapter and car."); connect(); }
else if (settings.adapter === "bridge") { /* user taps Connect once the bridge app is running */ }
else if (!WebSerialTransport.supported()) hint("This browser cannot reach Bluetooth serial devices. Open this page in Chrome for Android (version 138 or newer) over HTTPS, or use the OBD Bridge app (Settings → Adapter connection).");
else WebSerialTransport.remembered().then((t) => { if (t) connect(); });
