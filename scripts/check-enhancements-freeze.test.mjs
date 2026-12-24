import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SCRIPT_PATH = path.join(__dirname, "check-enhancements-freeze.cjs");

function runFreezeCli(args) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
}

function makeTempModulesRepo(moduleCounts, maxTotalLines) {
  const dir = mkdtempSync(path.join(tmpdir(), "awp-enh-freeze-test-"));
  const modulesDir = path.join(dir, "enhancements", "modules");
  mkdirSync(modulesDir, { recursive: true });

  const budgetModules = {};
  for (const [name, { budget, actual }] of Object.entries(moduleCounts)) {
    budgetModules[name] = budget;
    const content = Array.from({ length: actual }, (_, i) => `// ${name} line ${i + 1}`).join("\n") + (actual > 0 ? "\n" : "");
    writeFileSync(path.join(modulesDir, name), content, "utf8");
  }

  writeFileSync(
    path.join(modulesDir, "freeze-budget.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        baselineVersion: "1.12.0",
        maxTotalLines,
        modules: budgetModules,
      },
      null,
      2,
    ),
    "utf8",
  );

  return { dir, modulesDir };
}

test("(a) 当前仓库执行增强层冻结门禁通过", () => {
  const res = runFreezeCli(["--root", REPO_ROOT, "--json"]);
  assert.equal(res.status, 0, `期望退出码 0，实际 ${res.status}\nstderr=${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.status, "passed");
  assert.equal(parsed.moduleCount, 8);
  assert.equal(parsed.totalLines, parsed.maxTotalLines);
  assert.ok(parsed.maxTotalLines <= 12500, `期望 maxTotalLines <= 12500，实际 \${parsed.maxTotalLines}`);
});

test("(b) 临时目录中模块行数等于或小于冻结上限时通过", () => {
  const exact = makeTempModulesRepo(
    {
      "01-bootstrap-and-core-state.js": { budget: 10, actual: 10 },
      "02-plugin-registry-and-settings-schema.js": { budget: 20, actual: 20 },
    },
    30,
  );
  const reduced = makeTempModulesRepo(
    {
      "01-bootstrap-and-core-state.js": { budget: 10, actual: 8 },
      "02-plugin-registry-and-settings-schema.js": { budget: 20, actual: 15 },
    },
    30,
  );
  try {
    const resExact = runFreezeCli(["--root", exact.dir, "--json"]);
    assert.equal(resExact.status, 0, `equal lines failed: ${resExact.stderr}`);
    assert.equal(JSON.parse(resExact.stdout).totalLines, 30);

    const resReduced = runFreezeCli(["--root", reduced.dir, "--json"]);
    assert.equal(resReduced.status, 0, `reduced lines failed: ${resReduced.stderr}`);
    const parsedReduced = JSON.parse(resReduced.stdout);
    assert.equal(parsedReduced.totalLines, 23);
    assert.equal(parsedReduced.savedLinesTotal, 7);
  } finally {
    rmSync(exact.dir, { recursive: true, force: true });
    rmSync(reduced.dir, { recursive: true, force: true });
  }
});

test("(c1) 临时目录中任一模块净增 1 行时失败且报错包含模块名与上下限", () => {
  const targetModule = "03-session-cache-and-sync-engine.js";
  const repo = makeTempModulesRepo(
    {
      "01-bootstrap-and-core-state.js": { budget: 10, actual: 10 },
      [targetModule]: { budget: 25, actual: 26 },
    },
    100,
  );
  try {
    const res = runFreezeCli(["--root", repo.dir]);
    assert.notEqual(res.status, 0, "模块增加 1 行必须失败");
    assert.match(res.stderr, /03-session-cache-and-sync-engine\.js/);
    assert.match(res.stderr, /26/);
    assert.match(res.stderr, /25/);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("(c2) 临时目录中末尾追加无换行符的 1 行同样被拦截", () => {
  const targetModule = "05-composer-and-input-workflow.js";
  const repo = makeTempModulesRepo(
    {
      [targetModule]: { budget: 12, actual: 12 },
    },
    12,
  );
  try {
    const filePath = path.join(repo.modulesDir, targetModule);
    writeFileSync(filePath, `${readFileSync(filePath, "utf8")}// trailing line without newline`, "utf8");
    const res = runFreezeCli(["--root", repo.dir]);
    assert.notEqual(res.status, 0, "末尾追加无换行符行必须失败");
    assert.match(res.stderr, /05-composer-and-input-workflow\.js/);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("(c3) 总行数超限或新增未登记模块时明确失败", () => {
  const overTotal = makeTempModulesRepo(
    {
      "01-bootstrap-and-core-state.js": { budget: 20, actual: 18 },
      "02-plugin-registry-and-settings-schema.js": { budget: 20, actual: 18 },
    },
    30,
  );
  const extraFile = makeTempModulesRepo(
    {
      "01-bootstrap-and-core-state.js": { budget: 10, actual: 10 },
    },
    20,
  );
  try {
    const resTotal = runFreezeCli(["--root", overTotal.dir]);
    assert.notEqual(resTotal.status, 0, "总行数超限必须失败");
    assert.match(resTotal.stderr, /总行数\s*36\s*超过冻结总上限\s*30/);

    writeFileSync(path.join(extraFile.modulesDir, "09-extra-unlisted.js"), "// unexpected\n", "utf8");
    const resExtra = runFreezeCli(["--root", extraFile.dir]);
    assert.notEqual(resExtra.status, 0, "新增未登记模块必须失败");
    assert.match(resExtra.stderr, /09-extra-unlisted\.js/);
  } finally {
    rmSync(overTotal.dir, { recursive: true, force: true });
    rmSync(extraFile.dir, { recursive: true, force: true });
  }
});

test("--ratchet 仅在未超限时收紧预算，超限时拒绝放宽", () => {
  const shrinkRepo = makeTempModulesRepo(
    {
      "01-bootstrap-and-core-state.js": { budget: 15, actual: 12 },
      "02-plugin-registry-and-settings-schema.js": { budget: 25, actual: 20 },
    },
    40,
  );
  const overRepo = makeTempModulesRepo(
    {
      "01-bootstrap-and-core-state.js": { budget: 10, actual: 11 },
    },
    10,
  );
  try {
    const okRes = runFreezeCli(["--root", shrinkRepo.dir, "--ratchet", "--json"]);
    assert.equal(okRes.status, 0, `ratchet failed: ${okRes.stderr}`);
    const parsed = JSON.parse(okRes.stdout);
    assert.equal(parsed.ratcheted, true);
    assert.equal(parsed.maxTotalLines, 32);

    const savedBudget = JSON.parse(
      readFileSync(path.join(shrinkRepo.modulesDir, "freeze-budget.json"), "utf8"),
    );
    assert.equal(savedBudget.maxTotalLines, 32);
    assert.equal(savedBudget.modules["01-bootstrap-and-core-state.js"], 12);
    assert.equal(savedBudget.modules["02-plugin-registry-and-settings-schema.js"], 20);

    const failRes = runFreezeCli(["--root", overRepo.dir, "--ratchet"]);
    assert.notEqual(failRes.status, 0, "超限时 --ratchet 必须失败");
    assert.match(failRes.stderr, /01-bootstrap-and-core-state\.js/);
  } finally {
    rmSync(shrinkRepo.dir, { recursive: true, force: true });
    rmSync(overRepo.dir, { recursive: true, force: true });
  }
});
