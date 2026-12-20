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
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.ok(existsSync(join(root, ".next/BUILD_ID")), "Missing .next/BUILD_ID — run npm run build first");

const tmpBase = process.platform === "linux" && tmpdir() === "/tmp" ? "/var/tmp" : tmpdir();
const tmpRoot = mkdtempSync(join(tmpBase, "awp-v113-gate-"));
const homeDir = join(tmpRoot, "home");
const agentDir = join(tmpRoot, "agent");
const projectDir = join(tmpRoot, "project");
const sessionsDir = join(agentDir, "sessions", "e2e-v113-main");

console.log(`[v1.13.0 Gate] tmpRoot=${tmpRoot}`);

function git(args, envExtra = {}) {
  return execFileSync("git", args, {
    cwd: projectDir,
    env: { ...process.env, ...envExtra },
    encoding: "utf8",
  }).trim();
}

async function getFreePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return port;
}

async function waitForCondition(fn, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(120);
  }
  throw new Error(lastError ? `${message}: ${lastError.message}` : message);
}

function walkChunkFiles(dir, prefix = "") {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkChunkFiles(join(dir, entry.name), rel));
    } else if (entry.name.endsWith(".js") && !entry.name.startsWith("webpack-")) {
      results.push(rel);
    }
  }
  return results;
}

const LAZY_CHUNK_CHECKS = [
  {
    key: "enLocale",
    label: "en i18n locale",
    match: (content, file) =>
      !file.startsWith("app/")
      && content.includes("Ask in new chat")
      && content.includes("No sessions found"),
  },
  {
    key: "zhTWLocale",
    label: "zh-TW i18n locale",
    match: (content, file) =>
      !file.startsWith("app/")
      && content.includes("外觀與語言")
      && content.includes("儲存標題"),
  },
  {
    key: "swarmPanel",
    label: "SwarmPanel / swarm-messages",
    match: (content, file) =>
      !file.startsWith("app/")
      && (content.includes("SwarmPanelView") || content.includes("swarm.board.emptyTitle")),
  },
  {
    key: "fileExplorer",
    label: "FileExplorer",
    match: (content, file) =>
      !file.startsWith("app/")
      && content.includes("data-git-review-all")
      && content.includes("data-git-file-stage"),
  },
  {
    key: "settingsPanel",
    label: "SettingsPanel",
    match: (content, file) =>
      !file.startsWith("app/")
      && content.includes("settings-language-select")
      && content.includes("settings-theme-options"),
  },
  {
    key: "fileViewer",
    label: "FileViewer",
    match: (content, file) =>
      !file.startsWith("app/")
      && content.includes("file-viewer-path")
      && content.includes("data-diff-next-file"),
  },
  {
    key: "mermaidBlock",
    label: "MermaidBlock",
    match: (content, file) =>
      !file.startsWith("app/")
      && content.includes("MermaidBlock")
      && content.includes("downloadMermaidSvg"),
  },
  {
    key: "lazyCodeHighlighter",
    label: "LazyCodeHighlighter",
    match: (content, file) =>
      !file.startsWith("app/")
      && content.includes("LazyCodeHighlighter"),
  },
  {
    key: "prismHighlighter",
    label: "Prism / react-syntax-highlighter",
    match: (content, file) =>
      !file.startsWith("app/")
      && (content.includes("PrismAsyncLight") || (content.includes("react-syntax-highlighter") && !content.includes("file-viewer-path"))),
  },
  {
    key: "markdownRenderer",
    label: "MarkdownRenderer / react-markdown",
    allowAsyncPreload: true,
    match: (content, file) =>
      !file.startsWith("app/")
      && (content.includes("MarkdownRenderer") || content.includes("react-markdown")),
  },
];

