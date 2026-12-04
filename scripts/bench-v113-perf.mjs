#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const SNAPSHOT_FILE_COUNT = 300;
const MIN_STREAM_CHUNKS = 25;
const MIN_TYPING_CHARS = 80;

function roundMs(value) {
  return Number(value.toFixed(3));
}

function parseCliArgs(argv) {
  let jsonOnly = false;
  let saveBaselinePath = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      jsonOnly = true;
    } else if (arg === "--save-baseline") {
      const next = argv[i + 1];
      if (!next) throw new Error("--save-baseline requires a file path");
      saveBaselinePath = path.resolve(next);
      i += 1;
    } else if (arg.startsWith("--save-baseline=")) {
      const value = arg.slice("--save-baseline=".length);
      if (!value) throw new Error("--save-baseline= requires a non-empty file path");
      saveBaselinePath = path.resolve(value);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return { jsonOnly, saveBaselinePath };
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

function measureModuleLineCounts() {
  const modulesDir = path.join(ROOT_DIR, "enhancements", "modules");
  const files = readdirSync(modulesDir)
    .filter((name) => /^\d{2}-.*\.js$/.test(name))
    .sort();
  assert.ok(files.length === 8, `Expected 8 enhancement modules (01..08), found ${files.length}`);

  const modules = {};
  let totalLines = 0;
  for (const file of files) {
    const raw = readFileSync(path.join(modulesDir, file), "utf8");
    const lines = raw ? (raw.match(/[^\n]*\n|[^\n]+/g) || []).length : 0;
    modules[file] = lines;
    totalLines += lines;
  }

  return {
    moduleCount: files.length,
    totalLines,
    modules,
  };
}

function measureStaticClientBudget() {
  const buildIdPath = path.join(ROOT_DIR, ".next", "BUILD_ID");
  assert.ok(existsSync(buildIdPath), "Missing .next/BUILD_ID — run npm run build first");

  const raw = execFileSync(process.execPath, [path.join(ROOT_DIR, "scripts", "check-client-budget.cjs")], {
    cwd: ROOT_DIR,
    encoding: "utf8",
  });
  const parsed = JSON.parse(raw.trim().split("\n").pop());
  assert.equal(parsed.status, "passed", "check-client-budget.cjs did not return status=passed");
  assert.ok(Number.isFinite(parsed.initialNextGzipBytes) && parsed.initialNextGzipBytes > 0);
  assert.ok(Number.isFinite(parsed.enhancementGzipBytes) && parsed.enhancementGzipBytes >= 0);
  assert.ok(Number.isFinite(parsed.initialCssGzipBytes) && parsed.initialCssGzipBytes > 0);
  assert.ok(Number.isFinite(parsed.initialStaticJsGzipBytes) && parsed.initialStaticJsGzipBytes > 0);

  return {
    checked: true,
    buildId: parsed.buildId,
    source: parsed.source,
    initialNextGzipBytes: parsed.initialNextGzipBytes,
    enhancementGzipBytes: parsed.enhancementGzipBytes,
    initialCssGzipBytes: parsed.initialCssGzipBytes,
    initialStaticJsGzipBytes: parsed.initialStaticJsGzipBytes,
    initialStaticJsCssGzipBytes: parsed.initialStaticJsCssGzipBytes,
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
  writeFileSync(path.join(cwd, "AGENTS.md"), "# Project Rules\nFollow AWP v1.13 contracts.\n".repeat(12));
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
  };
}

async function benchWorkspaceSnapshot(tempRoot) {
  const { captureWorkspaceSnapshot } = await importTypeScriptModule("lib/workspace-snapshot.ts");
  const wsDir = path.join(tempRoot, "snapshot-workspace");
  const snapAgentDir = path.join(tempRoot, "snapshot-agent");
  const srcDir = path.join(wsDir, "src");
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(snapAgentDir, { recursive: true });

  const sampleBody = "// AWP v1.13 benchmark payload\n" + "export const value = 42;\n".repeat(80);
  for (let i = 0; i < SNAPSHOT_FILE_COUNT; i += 1) {
    const subDir = path.join(srcDir, `pkg-${String(i % 10).padStart(2, "0")}`);
    if (i < 10) mkdirSync(subDir, { recursive: true });
    writeFileSync(path.join(subDir, `file-${String(i).padStart(3, "0")}.ts`), `${sampleBody}// index=${i}\n`);
  }

  const firstStart = performance.now();
  const firstSnap = await captureWorkspaceSnapshot({
    cwd: wsDir,
    agentDir: snapAgentDir,
    sessionId: "bench-v113-session",
    turnId: "turn-1",
    summary: "initial full snapshot",
  });
  const firstFullMs = roundMs(performance.now() - firstStart);
  assert.equal(firstSnap.captured, true, `First snapshot failed: ${firstSnap.reason ?? "unknown"}`);

  const secondStart = performance.now();
  const secondSnap = await captureWorkspaceSnapshot({
    cwd: wsDir,
    agentDir: snapAgentDir,
    sessionId: "bench-v113-session",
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

async function getFreePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return port;
}

function extractCurrentTurnInfo(messages) {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  const lastUserMsg = lastUserIdx >= 0 ? messages[lastUserIdx] : null;
  const lastUserText = typeof lastUserMsg?.content === "string"
    ? lastUserMsg.content
    : JSON.stringify(lastUserMsg?.content || "");
  const trailing = lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : [];
  const toolResults = trailing.filter((m) => m?.role === "tool");
  const toolResultText = toolResults
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")))
    .join("\n");
  return { lastUserText, toolResults, toolResultText };
}

function buildStreamingChunks() {
  return [
    "### Performance Telemetry Summary\n\n",
    "Analyzing **main-thread scheduling**, ",
    "`PerformanceObserver` long tasks, ",
    "and incremental Markdown hydration ",
    "during live assistant streaming.\n\n",
    "#### Observed Checkpoints\n",
    "1. Initial hydration and enhancement bootstrap completed.\n",
    "2. Tool execution (`bash`) verified workspace readiness.\n",
    "3. Streaming frame pacing sampled via `requestAnimationFrame`.\n\n",
    "#### Sample Code Block\n",
    "```typescript\n",
    "export interface FrameMetrics {\n",
    "  readonly avgFps: number;\n",
    "  readonly p95FrameMs: number;\n",
    "  readonly longTaskCount: number;\n",
    "}\n\n",
    "export function summarizeFrames(deltas: readonly number[]): FrameMetrics {\n",
    "  const total = deltas.reduce((acc, ms) => acc + ms, 0);\n",
    "  const sorted = [...deltas].sort((a, b) => a - b);\n",
    "  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;\n",
    "  const avgMs = deltas.length > 0 ? total / deltas.length : 0;\n",
    "  return {\n",
    "    avgFps: avgMs > 0 ? Number((1000 / avgMs).toFixed(2)) : 0,\n",
    "    p95FrameMs: Number(p95.toFixed(2)),\n",
    "    longTaskCount: deltas.filter((ms) => ms > 50).length,\n",
    "  };\n",
    "}\n",
    "```\n\n",
    "#### Multi-Paragraph Notes\n",
    "Keeping long tasks below the **50ms** frame budget preserves ",
    "responsive composer input and smooth auto-scrolling ",
    "even while syntax highlighting chunks hydrate lazily.\n\n",
    "AWP_V113_STREAM_DONE",
  ];
}

async function startMockOpenAiServer() {
  const stats = {
    requests: 0,
    toolCallChunksSent: 0,
    contentChunksSent: 0,
    toolCallsTriggered: 0,
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (!url.pathname.endsWith("/chat/completions") || req.method !== "POST") {
      res.writeHead(404).end("Not found");
      return;
    }

    const bodyChunks = [];
    for await (const chunk of req) bodyChunks.push(chunk);
    const body = JSON.parse(Buffer.concat(bodyChunks).toString("utf8") || "{}");
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const model = String(body.model || "faux-v113-1");
    const { lastUserText, toolResults, toolResultText } = extractCurrentTurnInfo(messages);
    stats.requests += 1;

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const writeSse = (payload) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    if (lastUserText.includes("BENCH_V113_STREAM_PROMPT") && toolResults.length === 0) {
      stats.toolCallsTriggered += 1;
      const cmdJson = JSON.stringify({ command: "echo BENCH_V113_TOOL_OK" });
      const mid = Math.floor(cmdJson.length / 2);
      const toolStreamParts = [
        {
          role: "assistant",
          tool_calls: [{ index: 0, id: "call_bench_v113_1", type: "function", function: { name: "bash", arguments: "" } }],
        },
        {
          tool_calls: [{ index: 0, function: { arguments: cmdJson.slice(0, mid) } }],
        },
        {
          tool_calls: [{ index: 0, function: { arguments: cmdJson.slice(mid) } }],
        },
      ];

      for (const delta of toolStreamParts) {
        writeSse({
          id: "chatcmpl-bench-tool",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta, finish_reason: null }],
        });
        stats.toolCallChunksSent += 1;
        await delay(15);
      }
      writeSse({
        id: "chatcmpl-bench-tool",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 20, completion_tokens: 14, total_tokens: 34 },
      });
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    if (lastUserText.includes("BENCH_V113_STREAM_PROMPT") && toolResults.length > 0) {
      const chunks = buildStreamingChunks();
      if (!toolResultText.includes("BENCH_V113_TOOL_OK")) {
        chunks.unshift(`Tool output verification warning: ${toolResultText.slice(0, 80)}\n\n`);
      }
      for (let i = 0; i < chunks.length; i += 1) {
        const delta = i === 0 ? { role: "assistant", content: chunks[i] } : { content: chunks[i] };
        writeSse({
          id: "chatcmpl-bench-stream",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta, finish_reason: null }],
        });
        stats.contentChunksSent += 1;
        await delay(20);
      }
      writeSse({
        id: "chatcmpl-bench-stream",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 48, completion_tokens: 180, total_tokens: 228 },
      });
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    writeSse({
      id: "chatcmpl-bench-generic",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: "AWP_V113_GENERIC_OK" }, finish_reason: null }],
    });
    writeSse({
      id: "chatcmpl-bench-generic",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    });
    res.write("data: [DONE]\n\n");
    res.end();
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    stats,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await Promise.race([
    exited,
    delay(6_000).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      return exited;
    }),
  ]);
}

