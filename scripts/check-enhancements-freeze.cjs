#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

function countTextLines(rawText) {
  if (!rawText) return 0;
  const matches = rawText.match(/[^\n]*\n|[^\n]+/g);
  return matches ? matches.length : 0;
}

function countFileLines(filePath) {
  return countTextLines(fs.readFileSync(filePath, "utf8"));
}

function parseCliArgs(argv) {
  let root = path.resolve(__dirname, "..");
  let ratchet = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--ratchet") {
      ratchet = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--root") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("参数错误：--root 必须指定目录路径");
      }
      root = path.resolve(next);
      i += 1;
    } else if (arg.startsWith("--root=")) {
      const value = arg.slice("--root=".length);
      if (!value) {
        throw new Error("参数错误：--root= 不能为空");
      }
      root = path.resolve(value);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }

  return { root, ratchet, json };
}

function loadFreezeBudget(budgetPath) {
  if (!fs.existsSync(budgetPath)) {
    throw new Error(`增强层冻结门禁失败：找不到预算文件 ${budgetPath}`);
  }
  const budget = JSON.parse(fs.readFileSync(budgetPath, "utf8"));
  if (!budget || typeof budget !== "object" || !budget.modules || typeof budget.modules !== "object") {
    throw new Error(`增强层冻结门禁失败：预算文件 ${budgetPath} 缺少有效的 modules 字段`);
  }
  if (!Number.isInteger(budget.maxTotalLines) || budget.maxTotalLines < 0) {
    throw new Error(`增强层冻结门禁失败：预算文件 ${budgetPath} 的 maxTotalLines 必须是非负整数`);
  }
  for (const [name, limit] of Object.entries(budget.modules)) {
    if (!Number.isInteger(limit) || limit < 0) {
      throw new Error(`增强层冻结门禁失败：模块 ${name} 的冻结上限 ${String(limit)} 无效`);
    }
  }
  return budget;
}

function checkEnhancementsFreeze(options = {}) {
  const root = path.resolve(options.root || path.resolve(__dirname, ".."));
  const ratchet = Boolean(options.ratchet);
  const modulesDir = path.join(root, "enhancements", "modules");
  const budgetPath = path.join(modulesDir, "freeze-budget.json");

  if (!fs.existsSync(modulesDir)) {
    throw new Error(`增强层冻结门禁失败：找不到模块目录 ${modulesDir}`);
  }

  const budget = loadFreezeBudget(budgetPath);
  const violations = [];
  const moduleResults = {};
  let totalLines = 0;

  const expectedNames = Object.keys(budget.modules).sort();
  for (const name of expectedNames) {
    const limit = budget.modules[name];
    const modulePath = path.join(modulesDir, name);
    if (!fs.existsSync(modulePath)) {
      violations.push(`缺少受控模块 ${name}（冻结上限 ${limit} 行）`);
      continue;
    }
    const actualLines = countFileLines(modulePath);
    totalLines += actualLines;
    const delta = actualLines - limit;
    moduleResults[name] = { actualLines, maxLines: limit, delta };
    if (actualLines > limit) {
      violations.push(
        `模块 ${name} 当前行数 ${actualLines} 超过冻结上限 ${limit}（净增 +${delta} 行）`,
      );
    }
  }

  const diskJsFiles = fs
    .readdirSync(modulesDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => entry.name)
    .sort();

  for (const fileName of diskJsFiles) {
    if (!Object.prototype.hasOwnProperty.call(budget.modules, fileName)) {
      const actualLines = countFileLines(path.join(modulesDir, fileName));
      totalLines += actualLines;
      violations.push(
        `发现未登记的新增增强模块 ${fileName}（当前 ${actualLines} 行），冻结门禁禁止新增模块`,
      );
    }
  }

  if (totalLines > budget.maxTotalLines) {
    violations.push(
      `增强层总行数 ${totalLines} 超过冻结总上限 ${budget.maxTotalLines}（净增 +${totalLines - budget.maxTotalLines} 行）`,
    );
  }

  if (violations.length > 0) {
    const detail = violations.map((item) => `- ${item}`).join("\n");
    const err = new Error(`增强层行数冻结门禁失败（只减不增）：\n${detail}`);
    err.violations = violations;
    err.moduleResults = moduleResults;
    err.totalLines = totalLines;
    err.maxTotalLines = budget.maxTotalLines;
    throw err;
  }

  let ratcheted = false;
  let updatedMaxTotalLines = budget.maxTotalLines;
  const previousMaxTotalLines = budget.maxTotalLines;

  if (ratchet) {
    const nextModules = {};
    for (const name of expectedNames) {
      const prevLimit = budget.modules[name];
      const actual = moduleResults[name].actualLines;
      const nextLimit = Math.min(prevLimit, actual);
      if (nextLimit < prevLimit) ratcheted = true;
      nextModules[name] = nextLimit;
    }
    updatedMaxTotalLines = Math.min(budget.maxTotalLines, totalLines);
    if (updatedMaxTotalLines < budget.maxTotalLines) {
      ratcheted = true;
    }
    if (ratcheted) {
      const nextBudget = {
        ...budget,
        maxTotalLines: updatedMaxTotalLines,
        modules: nextModules,
      };
      fs.writeFileSync(budgetPath, `${JSON.stringify(nextBudget, null, 2)}\n`, "utf8");
    }
  }

  return {
    status: "passed",
    root,
    ratchet,
    ratcheted,
    moduleCount: expectedNames.length,
    totalLines,
    maxTotalLines: updatedMaxTotalLines,
    previousMaxTotalLines,
    savedLinesTotal: budget.maxTotalLines - totalLines,
    modules: moduleResults,
  };
}

module.exports = {
  countTextLines,
  countFileLines,
  parseCliArgs,
  checkEnhancementsFreeze,
};

if (require.main === module) {
  let parsedArgs;
  try {
    parsedArgs = parseCliArgs(process.argv.slice(2));
    const result = checkEnhancementsFreeze(parsedArgs);
    if (parsedArgs.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const ratchetNote = parsedArgs.ratchet
        ? result.ratcheted
          ? `；已收紧冻结预算至 ${result.maxTotalLines} 行`
          : "；预算无需继续收紧"
        : "";
      console.log(
        `[enhancements-freeze] 门禁通过：${result.moduleCount} 个模块共 ${result.totalLines} 行（上限 ${result.maxTotalLines} 行，净余量 ${result.savedLinesTotal} 行${ratchetNote}）`,
      );
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}