function discoverLazyBuildChunks() {
  const chunksDir = join(root, ".next/static/chunks");
  const files = walkChunkFiles(chunksDir);
  const byKey = Object.fromEntries(LAZY_CHUNK_CHECKS.map((item) => [item.key, new Set()]));

  for (const file of files) {
    const content = readFileSync(join(chunksDir, file), "utf8");
    for (const check of LAZY_CHUNK_CHECKS) {
      if (check.match(content, file)) {
        byKey[check.key].add(file);
      }
    }
  }

  for (const check of LAZY_CHUNK_CHECKS) {
    assert.ok(
      byKey[check.key].size > 0,
      `Expected at least one lazy chunk for ${check.label} in .next/static/chunks`,
    );
  }
  return byKey;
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

function buildV113StreamingChunks() {
  return [
    "### v1.13.0 Stream Verification\n\n",
    "Verifying **React hot-path rendering**, ",
    "`PerformanceObserver` long-task budget, ",
    "and lazy syntax highlighting.\n\n",
    "1. First phase completed tool check.\n",
    "2. Second phase streams markdown and TypeScript.\n",
    "3. Third phase verifies smooth rAF cadence.\n\n",
    "```typescript\n",
    "export interface StreamMetrics {\n",
    "  readonly chunks: number;\n",
    "  readonly avgFps: number;\n",
    "  readonly jankFrames: number;\n",
    "}\n\n",
    "export function formatMetrics(m: StreamMetrics): string {\n",
    "  const label = `fps=${m.avgFps}`;\n",
    "  const count = m.chunks + 1;\n",
    "  return `${label}:${count}:${m.jankFrames}`;\n",
    "}\n",
    "```\n\n",
    "Streaming paragraph A: maintaining 60fps during token bursts. ",
    "Streaming paragraph B: avoiding idle DOM scans. ",
    "Streaming paragraph C: deferring heavy highlight chunks. ",
    "Streaming paragraph D: keeping composer responsive. ",
    "Streaming paragraph E: validating tool disclosure card. ",
    "Streaming paragraph F: validating thinking block preview. ",
    "Streaming paragraph G: finalizing output.\n\n",
    "AWP_V113_STREAM_OK",
  ];
}

async function startMockOpenAiServer() {
  const requests = [];
  const stats = {
    toolCallChunksSent: 0,
    thinkingChunksSent: 0,
    contentChunksSent: 0,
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

    requests.push({
      model,
      lastUserText: lastUserText.slice(0, 200),
      toolResultCount: toolResults.length,
    });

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

    const finishStream = (id, finishReason, usage = { prompt_tokens: 24, completion_tokens: 32, total_tokens: 56 }) => {
      writeSse({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
        usage,
      });
      res.write("data: [DONE]\n\n");
      res.end();
    };

    if (lastUserText.includes("E2E_V113_STREAM_PROMPT") && toolResults.length === 0) {
      const cmdJson = JSON.stringify({ command: "echo E2E_V113_TOOL_OK" });
      const mid = Math.floor(cmdJson.length / 2);
      const deltas = [
        { role: "assistant", reasoning_content: "Planning workspace check before executing bash tool. " },
        { reasoning_content: "Ready to run echo E2E_V113_TOOL_OK." },
        { tool_calls: [{ index: 0, id: "call_v113_stream_1", type: "function", function: { name: "bash", arguments: "" } }] },
        { tool_calls: [{ index: 0, function: { arguments: cmdJson.slice(0, mid) } }] },
        { tool_calls: [{ index: 0, function: { arguments: cmdJson.slice(mid) } }] },
      ];
      for (const delta of deltas) {
        writeSse({
          id: "chatcmpl-v113-tool",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta, finish_reason: null }],
        });
        if (delta.reasoning_content) stats.thinkingChunksSent += 1;
        if (delta.tool_calls) stats.toolCallChunksSent += 1;
        await delay(15);
      }
      finishStream("chatcmpl-v113-tool", "tool_calls");
      return;
    }

    if (lastUserText.includes("E2E_V113_STREAM_PROMPT") && toolResults.length > 0) {
      const thinkingParts = [
        "Analyzing tool output for E2E_V113_TOOL_OK. ",
        "Checking main-thread frame pacing across chunks. ",
        "Verifying React markdown hydration and lazy code blocks. ",
        "Preparing final response summary. ",
      ];
      for (let i = 0; i < thinkingParts.length; i += 1) {
        const delta = i === 0
          ? { role: "assistant", reasoning_content: thinkingParts[i] }
          : { reasoning_content: thinkingParts[i] };
        writeSse({
          id: "chatcmpl-v113-stream",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta, finish_reason: null }],
        });
        stats.thinkingChunksSent += 1;
        await delay(15);
      }

      const contentParts = buildV113StreamingChunks();
      if (!toolResultText.includes("E2E_V113_TOOL_OK")) {
        contentParts.unshift(`Unexpected tool output: ${toolResultText.slice(0, 80)}\n\n`);
      }
      for (const part of contentParts) {
        writeSse({
          id: "chatcmpl-v113-stream",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
        });
        stats.contentChunksSent += 1;
        await delay(18);
      }
      finishStream("chatcmpl-v113-stream", "stop", { prompt_tokens: 64, completion_tokens: 210, total_tokens: 274 });
      return;
    }

    if (lastUserText.includes("E2E_QUICK_REPLY_PROMPT")) {
      writeSse({
        id: "chatcmpl-v113-quick",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{
          index: 0,
          delta: {
            role: "assistant",
            content: "测试环境已验证通过，所有测试全部通过。确认无误后建议直接安装到正式环境。",
          },
          finish_reason: null,
        }],
      });
      finishStream("chatcmpl-v113-quick", "stop");
      return;
    }

    if (lastUserText.includes("安装到正式版")) {
      writeSse({
        id: "chatcmpl-v113-quick-exec",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: { role: "assistant", content: "E2E_QUICK_REPLY_EXECUTED_OK" }, finish_reason: null }],
      });
      finishStream("chatcmpl-v113-quick-exec", "stop");
      return;
    }

    if (lastUserText.includes("E2E_BG_COMPLETE_PROMPT")) {
      await delay(2800);
      writeSse({
        id: "chatcmpl-v113-bg",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: { role: "assistant", content: "AWP_V113_BG_DONE" }, finish_reason: null }],
      });
      finishStream("chatcmpl-v113-bg", "stop");
      return;
    }

    if (lastUserText.includes("E2E_V113_STOPWATCH_PROMPT")) {
      const parts = [
        "Stopwatch step 1... ",
        "step 2... ",
        "step 3... ",
        "step 4... ",
        "step 5... ",
        "AWP_V113_STOPWATCH_DONE",
      ];
      for (let i = 0; i < parts.length; i += 1) {
        const delta = i === 0 ? { role: "assistant", content: parts[i] } : { content: parts[i] };
        writeSse({
          id: "chatcmpl-v113-stopwatch",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta, finish_reason: null }],
        });
        if (i < parts.length - 1) await delay(380);
      }
      finishStream("chatcmpl-v113-stopwatch", "stop");
      return;
    }

    const reply = lastUserText.includes("你好世界_IME_OK")
      ? "IME_REPLY_OK"
      : lastUserText.includes("SELECTABLE_ANNOTATION_PHRASE_V113")
        ? "ANNOTATION_REPLY_OK"
        : "AWP_V113_GENERIC_OK";

    writeSse({
      id: "chatcmpl-v113-generic",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: null }],
    });
    finishStream("chatcmpl-v113-generic", "stop");
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    stats,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const serverLogPath = join(tmpRoot, "next-server.log");
const serverLogStream = createWriteStream(serverLogPath, { flags: "a" });

let llmServer = null;
let server = null;
let browser = null;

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