async function startNextServer(port, envDirs, serverLogStream) {
  const { homeDir, agentDir, projectDir } = envDirs;
  const childEnv = {
    ...process.env,
    HOME: homeDir,
    PI_CODING_AGENT_DIR: agentDir,
    PI_AGENT_DIR: agentDir,
    PI_WEB_DURABLE_DATA_DIR: agentDir,
    PI_WEB_DURABLE_EXTERNAL: "",
    PI_WEB_PASSWORD: "",
    PI_WEB_ALLOWED_ROOTS: projectDir,
    NEXT_TELEMETRY_DISABLED: "1",
    HISTFILE: "/dev/null",
    SHELL: "/bin/bash",
  };
  delete childEnv.PI_WEB_DURABLE_URL;
  delete childEnv.PI_WEB_DURABLE_TOKEN;
  delete childEnv.PI_WEB_DURABLE_SOCKET;

  const child = spawn(
    process.execPath,
    [path.join(ROOT_DIR, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: ROOT_DIR,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.pipe(serverLogStream, { end: false });
  child.stderr.pipe(serverLogStream, { end: false });

  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i += 1) {
    if (child.exitCode !== null) {
      throw new Error(`next start exited prematurely with code ${child.exitCode}`);
    }
    const res = await fetch(`${base}/api/sessions`).catch(() => null);
    if (res?.ok) return child;
    await delay(300);
  }
  throw new Error("Timed out waiting for next start readiness");
}

function seedIsolatedRuntime(envDirs, llmBaseUrl) {
  const { homeDir, agentDir, projectDir, sessionsDir } = envDirs;
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });

  writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          "faux-v113": {
            baseUrl: llmBaseUrl,
            apiKey: "faux-v113-key",
            api: "openai-completions",
            models: [{ id: "faux-v113-1", name: "Faux v1.13 Benchmark Model" }],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "faux-v113", defaultModel: "faux-v113-1" }, null, 2),
  );
  writeFileSync(path.join(projectDir, "README.md"), "# AWP v1.13 Benchmark Workspace\n");

  const zeroUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const baseTs = "2026-11-30T00:00:00.000Z";
  const rows = [
    { type: "session", version: 3, id: "bench-v113-initial", timestamp: baseTs, cwd: projectDir },
    { type: "session_info", id: "name", parentId: null, timestamp: baseTs, name: "AWP v1.13 Perf Baseline" },
    { type: "model_change", id: "mc1", parentId: "name", timestamp: baseTs, provider: "faux-v113", modelId: "faux-v113-1" },
    { type: "message", id: "u1", parentId: "mc1", timestamp: "2026-11-30T00:00:01.000Z", message: { role: "user", content: "Summarize current workspace readiness." } },
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-11-30T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Workspace checks are ready for benchmarking." }], usage: zeroUsage } },
    { type: "message", id: "u2", parentId: "a1", timestamp: "2026-11-30T00:00:03.000Z", message: { role: "user", content: "Confirm initial view baseline." } },
    { type: "message", id: "a2", parentId: "u2", timestamp: "2026-11-30T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "AWP_V113_INITIAL_READY" }], usage: zeroUsage } },
  ];
  writeFileSync(path.join(sessionsDir, "bench-v113-initial.jsonl"), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
}

function summarizeLongTasks(entries, phase) {
  const matched = entries.filter((item) => item.phase === phase && item.duration > 50);
  const totalMs = matched.reduce((sum, item) => sum + item.duration, 0);
  const maxMs = matched.length > 0 ? Math.max(...matched.map((item) => item.duration)) : 0;
  return {
    longTaskCount: matched.length,
    longTaskTotalMs: roundMs(totalMs),
    maxLongTaskMs: roundMs(maxMs),
  };
}

function summarizeFrameDeltas(deltas) {
  assert.ok(Array.isArray(deltas) && deltas.length >= 10, `Expected >= 10 rAF frames during streaming, got ${deltas?.length ?? 0}`);
  const frameCount = deltas.length;
  const totalFrameMs = deltas.reduce((sum, ms) => sum + ms, 0);
  const avgFrameMs = totalFrameMs / frameCount;
  const avgFps = avgFrameMs > 0 ? 1000 / avgFrameMs : 0;
  const sorted = [...deltas].sort((a, b) => a - b);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)));
  const p95FrameMs = sorted[p95Idx];
  const maxFrameMs = sorted[sorted.length - 1];
  const jankFrameCount = deltas.filter((ms) => ms > 50).length;

  assert.ok(Number.isFinite(avgFps) && avgFps > 0 && avgFps <= 240, `Invalid avgFps=${avgFps}`);
  assert.ok(Number.isFinite(p95FrameMs) && p95FrameMs > 0, `Invalid p95FrameMs=${p95FrameMs}`);

  return {
    frameCount,
    avgFps: Number(avgFps.toFixed(2)),
    avgFrameMs: roundMs(avgFrameMs),
    p95FrameMs: roundMs(p95FrameMs),
    maxFrameMs: roundMs(maxFrameMs),
    jankFrameCount,
  };
}

