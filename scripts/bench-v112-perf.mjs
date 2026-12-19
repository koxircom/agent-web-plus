#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const BASELINE_INITIAL_NEXT_GZIP_BYTES = 658_610;
const MAX_ENHANCEMENT_GZIP_BYTES = 160_000;
const WARM_CONTEXT_LIMIT_MS = 2;
const SNAPSHOT_FILE_COUNT = 300;

function roundMs(value) {
  return Number(value.toFixed(3));
}

async function importTypeScriptModule(relativePath) {
  const absUrl = pathToFileURL(path.join(ROOT_DIR, relativePath)).href;
  try {
    return await import(absUrl);
  } catch {
    const { createJiti } = await import("jiti");
    const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
    return await jiti.import(path.join(ROOT_DIR, relativePath));
  }
}

function measureClientBudget() {
  const buildIdPath = path.join(ROOT_DIR, ".next", "BUILD_ID");
  if (!existsSync(buildIdPath)) {
    return {
      checked: false,
      reason: "missing .next/BUILD_ID",
    };
  }

  const raw = execFileSync(process.execPath, [path.join(ROOT_DIR, "scripts", "check-client-budget.cjs")], {
    cwd: ROOT_DIR,
    encoding: "utf8",
  });
  const parsed = JSON.parse(raw.trim().split("\n").pop());
  assert.ok(
    typeof parsed.initialNextGzipBytes === "number" && parsed.initialNextGzipBytes < BASELINE_INITIAL_NEXT_GZIP_BYTES,
    `Expected initialNextGzipBytes < ${BASELINE_INITIAL_NEXT_GZIP_BYTES}, got ${parsed.initialNextGzipBytes}`,
  );
  assert.ok(
    typeof parsed.enhancementGzipBytes === "number" && parsed.enhancementGzipBytes <= MAX_ENHANCEMENT_GZIP_BYTES,
    `Expected enhancementGzipBytes <= ${MAX_ENHANCEMENT_GZIP_BYTES}, got ${parsed.enhancementGzipBytes}`,
  );

  return {
    checked: true,
    buildId: parsed.buildId,
    initialNextGzipBytes: parsed.initialNextGzipBytes,
    baselineInitialNextGzipBytes: BASELINE_INITIAL_NEXT_GZIP_BYTES,
    initialNextSavedBytes: BASELINE_INITIAL_NEXT_GZIP_BYTES - parsed.initialNextGzipBytes,
    enhancementGzipBytes: parsed.enhancementGzipBytes,
    initialCssGzipBytes: parsed.initialCssGzipBytes,
    initialStaticJsGzipBytes: parsed.initialStaticJsGzipBytes,
    passed: true,
  };
}

async function benchPromptContext(tempRoot) {
  const bridge = await import(pathToFileURL(path.join(ROOT_DIR, "lib", "durable-parity-bridge.mjs")).href);
  const agentDir = path.join(tempRoot, "prompt-agent");
  const cwd = path.join(tempRoot, "prompt-workspace");
  mkdirSync(path.join(agentDir, "skills", "global-skill"), { recursive: true });
  mkdirSync(path.join(cwd, ".pi", "skills", "project-skill"), { recursive: true });

  writeFileSync(path.join(agentDir, "AGENTS.md"), "# Global Rules\nKeep edits focused and verified.\n".repeat(12));
  writeFileSync(path.join(agentDir, "APPEND_SYSTEM.md"), "# Append System\nPrefer deterministic tests.\n".repeat(8));
  writeFileSync(
    path.join(agentDir, "skills", "global-skill", "SKILL.md"),
    "---\nname: global-skill\ndescription: Benchmark global skill\n---\nInstructions here.\n",
  );
  writeFileSync(path.join(cwd, "AGENTS.md"), "# Project Rules\nFollow AWP v1.12 contracts.\n".repeat(12));
  writeFileSync(
    path.join(cwd, ".pi", "skills", "project-skill", "SKILL.md"),
    "---\nname: project-skill\ndescription: Benchmark project skill\n---\nProject skill body.\n",
  );

  const cacheSupported = typeof bridge.invalidateDurablePromptContextCache === "function";
  if (cacheSupported) {
    bridge.invalidateDurablePromptContextCache();
  }

  const coldStart = performance.now();
  const coldResult = bridge.loadDurablePromptContext({ agentDir, cwd });
  const coldMs = roundMs(performance.now() - coldStart);

  const warmSamplesMs = [];
  let warmResult = null;
  for (let i = 0; i < 10; i += 1) {
    const start = performance.now();
    warmResult = bridge.loadDurablePromptContext({ agentDir, cwd });
    warmSamplesMs.push(roundMs(performance.now() - start));
  }

  const warmAvgMs = roundMs(warmSamplesMs.reduce((sum, v) => sum + v, 0) / warmSamplesMs.length);
  const warmMinMs = roundMs(Math.min(...warmSamplesMs));
  const warmMaxMs = roundMs(Math.max(...warmSamplesMs));

  if (cacheSupported) {
    assert.ok(
      warmAvgMs < WARM_CONTEXT_LIMIT_MS,
      `Expected warm loadDurablePromptContext avg < ${WARM_CONTEXT_LIMIT_MS}ms when cache is active, got ${warmAvgMs}ms`,
    );
  }

  return {
    cacheSupported,
    contextFilesCount: coldResult?.contextFiles?.length ?? 0,
    skillCount: coldResult?.skills?.length ?? 0,
    warmMatchedFiles: warmResult?.contextFiles?.length ?? 0,
    coldMs,
    warmAvgMs,
    warmMinMs,
    warmMaxMs,
    speedup: roundMs(coldMs / Math.max(warmAvgMs, 0.001)),
    warmAssertionPassed: cacheSupported ? warmAvgMs < WARM_CONTEXT_LIMIT_MS : null,
  };
}