async function startNextServer(port) {
  const childEnv = {
    ...process.env,
    HOME: homeDir,
    PI_CODING_AGENT_DIR: agentDir,
    PI_AGENT_DIR: agentDir,
    PI_WEB_DURABLE_DATA_DIR: agentDir,
    PI_WEB_PASSWORD: "",
    PI_WEB_ALLOWED_ROOTS: projectDir,
    NEXT_TELEMETRY_DISABLED: "1",
    HISTFILE: "/dev/null",
    SHELL: "/bin/bash",
  };
  delete childEnv.PI_WEB_DURABLE_EXTERNAL;
  delete childEnv.PI_WEB_DURABLE_URL;
  delete childEnv.PI_WEB_DURABLE_TOKEN;
  delete childEnv.PI_WEB_DURABLE_SOCKET;

  const child = spawn(
    process.execPath,
    [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: root,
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

function createSeedFiles(llmBaseUrl) {
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });

  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          "faux-v113": {
            baseUrl: llmBaseUrl,
            apiKey: "faux-v113-key",
            api: "openai-completions",
            models: [{ id: "faux-v113-1", name: "Faux v1.13 Test Model", reasoning: true }],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "faux-v113", defaultModel: "faux-v113-1" }, null, 2),
  );

  git(["init", "-b", "main"]);
  git(["config", "user.name", "AWP E2E"]);
  git(["config", "user.email", "e2e@awp.invalid"]);
  writeFileSync(join(projectDir, "README.md"), "# AWP v1.13.0 E2E Workspace\n");
  writeFileSync(join(projectDir, "sample.ts"), "export const v113 = true;\n");
  git(["add", "-A"]);
  git(["commit", "-m", "chore: init v113 e2e repo"]);

  const zeroUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };

  const mainRows = [
    { type: "session", version: 3, id: "e2e-v113-main", timestamp: "2026-11-30T01:00:00.000Z", cwd: projectDir },
    { type: "session_info", id: "name", parentId: null, timestamp: "2026-11-30T01:00:00.000Z", name: "AWP v1.13 Main Gate" },
    { type: "model_change", id: "mc1", parentId: "name", timestamp: "2026-11-30T01:00:00.000Z", provider: "faux-v113", modelId: "faux-v113-1" },
    {
      type: "message",
      id: "m-u1",
      parentId: "mc1",
      timestamp: "2026-11-30T01:00:02.000Z",
      message: { role: "user", content: "Initial baseline prompt" },
    },
    {
      type: "message",
      id: "m-a1",
      parentId: "m-u1",
      timestamp: "2026-11-30T01:00:04.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "AWP_V113_MAIN_BEFORE_COMPACTION" }], usage: zeroUsage },
    },
    {
      type: "compaction",
      id: "m-cmp1",
      parentId: "m-a1",
      timestamp: "2026-11-30T01:00:06.000Z",
      summary: "## Compaction Summary\n\nPreserved checkpoint: AWP_V113_COMPACTION_BODY.",
      firstKeptEntryId: "m-u1",
      tokensBefore: 12000,
    },
    {
      type: "message",
      id: "m-u2",
      parentId: "m-cmp1",
      timestamp: "2026-11-30T01:00:08.000Z",
      message: { role: "user", content: "Post compaction check" },
    },
    {
      type: "message",
      id: "m-a2",
      parentId: "m-u2",
      timestamp: "2026-11-30T01:00:10.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "AWP_V113_MAIN_READY. Selectable target: SELECTABLE_ANNOTATION_PHRASE_V113." }],
        usage: zeroUsage,
      },
    },
  ];
  writeFileSync(join(sessionsDir, "e2e-v113-main.jsonl"), mainRows.map((r) => JSON.stringify(r)).join("\n") + "\n");

  const secondaryRows = [
    { type: "session", version: 3, id: "e2e-v113-secondary", timestamp: "2026-11-30T00:59:00.000Z", cwd: projectDir },
    { type: "session_info", id: "name", parentId: null, timestamp: "2026-11-30T00:59:00.000Z", name: "AWP v1.13 Secondary Gate" },
    { type: "model_change", id: "mc1", parentId: "name", timestamp: "2026-11-30T00:59:00.000Z", provider: "faux-v113", modelId: "faux-v113-1" },
    {
      type: "message",
      id: "s-u1",
      parentId: "mc1",
      timestamp: "2026-11-30T00:59:02.000Z",
      message: { role: "user", content: "Secondary baseline prompt" },
    },
    {
      type: "message",
      id: "s-a1",
      parentId: "s-u1",
      timestamp: "2026-11-30T00:59:04.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "AWP_V113_SECONDARY_READY" }], usage: zeroUsage },
    },
  ];
  writeFileSync(join(sessionsDir, "e2e-v113-secondary.jsonl"), secondaryRows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

async function openContext(b) {
  const context = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    localStorage.setItem("pi-theme", "dark");

    if (window.__AWP_V113_PROBE__) return;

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

    const intervalDelays = [];
    const intervalFires = [];
    const origSetInterval = window.setInterval.bind(window);
    window.setInterval = function patchedSetInterval(fn, delayMs, ...args) {
      const normalized = Number(delayMs) || 0;
      intervalDelays.push(normalized);
      if (typeof fn === "function" && normalized >= 700 && normalized <= 900) {
        const wrapped = (...callArgs) => {
          intervalFires.push({ delayMs: normalized, ts: Date.now() });
          return fn(...callArgs);
        };
        return origSetInterval(wrapped, delayMs, ...args);
      }
      return origSetInterval(fn, delayMs, ...args);
    };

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

    window.__AWP_V113_PROBE__ = {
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
      getIntervalTelemetry() {
        return {
          delays: intervalDelays.slice(),
          near800Fires: intervalFires.slice(),
        };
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
  const chunkRequests = [];
  const durableRequests = [];

  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("request", (req) => {
    const urlObj = new URL(req.url());
    if (urlObj.pathname.startsWith("/_next/static/chunks/") && urlObj.pathname.endsWith(".js")) {
      chunkRequests.push({
        file: urlObj.pathname.slice("/_next/static/chunks/".length),
        pathname: urlObj.pathname,
        ts: Date.now(),
      });
    }
    if (urlObj.pathname === "/api/durable") {
      durableRequests.push({ method: req.method(), url: req.url(), ts: Date.now() });
    }
  });
  page.on("response", (res) => {
    const status = res.status();
    const urlObj = new URL(res.url());
    if (status >= 500) {
      const isExpectedProofNoAuth = status === 503 && urlObj.pathname.endsWith("/proof");
      if (!isExpectedProofNoAuth) {
        http5xx.push(`${status} ${res.url()}`);
      }
      return;
    }
    if (status >= 400 && urlObj.pathname.startsWith("/api/")) {
      const isExpectedCasOrSync409 =
        status === 409
        && (urlObj.pathname === "/api/enhancement-state" || urlObj.pathname.startsWith("/api/sessions/"));
      if (!isExpectedCasOrSync409) {
        apiErrors.push(`${status} ${res.url()}`);
      }
    }
  });

  return { context, page, pageErrors, http5xx, apiErrors, chunkRequests, durableRequests };
}

async function waitEnhancementsReady(page) {
  await page.waitForFunction(() => Boolean(window.__PI_WEB_STANDALONE_VERSION__), {}, { timeout: 25_000 });
}

function assertCleanPage(pageErrors, http5xx, apiErrors, label) {
  assert.deepEqual(pageErrors, [], `${label}: unexpected pageerror: ${pageErrors.join(" | ")}`);
  assert.deepEqual(http5xx, [], `${label}: unexpected 5xx response: ${http5xx.join(" | ")}`);
  assert.deepEqual(apiErrors, [], `${label}: unexpected 4xx API response: ${apiErrors.join(" | ")}`);
}

function summarizeFrameDeltas(deltas) {
  assert.ok(Array.isArray(deltas) && deltas.length >= 10, `Expected >= 10 rAF frames, got ${deltas?.length ?? 0}`);
  const frameCount = deltas.length;
  const totalFrameMs = deltas.reduce((sum, ms) => sum + ms, 0);
  const avgFrameMs = totalFrameMs / frameCount;
  const avgFps = Number((1000 / avgFrameMs).toFixed(2));
  const sorted = [...deltas].sort((a, b) => a - b);
  const p95FrameMs = Number(sorted[Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)))].toFixed(3));
  const maxFrameMs = Number(sorted[sorted.length - 1].toFixed(3));
  const jankFrameCount = deltas.filter((ms) => ms > 50).length;
  return { frameCount, avgFps, avgFrameMs: Number(avgFrameMs.toFixed(3)), p95FrameMs, maxFrameMs, jankFrameCount };
}