async function measureRuntimePerf(tmpRoot) {
  const envDirs = {
    homeDir: path.join(tmpRoot, "home"),
    agentDir: path.join(tmpRoot, "agent"),
    projectDir: path.join(tmpRoot, "project"),
    sessionsDir: path.join(tmpRoot, "agent", "sessions", "bench-v113-main"),
  };
  const serverLogPath = path.join(tmpRoot, "next-server.log");
  const serverLogStream = createWriteStream(serverLogPath, { flags: "a" });

  let llmServer = null;
  let server = null;
  let browser = null;
  let context = null;

  try {
    llmServer = await startMockOpenAiServer();
    seedIsolatedRuntime(envDirs, llmServer.baseUrl);
    const port = await getFreePort();
    const base = `http://127.0.0.1:${port}`;
    server = await startNextServer(port, envDirs, serverLogStream);

    if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync("/root/.cache/ms-playwright")) {
      process.env.PLAYWRIGHT_BROWSERS_PATH = "/root/.cache/ms-playwright";
    }
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });

    await context.addInitScript(() => {
      localStorage.setItem("pi-locale", "zh-CN");
      localStorage.setItem("pi-theme", "dark");
      if (window.__AWP_BENCH_PERF__) return;

      const longTasks = [];
      let activePhase = "initialLoad";
      const phaseFrames = { streaming: [] };
      let rafRunning = false;
      let rafId = 0;
      let lastRafTs = 0;

      let observerSupported = false;
      if (typeof PerformanceObserver === "function") {
        try {
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              longTasks.push({
                phase: activePhase,
                startTime: entry.startTime,
                duration: entry.duration,
                name: entry.name || "self",
              });
            }
          });
          observer.observe({ entryTypes: ["longtask"] });
          observerSupported = true;
        } catch {
          observerSupported = false;
        }
      }

      const rafTick = (now) => {
        if (!rafRunning) return;
        if (lastRafTs > 0) {
          const delta = now - lastRafTs;
          if (delta > 0 && Array.isArray(phaseFrames[activePhase])) {
            phaseFrames[activePhase].push(delta);
          }
        }
        lastRafTs = now;
        rafId = requestAnimationFrame(rafTick);
      };

      window.__AWP_BENCH_PERF__ = {
        observerSupported,
        setPhase(phase) {
          activePhase = phase;
        },
        startFrames(phase) {
          activePhase = phase;
          if (!Array.isArray(phaseFrames[phase])) phaseFrames[phase] = [];
          phaseFrames[phase].length = 0;
          rafRunning = true;
          lastRafTs = 0;
          rafId = requestAnimationFrame(rafTick);
        },
        stopFrames() {
          rafRunning = false;
          if (rafId) cancelAnimationFrame(rafId);
          rafId = 0;
          lastRafTs = 0;
        },
        snapshot() {
          return {
            observerSupported,
            longTasks: longTasks.slice(),
            phaseFrames: Object.fromEntries(
              Object.entries(phaseFrames).map(([k, arr]) => [k, arr.slice()]),
            ),
          };
        },
      };
    });

    const page = await context.newPage();
    page.setDefaultTimeout(30_000);

    const pageErrors = [];
    const http5xx = [];
    const apiErrors = [];
    const initialChunkRequests = [];
    let collectingInitialChunks = true;

    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("request", (req) => {
      if (!collectingInitialChunks) return;
      const pathname = new URL(req.url()).pathname;
      if (pathname.startsWith("/_next/static/chunks/") && pathname.endsWith(".js")) {
        initialChunkRequests.push(pathname.slice("/_next/static/chunks/".length));
      }
    });
    page.on("response", (res) => {
      const status = res.status();
      const urlObj = new URL(res.url());
      if (status >= 500) {
        if (!(status === 503 && urlObj.pathname.endsWith("/proof"))) {
          http5xx.push(`${status} ${res.url()}`);
        }
        return;
      }
      if (status >= 400 && urlObj.pathname.startsWith("/api/")) {
        const isExpectedCasOrSync409 =
          status === 409 &&
          (urlObj.pathname === "/api/enhancement-state" || urlObj.pathname.startsWith("/api/sessions/"));
        if (!isExpectedCasOrSync409) {
          apiErrors.push(`${status} ${res.url()}`);
        }
      }
    });

    // (a) Initial load phase
    const initialStart = performance.now();
    await page.goto(`${base}/?session=bench-v113-initial`, { waitUntil: "domcontentloaded" });
    await page.getByText("AWP_V113_INITIAL_READY").waitFor({ state: "visible" });
    await page.waitForFunction(() => Boolean(window.__PI_WEB_ENHANCEMENTS_LOADED__), {}, { timeout: 25_000 });
    await delay(1500);
    const initialLoadDurationMs = roundMs(performance.now() - initialStart);
    collectingInitialChunks = false;

    const uniqueInitialChunks = [...new Set(initialChunkRequests)];
    assert.ok(uniqueInitialChunks.length >= 1, "Expected at least 1 initial /_next/static/chunks/*.js request");

    // (b) Streaming phase (tool call + 25+ SSE chunks with Markdown code block)
    const composer = page.locator("textarea.chat-input-textarea");
    await composer.waitFor({ state: "visible", timeout: 15_000 });
    await page.evaluate(() => window.__AWP_BENCH_PERF__.startFrames("streaming"));
    const streamStart = performance.now();
    await composer.click();
    await composer.fill("BENCH_V113_STREAM_PROMPT");
    await composer.press("Enter");
    await page.getByText("AWP_V113_STREAM_DONE").waitFor({ state: "visible", timeout: 30_000 });
    await delay(350);
    await page.evaluate(() => window.__AWP_BENCH_PERF__.stopFrames());
    const streamingDurationMs = roundMs(performance.now() - streamStart);

    // (c) Rapid typing phase (80+ characters)
    await page.evaluate(() => window.__AWP_BENCH_PERF__.setPhase("idle"));
    await delay(250);
    await composer.click();
    await composer.fill("");
    await page.evaluate(() => window.__AWP_BENCH_PERF__.setPhase("typing"));
    const typingPayload =
      "Benchmarking continuous rapid typing latency across React composer state and enhancement observers in v1.13.0!";
    assert.ok(typingPayload.length >= MIN_TYPING_CHARS, `Typing payload must be >= ${MIN_TYPING_CHARS} chars`);
    const typingStart = performance.now();
    await composer.pressSequentially(typingPayload, { delay: 10 });
    await delay(200);
    await page.evaluate(() => window.__AWP_BENCH_PERF__.setPhase("done"));
    const typingDurationMs = roundMs(performance.now() - typingStart);
    const actualTypedValue = await composer.inputValue();
    assert.equal(actualTypedValue, typingPayload, "Composer input value mismatch after rapid typing");

    // Collect telemetry & validate bounds
    const telemetry = await page.evaluate(() => window.__AWP_BENCH_PERF__.snapshot());
    assert.equal(telemetry.observerSupported, true, "PerformanceObserver longtask must be supported in Chromium");
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(" | ")}`);
    assert.deepEqual(http5xx, [], `Unexpected 5xx responses: ${http5xx.join(" | ")}`);
    assert.deepEqual(apiErrors, [], `Unexpected 4xx API responses: ${apiErrors.join(" | ")}`);

    const totalSseChunks = llmServer.stats.toolCallChunksSent + llmServer.stats.contentChunksSent;
    assert.ok(
      totalSseChunks >= MIN_STREAM_CHUNKS && llmServer.stats.contentChunksSent >= MIN_STREAM_CHUNKS,
      `Expected >= ${MIN_STREAM_CHUNKS} SSE chunks, got content=${llmServer.stats.contentChunksSent}, total=${totalSseChunks}`,
    );
    assert.ok(llmServer.stats.toolCallsTriggered >= 1, "Expected at least 1 tool call executed during streaming");

    const initialLt = summarizeLongTasks(telemetry.longTasks, "initialLoad");
    const streamingLt = summarizeLongTasks(telemetry.longTasks, "streaming");
    const typingLt = summarizeLongTasks(telemetry.longTasks, "typing");
    const frameStats = summarizeFrameDeltas(telemetry.phaseFrames.streaming);

    const allLongTasks = telemetry.longTasks.filter((t) => t.duration > 50);
    const totalLongTaskCount = allLongTasks.length;
    const totalLongTaskMs = roundMs(allLongTasks.reduce((sum, t) => sum + t.duration, 0));

    return {
      initialChunkRequestCount: uniqueInitialChunks.length,
      initialChunkRequestTotal: initialChunkRequests.length,
      runtimePerf: {
        observerSupported: telemetry.observerSupported,
        initialLoad: {
          durationMs: initialLoadDurationMs,
          initialChunkRequestCount: uniqueInitialChunks.length,
          ...initialLt,
        },
        streaming: {
          durationMs: streamingDurationMs,
          sseChunkCount: llmServer.stats.contentChunksSent,
          totalSseChunkCount: totalSseChunks,
          toolCallCount: llmServer.stats.toolCallsTriggered,
          ...frameStats,
          ...streamingLt,
        },
        typing: {
          durationMs: typingDurationMs,
          typedCharCount: typingPayload.length,
          ...typingLt,
        },
        summary: {
          totalLongTaskCount,
          totalLongTaskMs,
          pageErrors: pageErrors.length,
          http5xx: http5xx.length,
          apiErrors: apiErrors.length,
        },
      },
    };
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await stopChildProcess(server).catch(() => {});
    await llmServer?.close().catch(() => {});
    serverLogStream.end();
  }
}

function formatHumanSummary(report) {
  const { clientBudget, promptContext, workspaceSnapshot, moduleLineCounts, runtimePerf } = report;
  return [
    "=== AWP v1.13.0 Performance Benchmark ===",
    `buildId: ${clientBudget.buildId} (${clientBudget.source})`,
    `clientBudget: next=${clientBudget.initialNextGzipBytes} B | enh=${clientBudget.enhancementGzipBytes} B | css=${clientBudget.initialCssGzipBytes} B | staticJs=${clientBudget.initialStaticJsGzipBytes} B | chunks=${clientBudget.initialChunkRequestCount}`,
    `promptContext: cold=${promptContext.coldMs} ms | warmAvg=${promptContext.warmAvgMs} ms | speedup=${promptContext.speedup}x`,
    `workspaceSnapshot(${workspaceSnapshot.fileCount} files): full=${workspaceSnapshot.firstFullMs} ms | incremental=${workspaceSnapshot.secondIncrementalMs} ms | speedup=${workspaceSnapshot.speedup}x`,
    `moduleLineCounts: ${moduleLineCounts.moduleCount} modules, total=${moduleLineCounts.totalLines} lines`,
    `runtimePerf.initialLoad: ${runtimePerf.initialLoad.durationMs} ms | longTasks=${runtimePerf.initialLoad.longTaskCount} (${runtimePerf.initialLoad.longTaskTotalMs} ms, max=${runtimePerf.initialLoad.maxLongTaskMs} ms)`,
    `runtimePerf.streaming: ${runtimePerf.streaming.durationMs} ms | chunks=${runtimePerf.streaming.sseChunkCount} | tools=${runtimePerf.streaming.toolCallCount} | fps=${runtimePerf.streaming.avgFps} | p95Frame=${runtimePerf.streaming.p95FrameMs} ms | frames=${runtimePerf.streaming.frameCount} | longTasks=${runtimePerf.streaming.longTaskCount} (${runtimePerf.streaming.longTaskTotalMs} ms, max=${runtimePerf.streaming.maxLongTaskMs} ms)`,
    `runtimePerf.typing(${runtimePerf.typing.typedCharCount} chars): ${runtimePerf.typing.durationMs} ms | longTasks=${runtimePerf.typing.longTaskCount} (${runtimePerf.typing.longTaskTotalMs} ms, max=${runtimePerf.typing.maxLongTaskMs} ms)`,
    "=========================================",
  ].join("\n");
}

async function main() {
  const { jsonOnly, saveBaselinePath } = parseCliArgs(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
  const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
  const tempRoot = mkdtempSync(path.join(tmpBase, "awp-bench-v113-"));

  try {
    const staticClientBudget = measureStaticClientBudget();
    const promptContext = await benchPromptContext(tempRoot);
    const workspaceSnapshot = await benchWorkspaceSnapshot(tempRoot);
    const moduleLineCounts = measureModuleLineCounts();
    const browserResult = await measureRuntimePerf(tempRoot);

    const report = {
      ok: true,
      benchmark: "awp-v113-perf",
      packageVersion: pkg.version,
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      clientBudget: {
        ...staticClientBudget,
        initialChunkRequestCount: browserResult.initialChunkRequestCount,
        initialChunkRequestTotal: browserResult.initialChunkRequestTotal,
      },
      promptContext,
      workspaceSnapshot,
      moduleLineCounts,
      runtimePerf: browserResult.runtimePerf,
    };

    const jsonText = JSON.stringify(report, null, 2);
    if (saveBaselinePath) {
      mkdirSync(path.dirname(saveBaselinePath), { recursive: true });
      writeFileSync(saveBaselinePath, `${jsonText}\n`, "utf8");
    }

    if (jsonOnly) {
      console.log(jsonText);
    } else {
      console.log(formatHumanSummary(report));
      console.log(jsonText);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

await main();