async function benchWorkspaceSnapshot(tempRoot) {
  const { captureWorkspaceSnapshot } = await importTypeScriptModule("lib/workspace-snapshot.ts");
  const wsDir = path.join(tempRoot, "snapshot-workspace");
  const snapAgentDir = path.join(tempRoot, "snapshot-agent");
  const srcDir = path.join(wsDir, "src");
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(snapAgentDir, { recursive: true });

  const sampleBody = "// AWP v1.12 benchmark payload\n" + "export const value = 42;\n".repeat(80);
  for (let i = 0; i < SNAPSHOT_FILE_COUNT; i += 1) {
    const subDir = path.join(srcDir, `pkg-${String(i % 10).padStart(2, "0")}`);
    if (i < 10) mkdirSync(subDir, { recursive: true });
    writeFileSync(path.join(subDir, `file-${String(i).padStart(3, "0")}.ts`), `${sampleBody}// index=${i}\n`);
  }

  const firstStart = performance.now();
  const firstSnap = await captureWorkspaceSnapshot({
    cwd: wsDir,
    agentDir: snapAgentDir,
    sessionId: "bench-v112-session",
    turnId: "turn-1",
    summary: "initial full snapshot",
  });
  const firstFullMs = roundMs(performance.now() - firstStart);
  assert.equal(firstSnap.captured, true, `First snapshot failed: ${firstSnap.reason ?? "unknown"}`);

  const secondStart = performance.now();
  const secondSnap = await captureWorkspaceSnapshot({
    cwd: wsDir,
    agentDir: snapAgentDir,
    sessionId: "bench-v112-session",
    turnId: "turn-2",
    summary: "unchanged incremental snapshot",
  });
  const secondIncrementalMs = roundMs(performance.now() - secondStart);
  assert.equal(secondSnap.captured, true, `Second snapshot failed: ${secondSnap.reason ?? "unknown"}`);

  return {
    fileCount: SNAPSHOT_FILE_COUNT,
    firstFullMs,
    secondIncrementalMs,
    speedup: roundMs(firstFullMs / Math.max(secondIncrementalMs, 0.001)),
    firstCapturedFiles: firstSnap.fileCount ?? SNAPSHOT_FILE_COUNT,
    secondCapturedFiles: secondSnap.fileCount ?? SNAPSHOT_FILE_COUNT,
  };
}

async function main() {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "awp-bench-v112-"));
  try {
    const clientBudget = measureClientBudget();
    const promptContext = await benchPromptContext(tempRoot);
    const workspaceSnapshot = await benchWorkspaceSnapshot(tempRoot);
    const report = {
      ok: true,
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      clientBudget,
      promptContext,
      workspaceSnapshot,
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

await main();