try {
  const lazyChunks = discoverLazyBuildChunks();

  llmServer = await startMockOpenAiServer();
  createSeedFiles(llmServer.baseUrl);

  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  server = await startNextServer(port);

  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync("/root/.cache/ms-playwright")) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = "/root/.cache/ms-playwright";
  }
  browser = await chromium.launch({ headless: true });

  const { context, page, pageErrors, http5xx, apiErrors, chunkRequests, durableRequests } = await openContext(browser);

  // =========================================================================
  // Gate 1: 首屏深拆与按需加载验证
  // =========================================================================
  console.log("[Gate 1] Verifying initial / chunk split & on-demand en/zh-CN i18n switching...");
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await page.locator("textarea.chat-input-textarea").waitFor({ state: "visible" });
  await waitEnhancementsReady(page);
  await delay(1500);

  const initialChunkFiles = [...new Set(chunkRequests.map((item) => item.file))];
  assert.ok(initialChunkFiles.length >= 1, "Expected initial /_next/static/chunks/*.js requests on /");

  for (const check of LAZY_CHUNK_CHECKS) {
    if (check.allowAsyncPreload) continue;
    for (const file of lazyChunks[check.key]) {
      assert.equal(
        initialChunkFiles.includes(file),
        false,
        `Initial load of / must NOT fetch ${check.label} chunk (${file})`,
      );
    }
  }

  for (const file of initialChunkFiles) {
    if (file.startsWith("webpack-")) continue;
    const diskPath = join(root, ".next/static/chunks", file);
    if (!existsSync(diskPath)) continue;
    const content = readFileSync(diskPath, "utf8");
    for (const check of LAZY_CHUNK_CHECKS) {
      if (check.allowAsyncPreload && lazyChunks[check.key].has(file)) continue;
      assert.equal(
        check.match(content, file),
        false,
        `Initial chunk ${file} statically contains ${check.label}`,
      );
    }
  }

  const revealSidebar = page.getByRole("button", { name: "显示侧边栏", exact: true });
  if (await revealSidebar.isVisible()) await revealSidebar.click();

  const settingsBtn = page.getByRole("button", { name: "设置", exact: true });
  await settingsBtn.waitFor({ state: "visible" });
  await settingsBtn.click();

  const settingsDialog = page.locator('[role="dialog"].settings-dialog-backdrop');
  await settingsDialog.waitFor({ state: "visible" });

  await waitForCondition(
    () => [...lazyChunks.settingsPanel].some((f) => chunkRequests.some((r) => r.file === f)),
    15_000,
    "SettingsPanel lazy chunk was not loaded on demand",
  );

  const langSelect = page.locator("#settings-language-select");
  await langSelect.waitFor({ state: "visible" });
  assert.equal(await langSelect.inputValue(), "zh-CN");

  await langSelect.selectOption("en");
  await waitForCondition(
    () => [...lazyChunks.enLocale].some((f) => chunkRequests.some((r) => r.file === f)),
    15_000,
    "en locale lazy chunk was not dynamically loaded when switching to en",
  );
  await page.waitForFunction(() => document.documentElement.lang === "en", {}, { timeout: 15_000 });
  await page.locator('[role="dialog"][aria-label="Settings"]').waitFor({ state: "visible" });
  await page.getByText("Appearance & Language", { exact: true }).waitFor({ state: "visible" });

  await langSelect.selectOption("zh-CN");
  await page.waitForFunction(() => document.documentElement.lang === "zh-CN", {}, { timeout: 15_000 });
  await page.locator('[role="dialog"][aria-label="设置"]').waitFor({ state: "visible" });
  await page.getByText("外观与语言", { exact: true }).waitFor({ state: "visible" });

  await page.keyboard.press("Escape");
  await settingsDialog.waitFor({ state: "hidden" });
  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 1");
  console.log(`[Gate 1] PASSED (initialChunks=${initialChunkFiles.length}, zero lazy leaks, dynamic en<->zh-CN verified)`);

  // =========================================================================
  // Gate 2: 空闲零轮询与流式渲染性能验证
  // =========================================================================
  console.log("[Gate 2] Verifying >=2.2s idle zero-800ms scan & >=30-chunk streaming perf...");
  await page.goto(`${base}/?session=e2e-v113-main`, { waitUntil: "domcontentloaded" });
  await page.getByText("AWP_V113_MAIN_READY").waitFor({ state: "visible" });
  await waitEnhancementsReady(page);
  await delay(1200);

  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const readPerfMetrics = async () => Object.fromEntries(
    (await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]),
  );

  const durableBeforeIdle = durableRequests.length;
  const intervalsBeforeIdle = await page.evaluate(() => window.__AWP_V113_PROBE__.getIntervalTelemetry());
  const metricsBeforeIdle = await readPerfMetrics();

  await delay(2500);

  const metricsAfterIdle = await readPerfMetrics();
  const intervalsAfterIdle = await page.evaluate(() => window.__AWP_V113_PROBE__.getIntervalTelemetry());
  const durableAfterIdle = durableRequests.length;

  const idleDurablePolls = durableAfterIdle - durableBeforeIdle;
  const idle800msFires = intervalsAfterIdle.near800Fires.length - intervalsBeforeIdle.near800Fires.length;
  const idle800msRegistrations = intervalsAfterIdle.delays.filter((d) => d >= 750 && d <= 850).length;
  const idleLayoutDelta = Math.round((metricsAfterIdle.LayoutCount ?? 0) - (metricsBeforeIdle.LayoutCount ?? 0));

  assert.equal(idleDurablePolls, 0, `Expected 0 idle /api/durable polls in 2500ms, got ${idleDurablePolls}`);
  assert.equal(idle800msRegistrations, 0, `Expected 0 ~800ms setInterval registrations, got ${idle800msRegistrations}`);
  assert.equal(idle800msFires, 0, `Expected 0 ~800ms timer ticks during 2500ms idle window, got ${idle800msFires}`);
  assert.ok(idleLayoutDelta <= 10, `Expected <= 10 idle layouts in 2500ms, got ${idleLayoutDelta}`);

  const composer = page.locator("textarea.chat-input-textarea");
  await composer.waitFor({ state: "visible" });
  await page.evaluate(() => window.__AWP_V113_PROBE__.startFrames("streaming"));
  await composer.click();
  await composer.fill("E2E_V113_STREAM_PROMPT");
  await composer.press("Enter");

  await page.getByText("AWP_V113_STREAM_OK").waitFor({ state: "visible", timeout: 30_000 });
  await delay(300);
  await page.evaluate(() => window.__AWP_V113_PROBE__.stopFrames());

  const totalStreamSseChunks = llmServer.stats.toolCallChunksSent + llmServer.stats.thinkingChunksSent + llmServer.stats.contentChunksSent;
  assert.ok(totalStreamSseChunks >= 30, `Expected >= 30 SSE chunks, got ${totalStreamSseChunks}`);
  assert.ok(llmServer.stats.thinkingChunksSent >= 4, "Expected thinking block SSE chunks");
  assert.ok(llmServer.stats.toolCallChunksSent >= 3, "Expected tool call SSE chunks");

  const streamProbe = await page.evaluate(() => window.__AWP_V113_PROBE__.snapshot());
  assert.equal(streamProbe.observerSupported, true, "PerformanceObserver longtask must be supported");
  const streamingFrames = summarizeFrameDeltas(streamProbe.phaseFrames.streaming);
  const streamingLongTasks = streamProbe.longTasks.filter((t) => t.phase === "streaming" && t.duration > 50);

  // Verify thinking + tool disclosure + highlighted code block rendered
  await page.locator('[data-pi-native-tool-summary="true"]').first().waitFor({ state: "visible" });
  await waitForCondition(async () => {
    return await page.evaluate(() => {
      const codeBlocks = Array.from(document.querySelectorAll("pre code"));
      const target = codeBlocks.find((el) => (el.textContent || "").includes("formatMetrics"));
      if (!target) return false;
      const lineNumbers = target.querySelectorAll(".linenumber, .react-syntax-highlighter-line-number");
      return lineNumbers.length >= 2;
    });
  }, 20_000, "Streaming TypeScript code block did not highlight lazily");

  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 2");
  console.log(`[Gate 2] PASSED (idle800msFires=0, idlePolls=0, sseChunks=${totalStreamSseChunks}, avgFps=${streamingFrames.avgFps}, longTasks=${streamingLongTasks.length})`);

  // =========================================================================
  // Gate 3: 迁入 React 的输入区交互验证
  // =========================================================================
  console.log("[Gate 3] Verifying React ChatInput (HTML->MD paste, Undo/Redo, maxRows, IME Enter guard, QuickReply)...");
  await page.evaluate(() => window.__AWP_V113_PROBE__.setPhase("composer"));

  // 3a. Rich HTML -> Markdown paste
  await composer.click();
  await composer.fill("");
  await page.evaluate(() => {
    const ta = document.querySelector("textarea.chat-input-textarea");
    const dt = new DataTransfer();
    dt.setData(
      "text/html",
      '<h2>PasteTitle</h2><p>Hello <strong>BoldText</strong> and <a href="https://example.com">ExLink</a></p><ul><li>ItemOne</li><li>ItemTwo</li></ul>',
    );
    dt.setData("text/plain", "PasteTitle\nHello BoldText and ExLink\nItemOne\nItemTwo");
    const evt = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    ta.dispatchEvent(evt);
  });
  await waitForCondition(async () => {
    const v = await composer.inputValue();
    return v.includes("## PasteTitle") && v.includes("**BoldText**") && v.includes("[ExLink](https://example.com)") && v.includes("- ItemOne");
  }, 10_000, "Rich HTML paste did not convert to Markdown");

  // 3b. Non-composing Undo / Redo (Ctrl+Z / Ctrl+Shift+Z)
  await composer.fill("");
  await composer.pressSequentially("AlphaWord ", { delay: 10 });
  await composer.pressSequentially("BetaWord ", { delay: 10 });
  assert.equal(await composer.inputValue(), "AlphaWord BetaWord ");

  await composer.press("Control+z");
  await waitForCondition(
    async () => (await composer.inputValue()) === "AlphaWord ",
    5_000,
    "Ctrl+Z did not undo to AlphaWord ",
  );

  await composer.press("Control+Shift+z");
  await waitForCondition(
    async () => (await composer.inputValue()) === "AlphaWord BetaWord ",
    5_000,
    "Ctrl+Shift+Z did not redo to AlphaWord BetaWord ",
  );

  // 3c. maxRows height growth
  await composer.fill("row1");
  await delay(50);
  const height1Row = await composer.evaluate((el) => el.getBoundingClientRect().height);

  await composer.fill("row1\nrow2\nrow3\nrow4\nrow5\nrow6");
  await delay(50);
  const heightDefaultMaxRows = await composer.evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(heightDefaultMaxRows > height1Row + 15, `Expected textarea height to grow (${height1Row} -> ${heightDefaultMaxRows})`);

  await page.evaluate(() => {
    (() => {
      const raw = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}");
      raw.settings = raw.settings || {};
      raw.settings["codex-composer-layout"] = { ...(raw.settings["codex-composer-layout"] || {}), maxRows: 10 };
      localStorage.setItem("pi-enh-settings-v1", JSON.stringify(raw));
      localStorage.setItem("pi-enh-composer-max-rows", "10");
      window.dispatchEvent(new Event("pi:composer-preferences-change"));
      window.dispatchEvent(new Event("pi-enh-settings-changed"));
    })();
  });
  await composer.fill("L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8\nL9\nL10");
  await delay(80);
  const heightExpandedMaxRows = await composer.evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(
    heightExpandedMaxRows > heightDefaultMaxRows + 20,
    `Expected maxRows=10 height (${heightExpandedMaxRows}) > maxRows=4 height (${heightDefaultMaxRows})`,
  );

  // Restore maxRows=4
  await page.evaluate(() => {
    (() => {
      const raw = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}");
      raw.settings = raw.settings || {};
      raw.settings["codex-composer-layout"] = { ...(raw.settings["codex-composer-layout"] || {}), maxRows: 4 };
      localStorage.setItem("pi-enh-settings-v1", JSON.stringify(raw));
      localStorage.setItem("pi-enh-composer-max-rows", "4");
      window.dispatchEvent(new Event("pi:composer-preferences-change"));
      window.dispatchEvent(new Event("pi-enh-settings-changed"));
    })();
  });
  await composer.fill("");

  // 3d. Chinese IME composition Enter guard + post-composition Enter send
  const llmReqsBeforeIme = llmServer.requests.length;
  await composer.click();
  await page.evaluate(() => {
    const ta = document.querySelector("textarea.chat-input-textarea");
    ta.dispatchEvent(new CompositionEvent("compositionstart", { data: "", bubbles: true }));
    ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: "nihao", bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
  });
  await composer.press("Enter");
  await delay(200);
  assert.equal(llmServer.requests.length, llmReqsBeforeIme, "Enter during IME composition must NOT trigger send");

  await page.evaluate(() => {
    const ta = document.querySelector("textarea.chat-input-textarea");
    ta.dispatchEvent(new CompositionEvent("compositionend", { data: "你好世界", bubbles: true }));
  });
  await composer.fill("你好世界_IME_OK");
  await delay(150);
  await composer.press("Enter");
  await page.getByText("IME_REPLY_OK").waitFor({ state: "visible", timeout: 20_000 });

  // 3e. Quick Reply matching & send (enable quick-action-buttons plugin whose defaultEnabled is false)
  await page.evaluate(() => {
    (() => {
      const raw = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}");
      raw.schemaVersion = raw.schemaVersion || 1;
      raw.modules = raw.modules || {};
      raw.features = raw.features || {};
      raw.features["quick-action-buttons"] = { ...(raw.features["quick-action-buttons"] || {}), enabled: true };
      localStorage.setItem("pi-enh-settings-v1", JSON.stringify(raw));
      localStorage.setItem("pi-enh-plugin-quick-action-buttons", "true");
      window.dispatchEvent(new Event("pi-enh-settings-change"));
      window.dispatchEvent(new Event("pi-enh-settings-changed"));
      window.dispatchEvent(new Event("pi-enh-process-collapse-change"));
      window.dispatchEvent(new Event("pi:composer-preferences-change"));
    })();
  });
  await composer.click();
  await composer.fill("E2E_QUICK_REPLY_PROMPT");
  await composer.press("Enter");
  await page.getByText("确认无误后建议直接安装到正式环境").waitFor({ state: "visible", timeout: 20_000 });

  const quickReplyBtn = page.locator('button[aria-label="安装到正式版"]');
  await quickReplyBtn.waitFor({ state: "visible", timeout: 15_000 });
  await quickReplyBtn.click();
  await page.getByText("E2E_QUICK_REPLY_EXECUTED_OK").waitFor({ state: "visible", timeout: 20_000 });
  await page.evaluate(() => {
    (() => {
      const raw = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}");
      raw.schemaVersion = raw.schemaVersion || 1;
      raw.modules = raw.modules || {};
      raw.features = raw.features || {};
      raw.features["quick-action-buttons"] = { ...(raw.features["quick-action-buttons"] || {}), enabled: false };
      localStorage.setItem("pi-enh-settings-v1", JSON.stringify(raw));
      localStorage.setItem("pi-enh-plugin-quick-action-buttons", "false");
      window.dispatchEvent(new Event("pi-enh-settings-change"));
      window.dispatchEvent(new Event("pi-enh-settings-changed"));
      window.dispatchEvent(new Event("pi-enh-process-collapse-change"));
      window.dispatchEvent(new Event("pi:composer-preferences-change"));
    })();
  });

  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 3");
  console.log("[Gate 3] PASSED");

  // =========================================================================
  // Gate 4: 迁入 React 的侧边栏与引用批注验证
  // =========================================================================
  console.log("[Gate 4] Verifying React SessionSidebar (dblclick rename, unread watermark) & NativeQuoteAnnotations...");
  if (await revealSidebar.isVisible()) await revealSidebar.click();

  // 4a. Double-click inline rename + reload persistence
  const secRow = page.locator('[data-pi-enh-session-id="e2e-v113-secondary"]').first();
  await secRow.waitFor({ state: "visible", timeout: 15_000 });
  await secRow.locator(".pi-native-session-title").dblclick();

  const renameInput = secRow.locator("input");
  await renameInput.waitFor({ state: "visible", timeout: 10_000 });
  const renamePatchPromise = page.waitForResponse(
    (res) => res.url().includes("/api/sessions/e2e-v113-secondary") && res.request().method() === "PATCH",
    { timeout: 15_000 },
  );
  await renameInput.fill("v113 Renamed Secondary");
  await renameInput.press("Enter");
  assert.ok((await renamePatchPromise).ok(), "Session inline rename PATCH failed");

  await waitForCondition(
    async () => (await secRow.getAttribute("data-pi-enh-session-title")) === "v113 Renamed Secondary",
    10_000,
    "Renamed session title did not update on row",
  );

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("textarea.chat-input-textarea").waitFor({ state: "visible" });
  await waitEnhancementsReady(page);
  if (await revealSidebar.isVisible()) await revealSidebar.click();
  await secRow.waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => (await secRow.getAttribute("data-pi-enh-session-title")) === "v113 Renamed Secondary",
    15_000,
    "Inline rename must persist across page reload",
  );

  // 4b. Background completion unread watermark appears on switch away & clears on switch in
  await secRow.click();
  await page.getByText("AWP_V113_SECONDARY_READY").waitFor({ state: "visible", timeout: 15_000 });

  const bgReqPromise = page.waitForRequest(
    (req) => req.url().includes("/api/agent/e2e-v113-secondary") && req.method() === "POST",
    { timeout: 15_000 },
  );
  await composer.click();
  await composer.fill("E2E_BG_COMPLETE_PROMPT");
  await composer.press("Enter");
  await bgReqPromise;

  await waitForCondition(
    async () => (await secRow.getAttribute("data-pi-title-highlight")) === "true",
    10_000,
    "Secondary session row did not enter running highlight state before switch",
  );
  const mainRow = page.locator('[data-pi-enh-session-id="e2e-v113-main"]').first();
  await mainRow.click();
  await page.getByText("AWP_V113_MAIN_READY").waitFor({ state: "visible", timeout: 15_000 });

  const unreadBadge = secRow.locator('[aria-label="会话有新活动"]');
  await unreadBadge.waitFor({ state: "visible", timeout: 20_000 });
  const unreadStored = await page.evaluate(() => JSON.stringify({
    ls: Object.entries(localStorage).filter(([k]) => k.includes("unread")),
    ss: Object.entries(sessionStorage).filter(([k]) => k.includes("unread")),
  }));
  assert.ok(unreadStored.includes("e2e-v113-secondary"), `Expected e2e-v113-secondary in unread storage, got ${unreadStored}`);

  await secRow.click();
  await page.getByText("AWP_V113_BG_DONE").waitFor({ state: "visible", timeout: 15_000 });
  await unreadBadge.waitFor({ state: "hidden", timeout: 15_000 });
  const watermarkAfterRead = await page.evaluate(() => localStorage.getItem("pi-enh:session-read-watermarks-v1") || "");
  assert.ok(watermarkAfterRead.includes("e2e-v113-secondary"), "Expected read watermark updated for e2e-v113-secondary");

  // 4c. Text selection -> quote toolbar -> inline blue quote chip -> full-text send
  await mainRow.click();
  await page.getByText("SELECTABLE_ANNOTATION_PHRASE_V113").waitFor({ state: "visible", timeout: 15_000 });

  const selectionOk = await page.evaluate(() => {
    const phrase = "SELECTABLE_ANNOTATION_PHRASE_V113";
    const assistantBodies = Array.from(document.querySelectorAll('[data-message-role="assistant"]'));
    for (const host of assistantBodies) {
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const text = node.textContent || "";
        const idx = text.indexOf(phrase);
        if (idx !== -1) {
          const el = node.parentElement;
          el?.scrollIntoView({ block: "center" });
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + phrase.length);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          return true;
        }
      }
    }
    return false;
  });
  assert.equal(selectionOk, true, "Could not locate selectable assistant text phrase");

  const quoteBar = page.locator('.pi-enh-quote-bar[data-pi-native-selection-toolbar="true"]');
  await quoteBar.waitFor({ state: "visible", timeout: 10_000 });
  await quoteBar.locator('button[aria-label="添加引用注释"]').click();

  const composerQuoteChip = page.locator('.awp-inline-quote-rail[data-testid="composer-inline-quote-rail"] [data-awp-inline-quote-chip="true"]').first();
  await composerQuoteChip.waitFor({ state: "visible", timeout: 10_000 });
  assert.ok((await composerQuoteChip.innerText()).includes("SELECTABLE_ANNOTATION"), "composer should preview the inline blue quote chip");
  await composerQuoteChip.click();
  const quotePreview = page.locator('.awp-inline-quote-popover[data-awp-inline-quote-popover="true"]');
  await quotePreview.waitFor({ state: "visible", timeout: 5_000 });
  assert.ok((await quotePreview.innerText()).includes("SELECTABLE_ANNOTATION_PHRASE_V113"), "quote preview should expose the full selected text");

  await composer.click();
  await composer.fill("请按引用核对");
  await composer.press("Enter");
  await page.getByText("ANNOTATION_REPLY_OK").waitFor({ state: "visible", timeout: 20_000 });
  const bubbleQuoteChip = page.locator('[data-testid="user-bubble-inline-quotes"] .awp-inline-quote-chip').first();
  await bubbleQuoteChip.waitFor({ state: "visible", timeout: 10_000 });
  assert.ok((await bubbleQuoteChip.innerText()).includes("SELECTABLE_ANNOTATION"), "sent user bubble should retain the inline quote chip");
  await composerQuoteChip.waitFor({ state: "detached", timeout: 10_000 }).catch(async () => {
    assert.equal(await page.locator('.awp-inline-quote-rail[data-testid="composer-inline-quote-rail"] [data-awp-inline-quote-chip="true"]').count(), 0, "sent quote should leave the composer rail");
  });

  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 4");
  console.log("[Gate 4] PASSED");

  // =========================================================================
  // Gate 5: 迁入 React 的聊天区视图行为验证
  // =========================================================================
  console.log("[Gate 5] Verifying React ChatView (tool collapse toggle, compaction collapse, live stopwatch)...");

  // 5a. Tool card auto-collapse toggle & manual expand/collapse
  assert.equal(
    await page.evaluate(() => document.documentElement.classList.contains("pi-enh-tool-collapse-active")),
    true,
    "Expected pi-enh-tool-collapse-active class on <html> by default",
  );
  const processToggleBtn = page.locator('[data-pi-native-tool-summary="true"] > button[aria-expanded]').first();
  await processToggleBtn.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await processToggleBtn.getAttribute("aria-expanded"), "false", "Process group should start collapsed");

  // Toggle task-tool-auto-collapse plugin off -> verify HTML class & auto-expand, then restore on
  await page.evaluate(() => {
    (() => {
      const raw = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}");
      raw.schemaVersion = raw.schemaVersion || 1;
      raw.modules = raw.modules || {};
      raw.features = raw.features || {};
      raw.features["task-tool-auto-collapse"] = { ...(raw.features["task-tool-auto-collapse"] || {}), enabled: false };
      localStorage.setItem("pi-enh-settings-v1", JSON.stringify(raw));
      localStorage.setItem("pi-enh-plugin-task-tool-auto-collapse", "false");
      window.dispatchEvent(new Event("pi-enh-settings-change"));
      window.dispatchEvent(new Event("pi-enh-settings-changed"));
      window.dispatchEvent(new Event("pi-enh-process-collapse-change"));
      window.dispatchEvent(new Event("pi:composer-preferences-change"));
    })();
  });
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("pi-enh-tool-collapse-active"),
    {},
    { timeout: 10_000 },
  );
  await waitForCondition(
    async () => (await processToggleBtn.getAttribute("aria-expanded")) === "true",
    10_000,
    "ProcessDetailsGroup did not auto-expand when task-tool-auto-collapse disabled",
  );

  const toolCardToggleBtn = page.locator('[data-pi-native-tool-status] button[aria-expanded]').first();
  await toolCardToggleBtn.waitFor({ state: "visible", timeout: 10_000 });
  await waitForCondition(
    async () => (await toolCardToggleBtn.getAttribute("aria-expanded")) === "true",
    10_000,
    "ToolCallBlock did not auto-expand when task-tool-auto-collapse disabled",
  );

  await page.evaluate(() => {
    (() => {
      const raw = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}");
      raw.schemaVersion = raw.schemaVersion || 1;
      raw.modules = raw.modules || {};
      raw.features = raw.features || {};
      raw.features["task-tool-auto-collapse"] = { ...(raw.features["task-tool-auto-collapse"] || {}), enabled: true };
      localStorage.setItem("pi-enh-settings-v1", JSON.stringify(raw));
      localStorage.setItem("pi-enh-plugin-task-tool-auto-collapse", "true");
      window.dispatchEvent(new Event("pi-enh-settings-change"));
      window.dispatchEvent(new Event("pi-enh-settings-changed"));
      window.dispatchEvent(new Event("pi-enh-process-collapse-change"));
      window.dispatchEvent(new Event("pi:composer-preferences-change"));
    })();
  });
  await page.waitForFunction(
    () => document.documentElement.classList.contains("pi-enh-tool-collapse-active"),
    {},
    { timeout: 10_000 },
  );
  await waitForCondition(
    async () => (await toolCardToggleBtn.getAttribute("aria-expanded")) === "false",
    10_000,
    "ToolCallBlock did not re-collapse when task-tool-auto-collapse re-enabled",
  );
  await toolCardToggleBtn.click();
  assert.equal(await toolCardToggleBtn.getAttribute("aria-expanded"), "true");
  await toolCardToggleBtn.click();
  assert.equal(await toolCardToggleBtn.getAttribute("aria-expanded"), "false");

  // 5b. Compaction summary card collapse / expand
  const compactionCard = page.locator('[data-pi-native-compaction="true"]').first();
  await compactionCard.scrollIntoViewIfNeeded();
  await compactionCard.waitFor({ state: "visible", timeout: 15_000 });
  const compactionToggle = compactionCard.locator("button.pi-native-compaction-toggle-btn");
  const compactionBody = compactionCard.locator(".pi-native-compaction-body");
  assert.equal(await compactionToggle.getAttribute("aria-expanded"), "false", "Compaction card should start collapsed");
  assert.equal(await compactionBody.isVisible(), false, "Compaction body should start hidden");

  await compactionToggle.click();
  assert.equal(await compactionToggle.getAttribute("aria-expanded"), "true");
  await compactionBody.waitFor({ state: "visible", timeout: 10_000 });
  assert.ok((await compactionBody.innerText()).includes("AWP_V113_COMPACTION_BODY"));

  await compactionToggle.click();
  assert.equal(await compactionToggle.getAttribute("aria-expanded"), "false");
  await compactionBody.waitFor({ state: "hidden", timeout: 10_000 });

  // 5c. Live running stopwatch visible & advancing
  await composer.click();
  await composer.fill("E2E_V113_STOPWATCH_PROMPT");
  await composer.press("Enter");

  const liveTimer = page.locator('[data-pi-native-live-timer="true"], .pi-native-live-timer').first();
  await liveTimer.waitFor({ state: "visible", timeout: 15_000 });
  const parseTimerSec = (txt) => {
    const m = String(txt || "").match(/(\d+(?:\.\d+)?)s/);
    return m ? Number.parseFloat(m[1]) : NaN;
  };
  const firstTimerText = await liveTimer.innerText();
  const t1 = parseTimerSec(firstTimerText);
  assert.ok(Number.isFinite(t1), `Expected live timer numeric seconds, got "${firstTimerText}"`);

  let t2 = t1;
  await waitForCondition(async () => {
    const txt = await liveTimer.innerText().catch(() => "");
    const sec = parseTimerSec(txt);
    if (Number.isFinite(sec) && sec > t1) {
      t2 = sec;
      return true;
    }
    return false;
  }, 5_000, "Live stopwatch did not advance while running");
  assert.ok(t2 > t1, `Expected stopwatch to advance (${t1} -> ${t2})`);

  await page.getByText("AWP_V113_STOPWATCH_DONE").waitFor({ state: "visible", timeout: 20_000 });
  await liveTimer.waitFor({ state: "hidden", timeout: 10_000 });

  assertCleanPage(pageErrors, http5xx, apiErrors, "Gate 5");
  console.log(`[Gate 5] PASSED (stopwatch ${t1}s -> ${t2}s, tool collapse & compaction verified)`);

  await context.close();
  console.log(JSON.stringify({
    status: "PASSED",
    gates: 5,
    initialChunkCount: initialChunkFiles.length,
    idleWindowMs: 2500,
    idle800msFires,
    idleDurablePolls,
    idleLayoutDelta,
    streaming: {
      totalSseChunks: totalStreamSseChunks,
      contentChunks: llmServer.stats.contentChunksSent,
      thinkingChunks: llmServer.stats.thinkingChunksSent,
      toolCallChunks: llmServer.stats.toolCallChunksSent,
      ...streamingFrames,
      longTaskCount: streamingLongTasks.length,
    },
    stopwatch: { t1, t2 },
    pageErrors: 0,
    http5xx: 0,
    apiErrors: 0,
  }));
} catch (error) {
  const activePage = browser?.contexts().flatMap((c) => c.pages()).at(-1);
  if (activePage) {
    const failDir = join(root, "test-results", "awp-v113-gate");
    mkdirSync(failDir, { recursive: true });
    await activePage.screenshot({ path: join(failDir, "failure.png") }).catch(() => {});
    writeFileSync(join(failDir, "failure-dom.txt"), await activePage.locator("body").innerText().catch(() => ""));
    if (existsSync(serverLogPath)) {
      writeFileSync(join(failDir, "server.log"), readFileSync(serverLogPath, "utf8"));
    }
    console.error(`[v1.13.0 Gate] Failure artifacts saved to ${failDir}`);
  }
  throw error;
} finally {
  await browser?.close().catch(() => {});
  await stopChildProcess(server).catch(() => {});
  await llmServer?.close().catch(() => {});
  serverLogStream.end();
  rmSync(tmpRoot, { recursive: true, force: true });
}
