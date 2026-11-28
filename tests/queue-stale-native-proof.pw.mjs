// Isolated stale native-queue snapshot with exact persisted-delivery proof.
// Uses the real ChatWindow/hook and app receipt route; all services and data
// are local fixtures. No prompt is ever sent.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");
const { createJiti } = require("jiti");
const root = fileURLToPath(new URL("..", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "queue-stale-native-proof-"));
process.env.PI_CODING_AGENT_DIR = temp;

const jiti = createJiti(import.meta.url, {
  alias: { "@": root, "server-only": "next/dist/compiled/server-only/empty.js" },
});
const inbox = await jiti.import("../lib/prompt-delivery.ts");
const { GET, POST } = await jiti.import("../app/api/agent/[id]/route.ts");
const { saveExecutionEngineSettings } = await jiti.import("../lib/execution-engine-settings.ts");
const { submissionUuid } = await jiti.import("../lib/execution-engines/codex-engine.ts");

const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `import React from 'react';import{createRoot}from'react-dom/client';import{ChatWindow}from'./components/ChatWindow';import{I18nProvider}from'./hooks/useI18n';import{getPendingPromptSubmissions}from'./lib/prompt-submissions';window.queueFixture={rows:getPendingPromptSubmissions};const q=new URLSearchParams(location.search),id=q.get('session');createRoot(document.getElementById('root')).render(<I18nProvider><ChatWindow session={{id,cwd:'/isolated',name:'合成队列回执验证',path:'/isolated/session.jsonl',created:'2026-11-26',modified:'2026-11-26',messageCount:1,firstMessage:''}} executionEngine="codex" newSessionCwd={null} newSessionDraftKey={null}/></I18nProvider>);`,
  },
  bundle: true,
  write: false,
  loader: { ".css": "empty" },
  outfile: "queue.js",
  format: "iife",
  alias: { "@": root },
  define: { "process.env.NODE_ENV": '"development"' },
});

let origin;
let browser;
const streams = new Set();
const errors = [];
const proofs = new Set();
const receiptReads = new Map();
const originalChecks = new Map();
const queueSnapshots = new Map();
let promptPosts = 0;
let stateReads = 0;

