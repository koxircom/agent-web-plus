import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_ROOT,
  MANIFEST_REL,
  buildChildEnv,
  detectSpecRunner,
  parseShard,
  renderInventoryMarkdown,
  sliceShard,
  validateManifest,
} from "./run-pw-tier.mjs";

test("pw-tier-manifest covers all 72 on-disk specs and matches pw-inventory.md with 0 tier3 specs", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT, MANIFEST_REL), "utf8"));
  const errors = validateManifest(manifest, DEFAULT_ROOT, { checkDocSync: true });
  assert.deepEqual(errors, []);
  assert.equal(manifest.totalSpecs, 72);
  assert.equal(manifest.specs.filter((s) => s.tier === "tier3").length, 0);
  const imgEditor = manifest.specs.find((s) => s.file === "tests/native-image-editor-render.pw.mjs");
  assert.equal(imgEditor?.runner, "test");
});

test("parseShard and sliceShard partition specs disjointly and exhaustively", () => {
  assert.equal(parseShard(null), null);
  assert.deepEqual(parseShard("2/4"), { index: 2, total: 4 });
  assert.throws(() => parseShard("0/4"));
  assert.throws(() => parseShard("5/4"));
  assert.throws(() => parseShard("abc"));

  const items = Array.from({ length: 17 }, (_, i) => `spec-${i}`);
  const combined = [];
  for (let i = 1; i <= 4; i += 1) {
    combined.push(...sliceShard(items, parseShard(`${i}/4`)));
  }
  assert.deepEqual(combined, items);
});

test("validateManifest detects missing disk specs, runner drift, and doc drift", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "awp-pw-tier-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "docs/testing"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "tests/a.pw.mjs"), 'import test from "node:test";\n', "utf8");
  fs.writeFileSync(path.join(tmp, "tests/b.pw.mjs"), "console.log('direct');\n", "utf8");

  const manifest = {
    schemaVersion: 1,
    totalSpecs: 2,
    tiers: {},
    specs: [
      { file: "tests/a.pw.mjs", tier: "tier1", runner: "test", category: "core-ci", note: "A" },
      { file: "tests/b.pw.mjs", tier: "tier2", runner: "direct", category: "feature-regression", note: "B" },
    ],
  };
  fs.writeFileSync(path.join(tmp, "docs/testing/pw-inventory.md"), renderInventoryMarkdown(manifest), "utf8");
  assert.deepEqual(validateManifest(manifest, tmp, { checkDocSync: true }), []);

  // Runner drift + missing spec + doc drift
  fs.writeFileSync(path.join(tmp, "tests/c.pw.mjs"), "console.log('extra');\n", "utf8");
  manifest.specs[0].runner = "direct";
  fs.writeFileSync(path.join(tmp, "docs/testing/pw-inventory.md"), "stale\n", "utf8");
  const errs = validateManifest(manifest, tmp, { checkDocSync: true });
  assert.equal(errs.some((e) => e.includes("Runner mismatch")), true);
  assert.equal(errs.some((e) => e.includes("tests/c.pw.mjs")), true);
  assert.equal(errs.some((e) => e.includes("out of sync")), true);
});

test("buildChildEnv injects PI_WEB_DISABLE_FEISHU_NOTIFICATIONS=1 and detectSpecRunner classifies CJS/ESM", () => {
  const env = buildChildEnv({ PATH: "/bin", PI_WEB_DISABLE_FEISHU_NOTIFICATIONS: "0" });
  assert.equal(env.PI_WEB_DISABLE_FEISHU_NOTIFICATIONS, "1");
  assert.equal(env.PATH, "/bin");
  assert.equal(detectSpecRunner("const test = require('node:test');"), "test");
  assert.equal(detectSpecRunner("import { chromium } from 'playwright';"), "direct");
});
