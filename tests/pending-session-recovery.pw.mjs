import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");

const root = fileURLToPath(new URL("..", import.meta.url));

function loadRawGlobalsCss() {
  return fs
    .readFileSync(path.join(root, "app/globals.css"), "utf8")
    .replace(/^@(?:import|source)\s+[^\r\n]+$/gm, "")
    .replace(/@theme\s*\{[\s\S]*?\}\r?\n?/, "");
}

const HARNESS_SOURCE = `
import React, { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./hooks/useI18n";
import { PendingDiscardButton } from "./components/PendingDiscardButton";
import { SavedPromptMenu } from "./components/SavedPromptMenu";
import { PendingSessionRecoveryCard } from "./components/chat-window/PendingSessionRecoveryCard";
import {
  discardPromptSubmission,
  discardPromptSubmissionsForSession,
  getPendingPromptSubmissions,
  getServerPendingPromptSubmissions,
  retainPromptSubmission,
  subscribePendingPromptSubmissions,
  waitForPromptSubmissionRestore,
} from "./lib/prompt-submissions";

function Harness() {
  const submissions = useSyncExternalStore(
    subscribePendingPromptSubmissions,
    getPendingPromptSubmissions,
    getServerPendingPromptSubmissions,
  );
  const [selectedId, setSelectedId] = useState(null);
  const [copiedLast, setCopiedLast] = useState(null);
  const [checkedIds, setCheckedIds] = useState([]);

  useEffect(() => {
    void waitForPromptSubmissionRestore();
  }, []);

  useEffect(() => {
    window.__harness = {
      seed: async (rows) => {
        await waitForPromptSubmissionRestore();
        for (const row of rows) {
          await retainPromptSubmission(row);
        }
      },
      count: () => getPendingPromptSubmissions().length,
      selectedId: () => selectedId,
      checkedIds: () => [...checkedIds],
      restore: () => waitForPromptSubmissionRestore(),
    };
  }, [selectedId, checkedIds]);

  const pendingSessions = submissions
    .filter((row) => row.sessionRecovery)
    .map((row) => ({
      id: row.sessionId,
      path: "",
      cwd: row.sessionRecovery.cwd,
      name: "待核实的提交",
      created: new Date(row.createdAt).toISOString(),
      modified: new Date(row.createdAt).toISOString(),
      messageCount: 0,
      firstMessage: row.message.slice(0, 160),
      transient: true,
      submissionPending: true,
    }));

  const selectedSession = pendingSessions.find((s) => s.id === selectedId) ?? null;

  const handleCheck = useCallback(async (row) => {
    setCheckedIds((prev) => [...prev, row.requestId]);
  }, []);

  return (
    <I18nProvider initialLocale="zh-CN">
      <div style={{ display: "flex", height: "100dvh", background: "var(--bg)", color: "var(--text)" }}>
        <aside style={{ width: 280, borderRight: "1px solid var(--border)", padding: 8 }}>
          {pendingSessions.map((session) => (
            <div
              key={session.id}
              role="button"
              tabIndex={0}
              data-pi-enh-session-id={session.id}
              data-pi-submission-pending="true"
              className={"pi-native-session-row" + (selectedId === session.id ? " is-selected" : "")}
              onClick={(event) => {
                if (event.target.closest("button")) return;
                setSelectedId(session.id);
              }}
              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 10px", cursor: "pointer" }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="pi-enh-session-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{session.name}</span>
                  <PendingDiscardButton
                    variant="icon"
                    ariaLabel={"移除 " + session.name}
                    confirmAriaLabel={"确认移除 " + session.name}
                    onConfirm={() => {
                      discardPromptSubmissionsForSession(session.id);
                      if (selectedId === session.id) setSelectedId(null);
                    }}
                  />
                </div>
                <div className="pi-enh-session-meta" style={{ fontSize: 11, opacity: 0.72 }}>0 条消息</div>
              </div>
            </div>
          ))}
        </aside>
        <main style={{ flex: 1, display: "flex", flexDirection: "column" }}>
          {selectedSession ? (
            <PendingSessionRecoveryCard
              session={selectedSession}
              error="Session not found"
              onCheckSubmission={handleCheck}
              onDiscardSession={() => {
                discardPromptSubmissionsForSession(selectedSession.id);
                setSelectedId(null);
              }}
              onRetry={() => {}}
            />
          ) : (
            <div data-empty-main="true" style={{ padding: 24 }}>未选中会话</div>
          )}
          <div style={{ padding: 12, borderTop: "1px solid var(--border)" }}>
            <SavedPromptMenu
              submissions={submissions}
              currentSessionId="other-active-session"
              onConfirm={handleCheck}
              onDiscard={(sub) => discardPromptSubmission(sub.requestId, sub.sessionId)}
            />
          </div>
        </main>
      </div>
    </I18nProvider>
  );
}

createRoot(document.getElementById("root")).render(<Harness />);
`;

