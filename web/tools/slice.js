#!/usr/bin/env node
// Cut a window from a trip into a fixture: node web/tools/slice.js trip.jsonl.gz --from 300 --to 340 --anonymise --out web/tests/fixtures/gear-miss.jsonl
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { parseJsonl } from "../js/log/replay.js";
import { sliceRows, toJsonl } from "../js/log/slice.js";

const args = process.argv.slice(2);
const opt = (name, def = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const file = args[0];
if (!file || file.startsWith("--") || !opt("--out")) { console.error("usage: slice.js <trip.jsonl[.gz]> --from S --to S --out file.jsonl [--anonymise]"); process.exit(2); }
const raw = readFileSync(file);
const rows = parseJsonl(file.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8"));
const out = sliceRows(rows, { fromS: Number(opt("--from", 0)), toS: Number(opt("--to", Infinity)), anonymise: args.includes("--anonymise") });
writeFileSync(opt("--out"), toJsonl(out));
console.log(`${out.length} rows → ${opt("--out")}${args.includes("--anonymise") ? " (VIN, GPS and positions removed)" : " (contains VIN and GPS: keep private)"}`);
