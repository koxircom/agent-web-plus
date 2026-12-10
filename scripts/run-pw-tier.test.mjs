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
  detectPlaywrightDependency,
  isHeadlessUnitTestScriptName,
  orderSpecsForExecution,
  sliceShard,
  validateManifest,
  validateNoBrowserSpecsInUnitScripts,
  validatePortableSpecPaths,
} from "./run-pw-tier.mjs";

test("pw-tier-manifest covers all on-disk specs and matches pw-inventory.md with 0 tier3 specs", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT, MANIFEST_REL), "utf8"));
  const errors = validateManifest(manifest, DEFAULT_ROOT, { checkDocSync: true });
  assert.deepEqual(errors, []);
  assert.equal(manifest.totalSpecs, manifest.specs.length);
  assert.ok(manifest.totalSpecs >= 85);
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

test("isHeadlessUnitTestScriptName separates headless unit scripts from browser/E2E runners", () => {
  assert.equal(isHeadlessUnitTestScriptName("test"), true);
  assert.equal(isHeadlessUnitTestScriptName("test:stability"), true);
  assert.equal(isHeadlessUnitTestScriptName("test:contracts"), true);
  assert.equal(isHeadlessUnitTestScriptName("test:v130"), true);
  assert.equal(isHeadlessUnitTestScriptName("qa:windows:contract"), true);

  assert.equal(isHeadlessUnitTestScriptName("test:contracts:browser"), false);
  assert.equal(isHeadlessUnitTestScriptName("test:pw:core"), false);
  assert.equal(isHeadlessUnitTestScriptName("test:pw:tier2"), false);
  assert.equal(isHeadlessUnitTestScriptName("test:e2e"), false);
  assert.equal(isHeadlessUnitTestScriptName("test:e2e:v120"), false);
  assert.equal(isHeadlessUnitTestScriptName("test:terminal"), false);
  assert.equal(isHeadlessUnitTestScriptName("build"), false);
});

test("detectPlaywrightDependency distinguishes real Playwright imports/launches from string mentions", () => {
  assert.equal(detectPlaywrightDependency("tests/x.pw.mjs", "").match, true);
  assert.equal(detectPlaywrightDependency("tests/a.test.mjs", "import { chromium } from 'playwright';").match, true);
  assert.equal(detectPlaywrightDependency("tests/a.test.cjs", 'const { chromium } = require("playwright-core");').match, true);
  assert.equal(detectPlaywrightDependency("tests/a.test.mjs", "const { chromium } = require(process.env.X || 'playwright');").match, true);
  assert.equal(detectPlaywrightDependency("tests/a.test.mjs", "const b = await chromium.launch({ headless: true });").match, true);

  // String literals or fixture code inside assertions must not trigger false positives.
  assert.equal(detectPlaywrightDependency("lib/mcp.test.mjs", 'assert.equal(x.name, "playwright"); const k = ["npx @playwright/mcp@latest", "playwright"];').match, false);
  assert.equal(detectPlaywrightDependency("lib/plugins.test.mjs", 'const items = ["@playwright ", "@subagent "];').match, false);
  assert.equal(detectPlaywrightDependency("scripts/sample.test.mjs", 'assert.equal(fn("import { chromium } from \'playwright\';"), "direct");').match, false);
  assert.equal(detectPlaywrightDependency("scripts/sample.test.mjs", 'const re = /[\'"]/;\nassert.ok(re);').match, false);
});

