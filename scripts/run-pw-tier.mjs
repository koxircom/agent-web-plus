#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MANIFEST_REL = "scripts/pw-tier-manifest.json";
export const INVENTORY_DOC_REL = "docs/testing/pw-inventory.md";
const VALID_TIERS = new Set(["tier1", "tier2", "tier3", "all"]);
const VALID_RUNNERS = new Set(["test", "direct"]);

export function detectSpecRunner(source) {
  return /(?:from\s+["']node:test["']|require\(\s*["']node:test["']\s*\))/.test(source)
    ? "test"
    : "direct";
}

export function buildChildEnv(baseEnv = process.env) {
  return {
    ...baseEnv,
    PI_WEB_DISABLE_FEISHU_NOTIFICATIONS: "1",
  };
}

export function parseShard(raw) {
  if (!raw) return null;
  const match = String(raw).trim().match(/^(\d+)\/(\d+)$/);
  if (!match) {
    throw new Error(`Invalid --shard value "${raw}". Expected <index>/<total> (1-based).`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid --shard range "${raw}". Require 1 <= index <= total.`);
  }
  return { index, total };
}

export function sliceShard(items, shard) {
  if (!shard) return [...items];
  const { index, total } = shard;
  const n = items.length;
  const start = Math.floor(((index - 1) * n) / total);
  const end = Math.floor((index * n) / total);
  return items.slice(start, end);
}

export function listDiskPwSpecs(rootDir = DEFAULT_ROOT) {
  const testsDir = path.join(rootDir, "tests");
  if (!fs.existsSync(testsDir)) return [];
  return fs
    .readdirSync(testsDir)
    .filter((name) => /\.pw\.[^/\\]+$/.test(name))
    .sort()
    .map((name) => `tests/${name}`);
}

export function renderInventoryMarkdown(manifest) {
  const specs = [...(manifest.specs || [])].sort((a, b) => a.file.localeCompare(b.file));
  const byTier = {
    tier1: specs.filter((s) => s.tier === "tier1"),
    tier2: specs.filter((s) => s.tier === "tier2"),
    tier3: specs.filter((s) => s.tier === "tier3"),
  };

  const lines = [
    "# Playwright Spec Inventory (`tests/*.pw.*`)",
    "",
    `Total classified specs: **${specs.length}**`,
    "",
    "| Tier | Name | Count | Execution Mode | Notes |",
    "| :--- | :--- | ---: | :--- | :--- |",
    `| Tier 1 | Core CI (\`npm run test:pw:core\`) | ${byTier.tier1.length} | ${manifest.tiers?.tier1?.executionMode || "Self-contained (< 60s)"} | ${manifest.tiers?.tier1?.notes || ""} |`,
    `| Tier 2 | On-Demand Feature / Regression | ${byTier.tier2.length} | ${manifest.tiers?.tier2?.executionMode || "Nightly shards / local dev server"} | ${manifest.tiers?.tier2?.notes || ""} |`,
    `| Tier 3 | Legacy / Historical Acceptance | ${byTier.tier3.length} | ${manifest.tiers?.tier3?.executionMode || "Archive / reference"} | ${manifest.tiers?.tier3?.notes || ""} |`,
    "",
    "## Tier 1 — Core CI (`npm run test:pw:core`)",
    "",
    "| Spec | Runner | Coverage |",
    "| :--- | :--- | :--- |",
  ];
  for (const s of byTier.tier1) {
    lines.push(`| \`${s.file.replace(/^tests\//, "")}\` | \`${s.runner}\` | ${s.note} |`);
  }

  lines.push(
    "",
    "## Tier 2 — On-Demand Feature / Regression",
    "",
    "| Spec | Runner | Classification Note |",
    "| :--- | :--- | :--- |",
  );
  for (const s of byTier.tier2) {
    lines.push(`| \`${s.file.replace(/^tests\//, "")}\` | \`${s.runner}\` | ${s.note} |`);
  }

  lines.push(
    "",
    "## Tier 3 — Legacy / Historical Acceptance",
    "",
    "| Spec | Runner | Classification Note |",
    "| :--- | :--- | :--- |",
  );
  for (const s of byTier.tier3) {
    lines.push(`| \`${s.file.replace(/^tests\//, "")}\` | \`${s.runner}\` | ${s.note} |`);
  }

  lines.push("");
  return lines.join("\n");
}

export function validateManifest(manifest, rootDir = DEFAULT_ROOT, { checkDocSync = true } = {}) {
  const errors = [];
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.specs)) {
    return ["Manifest must have schemaVersion: 1 and a specs array."];
  }

  const seen = new Set();
  const manifestFiles = new Set();
  for (const entry of manifest.specs) {
    if (!entry || typeof entry.file !== "string" || !/^tests\/.+\.pw\.[^/\\]+$/.test(entry.file)) {
      errors.push(`Invalid spec file entry: ${JSON.stringify(entry)}`);
      continue;
    }
    if (seen.has(entry.file)) {
      errors.push(`Duplicate spec entry in manifest: ${entry.file}`);
    }
    seen.add(entry.file);
    manifestFiles.add(entry.file);

    if (!["tier1", "tier2", "tier3"].includes(entry.tier)) {
      errors.push(`Invalid tier "${entry.tier}" for ${entry.file}`);
    }
    if (!VALID_RUNNERS.has(entry.runner)) {
      errors.push(`Invalid runner "${entry.runner}" for ${entry.file}`);
    }
    const absPath = path.join(rootDir, entry.file);
    if (!fs.existsSync(absPath)) {
      errors.push(`Manifest entry does not exist on disk: ${entry.file}`);
    } else {
      const actualRunner = detectSpecRunner(fs.readFileSync(absPath, "utf8"));
      if (actualRunner !== entry.runner) {
        errors.push(`Runner mismatch for ${entry.file}: manifest="${entry.runner}", detected="${actualRunner}"`);
      }
    }
  }

  const diskSpecs = listDiskPwSpecs(rootDir);
  for (const file of diskSpecs) {
    if (!manifestFiles.has(file)) {
      errors.push(`Disk spec missing from manifest: ${file}`);
    }
  }

  if (manifest.totalSpecs !== manifest.specs.length) {
    errors.push(`totalSpecs (${manifest.totalSpecs}) !== specs.length (${manifest.specs.length})`);
  }

  if (checkDocSync) {
    const docPath = path.join(rootDir, INVENTORY_DOC_REL);
    const expectedDoc = renderInventoryMarkdown(manifest);
    if (!fs.existsSync(docPath)) {
      errors.push(`Missing inventory doc: ${INVENTORY_DOC_REL}`);
    } else if (fs.readFileSync(docPath, "utf8") !== expectedDoc) {
      errors.push(`${INVENTORY_DOC_REL} is out of sync with ${MANIFEST_REL}. Run: node scripts/run-pw-tier.mjs --sync-doc`);
    }
  }

  return errors;
}

function parseCliArgs(argv) {
  const opts = {
    tier: "tier1",
    shard: null,
    concurrency: null,
    timeoutMs: null,
    budgetMs: null,
    report: null,
    checkCoverage: false,
    syncDoc: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--tier") opts.tier = argv[++i];
    else if (a.startsWith("--tier=")) opts.tier = a.slice("--tier=".length);
    else if (a === "--shard") opts.shard = argv[++i];
    else if (a.startsWith("--shard=")) opts.shard = a.slice("--shard=".length);
    else if (a === "--concurrency") opts.concurrency = Number(argv[++i]);
    else if (a.startsWith("--concurrency=")) opts.concurrency = Number(a.slice("--concurrency=".length));
    else if (a === "--timeout-ms") opts.timeoutMs = Number(argv[++i]);
    else if (a.startsWith("--timeout-ms=")) opts.timeoutMs = Number(a.slice("--timeout-ms=".length));
    else if (a === "--budget-ms") opts.budgetMs = Number(argv[++i]);
    else if (a.startsWith("--budget-ms=")) opts.budgetMs = Number(a.slice("--budget-ms=".length));
    else if (a === "--report") opts.report = argv[++i];
    else if (a.startsWith("--report=")) opts.report = a.slice("--report=".length);
    else if (a === "--check-coverage") opts.checkCoverage = true;
    else if (a === "--sync-doc") opts.syncDoc = true;
    else throw new Error(`Unknown flag: ${a}`);
  }
  if (!VALID_TIERS.has(opts.tier)) {
    throw new Error(`Invalid --tier "${opts.tier}". Expected tier1|tier2|tier3|all.`);
  }
  return opts;
}

function runSingleSpec(entry, rootDir, timeoutMs) {
  return new Promise((resolve) => {
    const args = ["--experimental-strip-types"];
    if (entry.runner === "test") args.push("--test");
    args.push(entry.file);

    const started = Date.now();
    const useGroup = process.platform !== "win32";
    const child = spawn(process.execPath, args, {
      cwd: rootDir,
      detached: useGroup,
      stdio: ["ignore", "pipe", "pipe"],
      env: buildChildEnv(process.env),
    });
    const killTree = () => {
      if (useGroup && child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
      try { child.kill("SIGKILL"); } catch {}
    };
    let out = "";
    let err = "";
    let timedOut = false;
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      if (useGroup && child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
      resolve({
        file: entry.file,
        tier: entry.tier,
        runner: entry.runner,
        ok: !timedOut && code === 0,
        code: timedOut ? -1 : code,
        timedOut,
        ms: Date.now() - started,
        output: (err || out).trim(),
      });
    });
  });
}

export async function runPwTierCli(argv = process.argv.slice(2), rootDir = DEFAULT_ROOT) {
  const opts = parseCliArgs(argv);
  const manifestPath = path.join(rootDir, MANIFEST_REL);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  if (opts.syncDoc) {
    const preErrors = validateManifest(manifest, rootDir, { checkDocSync: false });
    if (preErrors.length > 0) {
      console.error("[run-pw-tier] Manifest validation failed before --sync-doc:");
      for (const e of preErrors) console.error("  -", e);
      return 1;
    }
    const markdown = renderInventoryMarkdown(manifest);
    fs.writeFileSync(path.join(rootDir, INVENTORY_DOC_REL), markdown, "utf8");
    console.log(`[run-pw-tier] Synchronized ${INVENTORY_DOC_REL} (${manifest.specs.length} specs).`);
    if (!opts.checkCoverage && argv.length === 1) return 0;
  }

  if (opts.checkCoverage) {
    const errors = validateManifest(manifest, rootDir, { checkDocSync: true });
    if (errors.length > 0) {
      console.error("[run-pw-tier] Manifest coverage check FAILED:");
      for (const e of errors) console.error("  -", e);
      return 1;
    }
    const counts = {
      total: manifest.specs.length,
      tier1: manifest.specs.filter((s) => s.tier === "tier1").length,
      tier2: manifest.specs.filter((s) => s.tier === "tier2").length,
      tier3: manifest.specs.filter((s) => s.tier === "tier3").length,
    };
    console.log(`[run-pw-tier] Manifest coverage OK: ${JSON.stringify(counts)}`);
    return 0;
  }

  const shard = parseShard(opts.shard);
  const selected = manifest.specs.filter((s) => opts.tier === "all" || s.tier === opts.tier);
  const entries = sliceShard(selected, shard);
  const concurrency = Math.max(1, Number.isFinite(opts.concurrency) ? opts.concurrency : (opts.tier === "tier1" ? 3 : 2));
  const timeoutMs = Math.max(1000, Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : (opts.tier === "tier1" ? 25_000 : 60_000));
  const budgetMs = Number.isFinite(opts.budgetMs) ? opts.budgetMs : (opts.tier === "tier1" && !shard ? 60_000 : null);
  const tag = opts.tier === "tier1" ? "[test:pw:core]" : `[test:pw:${opts.tier}]`;

  const suiteStart = Date.now();
  const queue = [...entries];
  const results = [];

  async function worker() {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      const res = await runSingleSpec(next, rootDir, timeoutMs);
      results.push(res);
      const label = res.ok ? "PASS" : (res.timedOut ? "TIMEOUT" : `FAIL(${res.code})`);
      console.log(`${tag} ${label.padEnd(8)} ${(res.ms / 1000).toFixed(2)}s  ${res.file}`);
      if (!res.ok && res.output) {
        const tail = res.output.split("\n").slice(-10).join("\n");
        console.error(tail);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, entries.length)) }, () => worker()));

  const totalMs = Date.now() - suiteStart;
  const failed = results.filter((r) => !r.ok);
  const passedCount = results.length - failed.length;
  console.log(`${tag} Summary: ${passedCount}/${results.length} passed in ${(totalMs / 1000).toFixed(2)}s`);

  if (opts.report) {
    const reportPath = path.resolve(rootDir, opts.report);
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(
      reportPath,
      JSON.stringify(
        {
          tier: opts.tier,
          shard: opts.shard || null,
          total: results.length,
          passed: passedCount,
          failed: failed.length,
          durationMs: totalMs,
          budgetMs,
          results: results.map(({ output, ...rest }) => ({
            ...rest,
            errorTail: rest.ok ? undefined : output.split("\n").slice(-15).join("\n"),
          })),
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  }

  if (failed.length > 0) return 1;
  if (budgetMs !== null && totalMs > budgetMs) {
    console.error(`${tag} Exceeded ${(budgetMs / 1000).toFixed(1)}s budget (${(totalMs / 1000).toFixed(2)}s)`);
    return 1;
  }
  return 0;
}

const isMain = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isMain) {
  const code = await runPwTierCli(process.argv.slice(2));
  process.exit(code);
}