const model = { provider: "openai", modelId: "gpt-6.1-sol", id: "gpt-6.1-sol" };
const context = { messages: [], entryIds: [], oldestEntryId: null, hasMore: false, thinkingLevel: "off", model };
const json = (res, data) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(data));
};
const increment = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const waitUntil = async (predicate, label, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (url.pathname === "/bundle.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(bundle.outputFiles[0].text);
    }
    if (url.pathname.startsWith("/native/api/")) {
      if (url.pathname.endsWith("/login")) return json(res, {});
      if (url.pathname.endsWith("/auth")) return json(res, { csrf: "fixture" });
      const token = url.pathname.split("/").at(-1);
      assert(url.pathname.includes("/submissions/"));
      increment(receiptReads, token);
      // Exact synthetic native receipt ID, deliberately independent of text.
      return json(res, {
        id: token,
        status: "failed",
        deliveryConfirmed: false,
        persistedUserConfirmed: proofs.has(token),
      });
    }

    const agentMatch = url.pathname.match(/^\/api\/agent\/([^/]+)(\/events)?$/);
    if (agentMatch) {
      const sessionId = decodeURIComponent(agentMatch[1]);
      if (agentMatch[2]) {
        res.setHeader("content-type", "text/event-stream");
        streams.add(res);
        req.on("close", () => streams.delete(res));
        res.write(`data: ${JSON.stringify({ type: "connected", isStreaming: false, pendingExtensionUiIds: [] })}\n\n`);
        return;
      }
      if (req.method === "POST") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        if (body.type === "prompt") {
          promptPosts += 1;
          throw new Error("No fixture prompt may be sent");
        }
        if (body.type === "verify_delivered_original") {
          increment(originalChecks, body.requestId);
          const response = await POST(new Request(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: raw,
          }), { params: Promise.resolve({ id: sessionId }) });
          res.statusCode = response.status;
          return res.end(await response.text());
        }
        return json(res, { success: true, data: { isStreaming: false, model, thinkingLevel: "off" } });
      }
      if (url.searchParams.has("requestId")) {
        const response = await GET(new Request(url), { params: Promise.resolve({ id: sessionId }) });
        res.statusCode = response.status;
        return res.end(await response.text());
      }
      if (url.searchParams.has("interactions")) {
        return json(res, { uncommittedPrompts: inbox.getUncommittedPromptSubmissions(sessionId), pendingExtensionUiRequests: [] });
      }
      return json(res, {
        running: true,
        state: {
          isStreaming: false,
          isPromptRunning: false,
          model,
          thinkingLevel: "off",
          queuedMessages: queueSnapshots.get(sessionId),
        },
      });
    }

    if (url.pathname.startsWith("/api/sessions/")) {
      const pieces = url.pathname.split("/");
      const sessionId = decodeURIComponent(pieces[3] ?? "");
      if (url.pathname.endsWith("/state")) {
        stateReads += 1;
        return json(res, {
          sessionId,
          running: true,
          state: {
            isStreaming: false,
            isPromptRunning: false,
            model,
            thinkingLevel: "off",
            queuedMessages: queueSnapshots.get(sessionId),
          },
        });
      }
      return json(res, {
        sessionId,
        tree: [],
        leafId: null,
        totalActiveMs: 0,
        context,
        running: false,
        state: {
          isStreaming: false,
          model,
          thinkingLevel: "off",
          queuedMessages: queueSnapshots.get(sessionId),
        },
      });
    }
    if (url.pathname.startsWith("/api/")) {
      return json(res, {
        success: true,
        data: {},
        models: { "openai:gpt-6.1-sol": "GPT-6.1 Sol" },
        modelList: [], skills: [], tools: [], running: false, isStreaming: false,
        pendingExtensionUiRequests: [],
      });
    }
    res.setHeader("content-type", "text/html");
    return res.end('<html data-theme="dark"><head><style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    res.statusCode = 500;
    res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
});

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  await saveExecutionEngineSettings({ codex: { enabled: true, url: `${origin}/native` } });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  });

  const observations = [];
  for (const width of [1280, 390]) {
    const sessionId = `codex:${crypto.randomUUID()}`;
    const exactId = crypto.randomUUID();
    const sameTextOtherId = crypto.randomUUID();
    const wrongFingerprintId = crypto.randomUUID();
    const sameText = "SYNTHETIC repeated prompt; request identity matters";
    const duplicateSameIdText = "SYNTHETIC second native queue item reuses the same request ID";
    const noIdText = "SYNTHETIC queue entry has no request ID";
    const wrongLocalText = "SYNTHETIC stale local original with wrong fingerprint";
    const wrongServerText = "SYNTHETIC durable server original differs from local backup";
    const exactUuid = submissionUuid(exactId);
    const wrongFingerprintUuid = submissionUuid(wrongFingerprintId);

    // The snapshot intentionally contains a delivered-looking stale row plus
    // a second genuine queue item that reuses the same client ID. The native
    // API does not deduplicate clientUserMessageId, so neither is safe to hide
    // by request ID alone.
    const snapshot = {
      steering: [],
      followUp: [sameText, sameText, duplicateSameIdText, noIdText],
      requestIds: { steering: [], followUp: [exactId, sameTextOtherId, exactId, null] },
      queueTokens: { steering: [], followUp: ["native-A", "native-B", "native-C", "native-D"] },
    };
    queueSnapshots.set(sessionId, snapshot);

    const exactRow = {
      requestId: exactId, sessionId, message: sameText, status: "unconfirmed",
      createdAt: Date.now(), streamingBehavior: "followUp",
    };
    const twinRow = {
      requestId: sameTextOtherId, sessionId, message: sameText, status: "unconfirmed",
      createdAt: Date.now() + 1, streamingBehavior: "followUp",
    };
    const wrongRow = {
      requestId: wrongFingerprintId, sessionId, message: wrongLocalText, status: "unconfirmed",
      createdAt: Date.now() + 2, streamingBehavior: "followUp",
    };
    const localRows = [exactRow, twinRow, wrongRow];

    // Seed the real durable original ledger with exact server-side contents.
    for (const row of [exactRow, twinRow]) {
      await inbox.runPromptDelivery(sessionId, row.requestId, {
        type: "prompt", message: row.message, streamingBehavior: "followUp",
      }, async () => ({}));
    }
    await inbox.runPromptDelivery(sessionId, wrongFingerprintId, {
      type: "prompt", message: wrongServerText, streamingBehavior: "followUp",
    }, async () => ({}));
    proofs.add(exactUuid);
    proofs.add(wrongFingerprintUuid);

    const contextBrowser = await browser.newContext({
      locale: "zh-CN", viewport: { width, height: 844 }, hasTouch: width < 500,
    });
    const page = await contextBrowser.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.addInitScript((rows) => {
      if (!sessionStorage.getItem("queue-stale-native-seeded")) {
        sessionStorage.setItem("pi-web:unconfirmed-prompts-v1", JSON.stringify(rows));
        sessionStorage.setItem("queue-stale-native-seeded", "1");
      }
      localStorage.setItem("pi-locale", "zh-CN");
    }, localRows);

    await page.goto(`${origin}/?session=${encodeURIComponent(sessionId)}`);
    const nativeRows = page.locator('[data-pi-native-queue] [data-queue-index]');
    await page.waitForFunction(() => document.querySelectorAll('[data-pi-native-queue] [data-queue-index]').length >= 4, {}, { timeout: 15000 });
    await waitUntil(() => stateReads > 0, "authoritative native queue snapshot");
    await waitUntil(() => (receiptReads.get(exactUuid) ?? 0) > 0
      && (receiptReads.get(wrongFingerprintUuid) ?? 0) > 0, "initial exact receipt observations");

    // Re-read after an explicit visibility event. The receipt is exact for
    // exactRow; wrongRow receives an exact request ID receipt but fails the
    // durable-original fingerprint comparison.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await waitUntil(() => (originalChecks.get(exactId) ?? 0) > 0
      && (originalChecks.get(wrongFingerprintId) ?? 0) > 0, "original fingerprint checks");
    await page.waitForFunction(() => document.querySelectorAll('[data-pi-native-queue] [data-queue-index]').length >= 5, {}, { timeout: 15000 });

    const capture = async () => nativeRows.evaluateAll((nodes) => nodes.map((node) => ({
      text: (node.textContent ?? "").replace(/\s+/g, " ").trim(),
      retainedRequestId: node.getAttribute("data-retained-request-id"),
      index: node.getAttribute("data-queue-index"),
    })));
    let rows = await capture();
    assert.equal(rows.length, 5, "four native queue entries plus the fingerprint-mismatched retained backup stay visible");
    assert.match(rows[0].text, /SYNTHETIC repeated prompt/);
    assert.match(rows[1].text, /SYNTHETIC repeated prompt/);
    assert.match(rows[2].text, /second native queue item reuses the same request ID/);
    assert.match(rows[3].text, /queue entry has no request ID/);
    assert.match(rows[4].text, /wrong fingerprint/);
    assert.equal(rows[4].retainedRequestId, wrongFingerprintId);
    assert.equal(await page.locator(`[data-retained-request-id="${exactId}"]`).count(), 0,
      "an exact proof hides only the matching local backup projection");
    assert.equal(await page.evaluate((id) => window.queueFixture.rows().some((row) => row.requestId === id), exactId), true,
      "the hidden backup remains stored");
    assert.equal(await page.evaluate((id) => window.queueFixture.rows().some((row) => row.requestId === id), sameTextOtherId), true,
      "same text under a different request ID remains stored");
    assert.equal(await page.evaluate((id) => window.queueFixture.rows().some((row) => row.requestId === id), wrongFingerprintId), true,
      "the mismatched original remains stored");

    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('[data-pi-native-queue] [data-queue-index]').length >= 5, {}, { timeout: 15000 });
    rows = await capture();
    assert.equal(rows.length, 5, "reload retains stale snapshot and same-ID duplicate without deleting local originals");
    assert.match(rows[0].text, /SYNTHETIC repeated prompt/);
    assert.match(rows[1].text, /SYNTHETIC repeated prompt/);
    assert.match(rows[2].text, /same request ID/);
    assert.match(rows[3].text, /no request ID/);
    assert.match(rows[4].text, /wrong fingerprint/);
    assert.equal(promptPosts, 0, "the test must never dispatch a prompt");
    observations.push({
      width,
      exactPersistedProofReceived: true,
      exactLocalBackupHiddenButStored: true,
      staleNativeQueueEntryStillVisible: true,
      sameIdNativeDuplicateStillVisible: true,
      sameTextDifferentIdStillVisible: true,
      wrongFingerprintBackupStillVisible: true,
      noIdNativeEntryStillVisible: true,
      afterReload: true,
    });
    await contextBrowser.close();
  }

  assert.equal(promptPosts, 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    status: "passed",
    observations,
    promptPosts,
    receiptReads: receiptReads.size,
    fingerprintChecks: originalChecks.size,
    pageErrors: errors,
    productionWrites: 0,
  }, null, 2));
} finally {
  if (browser) await browser.close();
  for (const stream of streams) stream.end();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
