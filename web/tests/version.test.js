import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_VERSION, CACHE_VERSION } from "../js/version.js";

test("service worker cache name matches the app version module", () => {
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.ok(sw.includes(`const VERSION = "${CACHE_VERSION}";`), "sw.js VERSION must equal CACHE_VERSION");
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
});