test("stuck pending sessions can be clicked, inspected, and permanently discarded via two-click confirmation in IndexedDB", async () => {
  const [css, bundleResult] = await Promise.all([
    Promise.resolve(loadRawGlobalsCss()),
    build({
      stdin: { contents: HARNESS_SOURCE, resolveDir: root, loader: "tsx" },
      bundle: true,
      write: false,
      format: "iife",
      alias: { "@": root },
      define: { "process.env.NODE_ENV": '"development"' },
      plugins: [{
        name: "css-stub",
        setup(b) {
          b.onLoad({ filter: /\.css$/ }, () => ({
            contents: "export default new Proxy({}, { get: (_, k) => String(k) });",
            loader: "js",
          }));
        },
      }],
    }),
  ]);
  const bundleJs = bundleResult.outputFiles[0].text;

  const server = http.createServer((req, res) => {
    if (req.url === "/bundle.js") {
      res.setHeader("Content-Type", "application/javascript");
      res.end(bundleJs);
      return;
    }
    if (req.url === "/style.css") {
      res.setHeader("Content-Type", "text/css");
      res.end(css);
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><html data-theme="dark"><head><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto(origin);
    await page.waitForFunction(() => Boolean(window.__harness));

    const now = Date.now();
    await page.evaluate(async (ts) => {
      await window.__harness.seed([
        {
          requestId: "req-stuck-1",
          sessionId: "sess-stuck-1",
          message: "第一条卡住的提问：检查群晖硬盘健康",
          status: "uncertain",
          createdAt: ts - 2 * 3600 * 1000,
          sessionRecovery: { cwd: "/workspace/test", executionEngine: "pi" },
        },
        {
          requestId: "req-stuck-2",
          sessionId: "codex:sess-stuck-2",
          message: "第二条无 attemptId 的旧版 Codex 记录",
          status: "uncertain",
          createdAt: ts - 19 * 3600 * 1000,
          sessionRecovery: { cwd: "/workspace/test", executionEngine: "codex" },
        },
        {
          requestId: "req-stuck-3",
          sessionId: "sess-stuck-3",
          message: "第三条用于 SavedPromptMenu 移除验证",
          status: "recalled",
          createdAt: ts - 3600 * 1000,
          sessionRecovery: { cwd: "/workspace/test", executionEngine: "pi" },
        },
      ]);
    }, now);

    const row1 = page.locator('[data-pi-enh-session-id="sess-stuck-1"]');
    const row2 = page.locator('[data-pi-enh-session-id="codex:sess-stuck-2"]');
    const row3 = page.locator('[data-pi-enh-session-id="sess-stuck-3"]');
    await row1.waitFor({ state: "visible" });
    await row2.waitFor({ state: "visible" });
    await row3.waitFor({ state: "visible" });

    // 1. Clicking row 1 enters confirming mode on 1st click, Escape cancels without deleting.
    const row1Discard = row1.locator('[data-pi-pending-discard-btn="true"]');
    await row1Discard.click();
    await row1.locator('[data-pi-pending-discard-btn="true"][data-confirming="true"]').waitFor();
    assert.equal(await row1Discard.textContent(), "确认移除");
    assert.equal(await page.evaluate(() => window.__harness.selectedId()), null, "clicking discard does not select the row");
    await page.keyboard.press("Escape");
    await row1.locator('[data-confirming="true"]').waitFor({ state: "detached" });
    assert.equal(await row1.locator('[data-confirming="true"]').count(), 0);
    assert.equal(await row1.count(), 1);

    // 2. Two-click delete removes row 1 immediately from DOM and IndexedDB.
    await row1Discard.click();
    await row1.locator('[data-pi-pending-discard-btn="true"][data-confirming="true"]').waitFor();
    await row1Discard.click();
    await row1.waitFor({ state: "detached" });

    // 3. Clicking row 2 opens PendingSessionRecoveryCard and shows original text; two-click remove deletes legacy Codex row.
    await row2.click();
    const card = page.locator('[data-pi-pending-session-recovery="true"]');
    await card.waitFor({ state: "visible" });
    await card.getByText("第二条无 attemptId 的旧版 Codex 记录", { exact: true }).waitFor();
    const cardDiscard = card.locator('[data-pi-pending-discard-btn="true"]');
    await cardDiscard.click();
    await card.locator('[data-pi-pending-discard-btn="true"][data-confirming="true"]').waitFor();
    assert.equal(await cardDiscard.textContent(), "确认移除");
    await cardDiscard.click();
    await row2.waitFor({ state: "detached" });
    await page.locator('[data-empty-main="true"]').waitFor({ state: "visible" });

    // 4. SavedPromptMenu two-click remove deletes row 3 and closes menu once empty.
    await page.getByRole("button", { name: "已保留消息" }).click();
    const dialog = page.getByRole("dialog", { name: "已保留消息" });
    const savedArticle = dialog.locator('[data-pi-saved-prompt="req-stuck-3"]');
    await savedArticle.waitFor({ state: "visible" });
    const savedDiscard = savedArticle.locator('[data-pi-pending-discard-btn="true"]');
    await savedDiscard.click();
    await savedArticle.locator('[data-pi-pending-discard-btn="true"][data-confirming="true"]').waitFor();
    await page.keyboard.press("Escape");
    await savedArticle.locator('[data-confirming="true"]').waitFor({ state: "detached" });
    assert.equal(await dialog.count(), 1, "first Escape resets confirming state without closing SavedPromptMenu");
    assert.equal(await savedArticle.locator('[data-confirming="true"]').count(), 0);
    await savedDiscard.click();
    await savedArticle.locator('[data-pi-pending-discard-btn="true"][data-confirming="true"]').waitFor();
    await savedDiscard.click();
    await dialog.waitFor({ state: "detached" });
    await row3.waitFor({ state: "detached" });

    // Flush async IndexedDB deletions before reloading so CI runners do not abort in-flight IDB writes.
    await page.waitForFunction(async () => {
      const rows = await new Promise((resolve, reject) => {
        const req = indexedDB.open("pi-web-prompt-submissions-v1", 3);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          try {
            const tx = db.transaction("submissions", "readonly");
            const getAll = tx.objectStore("submissions").getAll();
            getAll.onerror = () => { db.close(); reject(getAll.error); };
            getAll.onsuccess = () => { const res = getAll.result; db.close(); resolve(res); };
          } catch (err) {
            db.close();
            reject(err);
          }
        };
      });
      return Array.isArray(rows) && rows.every((r) => !["req-stuck-1", "req-stuck-2", "req-stuck-3"].includes(r?.requestId));
    }, { timeout: 10_000 });

    // 5. Reload confirms all three discarded rows remain permanently gone from IndexedDB.
    await page.reload();
    await page.waitForFunction(() => Boolean(window.__harness));
    await page.evaluate(() => window.__harness.restore());
    assert.equal(await page.evaluate(() => window.__harness.count()), 0);
    assert.equal(await page.locator('[data-pi-submission-pending="true"]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