test("validateNoBrowserSpecsInUnitScripts flags Playwright specs inside unit globs and scripts while allowing browser scripts", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "awp-pw-boundary-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, "components"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "lib"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });

  fs.writeFileSync(path.join(tmp, "lib/pure.test.mjs"), 'import assert from "node:assert/strict";\nconst tag = "@playwright ";\nassert.ok(tag);\n', "utf8");
  fs.writeFileSync(path.join(tmp, "tests/browser.pw.mjs"), ['import { chromium }', 'from "playwright";'].join(" ") + "\n", "utf8");
  fs.writeFileSync(path.join(tmp, "tests/contract-browser.test.mjs"), ['const pw = require(', '"playwright");'].join("") + "\n", "utf8");

  const pkgPath = path.join(tmp, "package.json");
  fs.writeFileSync(
    pkgPath,
    JSON.stringify({
      scripts: {
        test: 'node --experimental-strip-types --test "components/**/*.test.mjs" "lib/**/*.test.mjs"',
        "test:v130": "node --experimental-strip-types --test lib/pure.test.mjs",
        "test:contracts:browser": "node --test tests/contract-browser.test.mjs",
        "test:pw:core": "node scripts/run-pw-core.mjs",
      },
    }),
    "utf8",
  );
  assert.deepEqual(validateNoBrowserSpecsInUnitScripts(tmp), []);

  // Inject a Playwright-dependent test matched by "components/**/*.test.mjs" AND an explicit *.pw.mjs in test:v130
  fs.writeFileSync(path.join(tmp, "components/leak.test.mjs"), ['import { chromium }', 'from "playwright";'].join(" ") + "\n", "utf8");
  fs.writeFileSync(
    pkgPath,
    JSON.stringify({
      scripts: {
        test: 'node --experimental-strip-types --test "components/**/*.test.mjs" "lib/**/*.test.mjs"',
        "test:v130": "node --experimental-strip-types --test lib/pure.test.mjs tests/browser.pw.mjs",
        "test:contracts": "node --test tests/contract-browser.test.mjs",
        "test:contracts:browser": "node --test tests/contract-browser.test.mjs",
      },
    }),
    "utf8",
  );

  const errs = validateNoBrowserSpecsInUnitScripts(tmp);
  assert.equal(errs.some((e) => e.includes('"test"') && e.includes("components/leak.test.mjs")), true);
  assert.equal(errs.some((e) => e.includes('"test:v130"') && e.includes("tests/browser.pw.mjs")), true);
  assert.equal(errs.some((e) => e.includes('"test:contracts"') && e.includes("tests/contract-browser.test.mjs")), true);
  assert.equal(errs.some((e) => e.includes('"test:contracts:browser"')), false);
});

test("orderSpecsForExecution prioritizes heavy Tier-1 specs while preserving every entry and relative order", () => {
  const input = [
    { file: "tests/a-fast.pw.mjs" },
    { file: "tests/v131-0-unified-tasks-and-swarm.pw.mjs" },
    { file: "tests/b-fast.pw.mjs" },
    { file: "tests/v130-17-layout-and-popovers.pw.mjs" },
    { file: "tests/custom-priority.pw.mjs", priority: -1 },
  ];
  const ordered = orderSpecsForExecution(input);
  assert.deepEqual(
    ordered.map((e) => e.file),
    [
      "tests/custom-priority.pw.mjs",
      "tests/v130-17-layout-and-popovers.pw.mjs",
      "tests/v131-0-unified-tasks-and-swarm.pw.mjs",
      "tests/a-fast.pw.mjs",
      "tests/b-fast.pw.mjs",
    ],
  );
  // Original array must stay unmutated.
  assert.equal(input[0].file, "tests/a-fast.pw.mjs");
});

test("validatePortableSpecPaths catches non-portable paths while allowing mock cwd metadata", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "awp-pw-portable-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });

  fs.writeFileSync(
    path.join(tmp, "tests/bad-container-path.pw.mjs"),
    "await readFile('/workspace/agent-web-plus/app/enhancements.css', 'utf8');\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(tmp, "tests/bad-host-fs.pw.mjs"),
    "const screenshotDir = '/workspace/work/send155';\nconst out = '/home/example/project/out.png';\nawait page.screenshot({ path: out });\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(tmp, "tests/bad-repo-tmp.pw.mjs"),
    "const scratch = fs.mkdtempSync(path.join(root, 'tmp', 'demo-'));\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(tmp, "tests/bad-parent-dir.pw.mjs"),
    "const acceptanceDir = path.resolve(sourceRoot, '../acceptance');\nfs.mkdirSync(path.join(root, '..', 'qa'), { recursive: true });\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(tmp, "tests/good-portable.pw.mjs"),
    "const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ok-'));\nconst mockSession = { cwd: '/workspace/work' };\n",
    "utf8",
  );

  const errs = validatePortableSpecPaths(
    [
      { file: "tests/bad-container-path.pw.mjs" },
      { file: "tests/bad-host-fs.pw.mjs" },
      { file: "tests/bad-repo-tmp.pw.mjs" },
      { file: "tests/bad-parent-dir.pw.mjs" },
      { file: "tests/good-portable.pw.mjs" },
    ],
    tmp,
  );
  assert.equal(errs.some((e) => e.includes("bad-container-path.pw.mjs")), true);
  assert.equal(errs.some((e) => e.includes("bad-host-fs.pw.mjs:1")), true);
  assert.equal(errs.some((e) => e.includes("bad-host-fs.pw.mjs:3")), false);
  assert.equal(errs.some((e) => e.includes("bad-repo-tmp.pw.mjs")), true);
  assert.equal(errs.some((e) => e.includes("bad-parent-dir.pw.mjs:1")), true);
  assert.equal(errs.some((e) => e.includes("bad-parent-dir.pw.mjs:2")), true);
  assert.equal(errs.some((e) => e.includes("good-portable.pw.mjs")), false);
});
