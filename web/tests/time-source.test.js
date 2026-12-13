import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Replay determinism (plan A2): analysers take time as an argument, never read the clock themselves.
const PURE = ["trip", "gear", "coolant", "battery", "fuelcal", "airflow", "alerts", "derive", "analysis", "relevance", "log/rows"];
test("pure analysers never read Date.now() or performance.now()", () => {
  for (const name of PURE) {
    const src = readFileSync(new URL(`../js/${name}.js`, import.meta.url), "utf8");
    assert.ok(!/Date\.now\(|performance\.now\(/.test(src), `${name}.js reads the clock`);
  }
});
