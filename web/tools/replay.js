#!/usr/bin/env node
// Replay a recorded trip through the dashboard's analysers and compare with what the phone computed.
//   node web/tools/replay.js logs/trips/trip-20261213-0905.jsonl.gz [--from 120 --to 180] [--csv out.csv]
//                           [--freeze-settings] [--set volumetricEff=0.85 --set fuelCal=1.1] [--json]
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { parseJsonl, replayTrip, toCsv } from "../js/log/replay.js";

const args = process.argv.slice(2);
const opt = (name, def = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const flag = (name) => args.includes(name);
const file = args.find((a) => !a.startsWith("--") && !args[args.indexOf(a) - 1]?.startsWith("--set") && !["--from", "--to", "--csv"].includes(args[args.indexOf(a) - 1]));
if (!file) { console.error("usage: replay.js <trip.jsonl[.gz]> [--from S --to S] [--csv out.csv] [--freeze-settings] [--set k=v]... [--json]"); process.exit(2); }

const set = {};
args.forEach((a, i) => { if (a === "--set") { const [k, v] = args[i + 1].split("="); set[k] = v === "null" ? null : Number.isFinite(Number(v)) ? Number(v) : v; } });
const raw = readFileSync(file);
const text = file.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
const rows = parseJsonl(text);
const res = replayTrip(rows, { fromS: opt("--from") == null ? null : Number(opt("--from")), toS: opt("--to") == null ? null : Number(opt("--to")), freezeSettings: flag("--freeze-settings"), set });

if (opt("--csv")) writeFileSync(opt("--csv"), toCsv(res.derived));
if (flag("--json")) { console.log(JSON.stringify({ hdr: res.hdr, diff: res.diff, patches: res.patches.length, derivedRows: res.derived.length })); process.exit(0); }

const h = res.hdr;
console.log(`${file}\n  app ${h.app ?? "?"} build ${h.build ?? "?"} · schema ${h.schema ?? "?"} · ${rows.length} rows · ${res.derived.length} cycles replayed · ${res.patches.length} settings patches${flag("--freeze-settings") ? " (frozen)" : ""}`);
const last = res.derived.at(-1);
if (last) console.log(`  end of window: ${last.km} km · ${last.L} L · ${last.tripKmpl ?? "–"} km/L · gear ${last.gear ?? "–"} · idle ${last.idlePct ?? "–"} %`);
console.log(`  compared ${res.diff.matched} recorded derived rows (${res.diff.unmatched} without a matching cycle)`);
const bad = Object.entries(res.diff.fields).filter(([, s]) => s.mismatches);
if (!bad.length) console.log("  derived values: identical to the phone");
else { console.log("  field          mismatches / compared   max gap"); for (const [f, s] of bad) console.log(`  ${f.padEnd(14)} ${String(s.mismatches).padStart(6)} / ${String(s.n).padEnd(8)} ${s.maxAbs ? s.maxAbs.toFixed(4) : "-"}`); }
if (opt("--csv")) console.log(`  wrote ${opt("--csv")}`);
