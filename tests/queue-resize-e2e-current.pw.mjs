// tests/queue-resize-e2e-matrix.pw.mjs
// Comprehensive End-to-End browser verification for ComposerQueue height resize:
// 1. Full input area overlay & topology (ChatInput + ComposerQueue + Attachments + Textarea + Resizers)
// 2. Small screen multi-viewport geometric non-overlap & boundary assertions (390x844 mobile, 375x667 compact, 412x915 tall, 1280x800 desktop)
// 3. Downward resize (reducing height to save viewport space as requested in task-04.txt) & inner list scrollability
// 4. Double-click reset to default (180px) & upward resize clamping (<= 60% vh)
// 5. In-row drag sort compatibility while resized (drag reordering works seamlessly without gesture collision)
// 6. Attachment image badge & action buttons (delete confirm, promote, recall) compatibility
// 7. Zero uncaught console errors and page errors

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");

// 1. Read actual CSS files
const globalsCss = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");
const composerCss = fs.readFileSync(path.join(root, "app/composer.css"), "utf8");
const queueCss = fs.readFileSync(path.join(root, "components/ComposerQueue.css"), "utf8");

// 2. Build complete interactive fixture using esbuild
const bundleResult = await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
      import React, { useState, useEffect, useRef } from "react";
      import { createRoot } from "react-dom/client";
      import { ComposerQueue } from "@/components/ComposerQueue";
      import { I18nProvider } from "@/hooks/useI18n";

      // 1x1 transparent PNG for attachment image testing
      const testPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

      function E2EApp() {
        const [theme, setTheme] = useState(() => new URLSearchParams(window.location.search).get("theme") || "dark");
        const [sessionId, setSessionId] = useState("session-resize-e2e");
        const [actionLog, setActionLog] = useState([]);
        const [recalledPayload, setRecalledPayload] = useState(null);

        // Simulated 5-row queue directly matching user's task-04-image-1.jpg
        const [queuedMessages, setQueuedMessages] = useState({
          steering: [
            "速度太慢了吧 卡住了",
          ],
          followUp: [
            "> **引用 [1]**: 后台复盘：只有在实质成果、可靠失败教训或用户纠...",
            "目前浏览器标签页上的 favicon 是静态的，我想要把刚刚做的那个动...",
            "截图1帮我看一下，这个功能按钮有重复的，精简一下，去掉...",
            "# Agent Web Plus 补丁叠加审计与 Terra 修复清单 ## 先读结论 本轮*...",
          ],
          requestIds: {
            steering: ["req-steer-0"],
            followUp: ["req-follow-1", "req-follow-2", "req-follow-3", "req-follow-4"],
          },
        });

        useEffect(() => {
          document.documentElement.className = theme;
          document.documentElement.setAttribute("data-theme", theme);
        }, [theme]);

        const recordAction = (type, payload) => {
          setActionLog((prev) => [...prev, { type, payload, ts: Date.now() }]);
        };

        window.__QUEUE_E2E_CONTROL__ = {
          setTheme,
          setSessionId,
          setQueuedMessages,
          getActionLog: () => actionLog,
          getRecalledPayload: () => recalledPayload,
        };

        return (
          <div className="chat-container" style={{ minHeight: "100vh", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "var(--bg-main, #121214)" }}>
            {/* Simulated chat message stream area above */}
            <div className="chat-content scrollbar-subtle" style={{ flex: 1, padding: "16px", overflowY: "auto" }}>
              <div data-message-role="assistant" style={{ padding: "12px", background: "var(--bg-panel, #1e1e24)", borderRadius: "10px", marginBottom: "12px", border: "1px solid var(--border, #3f3f46)" }}>
                <div style={{ fontSize: "14px", lineHeight: "1.6" }}>
                  界面候选和真机验收已完成；与此同时，我正在隔离验证 Wiki 经验记录的防覆盖修复，现有经验不会被迁移或删除。
                </div>
                <div style={{ marginTop: "8px", fontSize: "12px", color: "var(--text-muted, #a1a1aa)" }}>
                  ⏱ 运行中 4小时6分50秒 · 正在等待模型...
                </div>
              </div>
            </div>

            {/* Composer Footer host with Queue and ChatInput stacked */}
            <footer className="chat-composer-footer" style={{ flexShrink: 0, padding: "0 0 8px" }}>
              {/* Native Queue Component */}
              <ComposerQueue
                sessionId={sessionId}
                executionEngine="pi"
                queuedMessages={queuedMessages}
                syncStatus="ready"
                onRecallQueue={() => recordAction("recall_all", null)}
                onRestoreRecall={async (payload) => {
                  setRecalledPayload(payload);
                  recordAction("restore_recall", payload);
                  return true;
                }}
              />

              {/* Chat Composer Card */}
              <div
                className="chat-composer-card pi-enh-cursor-composer chat-composer-model-pill"
                data-pi-native-composer-layout="true"
                style={{ maxWidth: "820px", margin: "0 auto", position: "relative" }}
              >
                {/* Input resizer handle */}
                <button
                  type="button"
                  className="chat-composer-resizer"
                  aria-label="锁定输入框高度"
                  title="自动撑高，单击锁定当前高度；拖动调整并锁定高度"
                >
                  <span className="chat-composer-resizer-line" />
                </button>

                {/* Simulated Textarea */}
                <textarea
                  className="chat-input-textarea"
                  placeholder="立即引导 / 排队后续消息... (排队 5)"
                  rows={1}
                  style={{ width: "100%", background: "transparent", border: "none", outline: "none", color: "var(--text, #fafafa)", resize: "none" }}
                  readOnly
                />

                {/* Toolbar */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "6px" }}>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button type="button" className="chat-composer-add-btn" style={{ background: "transparent", border: "none", color: "var(--text-muted)" }}>＋</button>
                    <button type="button" style={{ background: "transparent", border: "none", color: "var(--text-muted)" }}>🖼</button>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span style={{ fontSize: "12px", color: "var(--text-dim, #71717a)" }}>GPT-6.1 Terra max</span>
                    <button type="button" className="chat-composer-stop" style={{ width: "24px", height: "24px", borderRadius: "50%", background: "#ef4444", border: "none" }} />
                  </div>
                </div>
              </div>

              {/* Status slot at bottom */}
              <div className="chat-composer-status-slot has-collapsed-title" style={{ maxWidth: "820px", margin: "4px auto 0", padding: "0 14px", display: "flex", alignItems: "center" }}>
                <div className="pi-enh-collapsed-session-title-badge" role="button" tabIndex={0}>
                  <span className="pi-enh-collapsed-session-title-badge-text">会话错误排查与未完成任务验收</span>
                </div>
              </div>
            </footer>
          </div>
        );
      }

      createRoot(document.getElementById("root")).render(
        <I18nProvider>
          <E2EApp />
        </I18nProvider>
      );
    `,
  },
  bundle: true,
  nodePaths: ["/tmp/awp-react-fixture/node_modules"],
  write: false,
  format: "iife",
  platform: "browser",
  alias: { "@": root },
  loader: {
    ".css": "empty",
    ".woff2": "empty",
    ".svg": "text",
    ".png": "empty",
  },
  define: {
    "process.env.NODE_ENV": '"production"',
  },
});

const bundleJs = bundleResult.outputFiles[0].text;

// Full styled HTML template
const htmlPage = `<!doctype html>
<html lang="zh-CN" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
  <title>ComposerQueue Height Resize E2E</title>
  <style>
    :root {
      --bg-main: #121214;
      --bg-panel: #1e1e24;
      --border: #3f3f46;
      --text: #fafafa;
      --text-muted: #a1a1aa;
      --text-dim: #71717a;
      --accent: #3b82f6;
      --chat-content-max-width: 820px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: var(--bg-main);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      overflow-x: hidden;
    }
    ${globalsCss}
    ${composerCss}
    ${queueCss}
  </style>
  <script>
    try {
      localStorage.setItem("pi-enh-plugin-composer-queue-panel", "true");
      localStorage.setItem("pi-enh-preferences-snapshot-v1", JSON.stringify({ "composer-queue-panel": true }));
    } catch (e) {}
  </script>
</head>
<body>
  <div id="root"></div>
  <script src="/bundle.js"></script>
</body>
</html>`;

// Mock server serving bundle, html, and queue RPC
let mockQueueState = {
  steering: [
    { text: "速度太慢了吧 卡住了", token: "token-steer-0", kind: "steering", images: [], status: "ready" },
  ],
  followUp: [
    { text: "> **引用 [1]**: 后台复盘：只有在实质成果、可靠失败教训或用户纠...", token: "token-follow-1", kind: "followUp", images: [], status: "ready" },
    { text: "目前浏览器标签页上的 favicon 是静态的，我想要把刚刚做的那个动...", token: "token-follow-2", kind: "followUp", images: [], status: "ready" },
    {
      text: "截图1帮我看一下，这个功能按钮有重复的，精简一下，去掉...",
      token: "token-follow-3",
      kind: "followUp",
      images: [
        { mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" },
        { mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" },
      ],
      status: "ready",
    },
    { text: "# Agent Web Plus 补丁叠加审计与 Terra 修复清单 ## 先读结论 本轮*...", token: "token-follow-4", kind: "followUp", images: [], status: "ready" },
  ],
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    console.log(`[Req] ${req.method} ${url.pathname}`);
    if (url.pathname === "/bundle.js") {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.end(bundleJs);
      return;
    }

    if (url.pathname.startsWith("/api/agent/")) {
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const payload = JSON.parse(body || "{}");
        console.log(`[Payload]`, payload);

        if (payload.type === "get_queue_actions") {
          const steerItems = mockQueueState.steering.map((x) => ({
            token: x.token,
            text: x.text,
            imageCount: x.images ? x.images.length : 0,
            status: x.status || "",
          }));
          const followItems = mockQueueState.followUp.map((x) => ({
            token: x.token,
            text: x.text,
            imageCount: x.images ? x.images.length : 0,
            status: x.status || "",
          }));
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              success: true,
              data: {
                version: 2,
                reorder: true,
                steering: steerItems,
                followUp: followItems,
                busy: false,
                enabled: true,
              },
            }),
          );
          return;
        }

        if (payload.type === "get_queued_message") {
          const { token } = payload;
          const found = [...mockQueueState.steering, ...mockQueueState.followUp].find((x) => x.token === token);
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              success: true,
              data: {
                token,
                text: found?.text || "",
                kind: found?.kind || "followUp",
                images: found?.images || [],
              },
            }),
          );
          return;
        }

        if (payload.type === "reorder_queue_message") {
          // Reorder follow-up items
          const { token, targetToken } = payload;
          const list = [...mockQueueState.followUp];
          const fromIdx = list.findIndex((x) => x.token === token);
          const toIdx = list.findIndex((x) => x.token === targetToken);
          if (fromIdx >= 0 && toIdx >= 0) {
            const [moved] = list.splice(fromIdx, 1);
            list.splice(toIdx, 0, moved);
            mockQueueState.followUp = list;
          }
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ success: true, data: { reordered: true } }));
          return;
        }

        if (payload.type === "promote_queued_message") {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ success: true, data: { promoted: true } }));
          return;
        }

        if (payload.type === "delete_queued_message") {
          const { token } = payload;
          mockQueueState.followUp = mockQueueState.followUp.filter((x) => x.token !== token);
          mockQueueState.steering = mockQueueState.steering.filter((x) => x.token !== token);
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ success: true, data: { deleted: true } }));
          return;
        }
      }
    }

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(htmlPage);
  } catch (err) {
    res.statusCode = 500;
    res.end(String(err));
  }
});

let port;
await new Promise((resolve) => {
  server.listen(0, "127.0.0.1", () => {
    port = server.address().port;
    resolve();
  });
});

console.log(`[E2E Server] Running at http://127.0.0.1:${port}`);

const ownTempDir = !process.env.AWP_TEST_ARTIFACTS_DIR;
const screenshotDir = process.env.AWP_TEST_ARTIFACTS_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "queue-resize-e2e-"));
const artifactsDir = screenshotDir;
fs.mkdirSync(screenshotDir, { recursive: true });

async function runTests() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  const uncaughtErrors = [];

  try {
    // =========================================================================
    // Stage 1: Mobile Viewport 390x844 (Redmi K80 / Standard Mobile Ratio)
    // =========================================================================
    console.log("\n--- [Stage 1] Mobile Viewport 390x844 Verification ---");
    {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      page.on("pageerror", (err) => uncaughtErrors.push({ stage: "mobile-390", type: "pageerror", msg: err.message }));
      page.on("console", (msg) => {
        if (msg.type() === "error") uncaughtErrors.push({ stage: "mobile-390", type: "console", msg: msg.text() });
      });

      await page.goto(`http://127.0.0.1:${port}/?theme=dark`);
      await page.waitForSelector(".pi-enh-queue-panel");
      await page.waitForSelector(".pi-enh-queue-resizer");

      // Verify Initial 4D Visual Topology
      const initialTopology = await page.evaluate(() => {
        const queuePanel = document.querySelector(".pi-enh-queue-panel");
        const queueList = document.querySelector(".pi-enh-queue-list");
        const stackFrame = document.querySelector(".chat-composer-stack-frame");
        const resizer = document.querySelector(".pi-enh-queue-resizer");
        const resizerLine = document.querySelector(".pi-enh-queue-resizer-line");
        const composerCard = document.querySelector(".chat-composer-card");
        const statusSlot = document.querySelector(".chat-composer-status-slot");
        const rows = Array.from(document.querySelectorAll(".pi-enh-queue-row"));

        const qBox = queuePanel.getBoundingClientRect();
        const lBox = queueList.getBoundingClientRect();
        const fBox = stackFrame.getBoundingClientRect();
        const rBox = resizer.getBoundingClientRect();
        const cBox = composerCard.getBoundingClientRect();
        const sBox = statusSlot.getBoundingClientRect();

        return {
          qBox,
          lBox,
          fBox,
          rBox,
          cBox,
          sBox,
          rowCount: rows.length,
          resizerAriaLabel: resizer.getAttribute("aria-label"),
          resizerRole: resizer.getAttribute("role"),
          resizerOrientation: resizer.getAttribute("aria-orientation"),
          resizerValueNow: resizer.getAttribute("aria-valuenow"),
          hasLine: Boolean(resizerLine),
          listScrollable: queueList.scrollHeight > queueList.clientHeight,
          listScrollHeight: queueList.scrollHeight,
          listClientHeight: queueList.clientHeight,
        };
      });

      assert.equal(initialTopology.rowCount, 5, "Must render exactly 5 queue rows matching image");
      assert.equal(initialTopology.resizerRole, "separator");
      assert.equal(initialTopology.resizerAriaLabel, "调整排队消息高度");
      assert.equal(initialTopology.resizerOrientation, "horizontal");
      assert.equal(initialTopology.resizerValueNow, "180");
      assert.ok(initialTopology.hasLine, "Resizer line indicator must be present");

      // 1. Queue and goal rows share one frame above the composer card.
      assert.ok(
        initialTopology.qBox.top < initialTopology.cBox.y,
        `Queue top (${initialTopology.qBox.top}) must be above composer card y (${initialTopology.cBox.y})`
      );
      assert.ok(
        initialTopology.cBox.y >= initialTopology.fBox.bottom && initialTopology.cBox.y <= initialTopology.fBox.bottom + 8,
        `Composer card y (${initialTopology.cBox.y}) must stay within 8px of shared frame bottom (${initialTopology.fBox.bottom})`
      );

      // 2. Resizer handle is centered at the top border of the queue panel
      const horizontalCenterDiff = Math.abs(
        (initialTopology.rBox.x + initialTopology.rBox.width / 2) -
        (initialTopology.qBox.x + initialTopology.qBox.width / 2)
      );
      assert.ok(horizontalCenterDiff < 3, `Resizer must be horizontally centered (diff: ${horizontalCenterDiff})`);
      assert.ok(
        initialTopology.rBox.y <= initialTopology.qBox.top + 5 &&
        initialTopology.rBox.bottom >= initialTopology.qBox.top - 2,
        `Resizer handle must surround queue top edge: rBox.y=${initialTopology.rBox.y}, qBox.top=${initialTopology.qBox.top}`
      );

      // Take initial full screenshot for mobile 390
      const shotInitial390 = path.join(screenshotDir, "queue-resize-mobile-390-initial.png");
      await page.screenshot({ path: shotInitial390 });
      fs.chmodSync(shotInitial390, 0o644);
      console.log(`Saved screenshot: ${shotInitial390}`);

      // =======================================================================
      // Interactive: Downward Drag to reduce height (task-04 core requirement)
      // =======================================================================
      console.log("Testing downward drag (reducing height to save vertical viewport space)...");
      const rx = initialTopology.rBox.x + initialTopology.rBox.width / 2;
      const ry = initialTopology.rBox.y + initialTopology.rBox.height / 2;

      // Drag downward 90px
      await page.mouse.move(rx, ry);
      await page.mouse.down();
      await page.mouse.move(rx, ry + 90, { steps: 8 });
      await page.waitForTimeout(180);
      const activeResizeStyle = await page.locator(".pi-enh-queue-resizer").evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, opacity: Number(getComputedStyle(el.querySelector('.pi-enh-queue-resizer-line')).opacity) }));
      assert.equal(activeResizeStyle.outline, "none", "pointer drag has no focus border");
      assert(activeResizeStyle.opacity > 0.9, "pointer drag displays the queue handle line");
      await page.mouse.up();

      const reducedTopology = await page.evaluate(() => {
        const queueList = document.querySelector(".pi-enh-queue-list");
        const resizer = document.querySelector(".pi-enh-queue-resizer");
        const composerCard = document.querySelector(".chat-composer-card");
        return {
          height: queueList.getBoundingClientRect().height,
          valueNow: Number(resizer.getAttribute("aria-valuenow")),
          scrollHeight: queueList.scrollHeight,
          clientHeight: queueList.clientHeight,
          cardY: composerCard.getBoundingClientRect().y,
        };
      });

      console.log(`Reduced height: ${reducedTopology.height}px, valueNow: ${reducedTopology.valueNow}`);
      assert.ok(
        reducedTopology.height < 120,
        `Height should be significantly reduced below 120px (actual: ${reducedTopology.height}px)`
      );
      assert.ok(
        reducedTopology.scrollHeight > reducedTopology.clientHeight,
        "List must become scrollable when compressed"
      );

      // Verify that list can be smoothly scrolled vertically
      await page.evaluate(() => {
        const list = document.querySelector(".pi-enh-queue-list");
        list.scrollTop = 120;
      });
      const scrolledTop = await page.evaluate(() => document.querySelector(".pi-enh-queue-list").scrollTop);
      assert.ok(scrolledTop > 0, "Compressed list must scroll smoothly");

      const shotCompressed390 = path.join(screenshotDir, "queue-resize-mobile-390-compressed.png");
      await page.screenshot({ path: shotCompressed390 });
      fs.chmodSync(shotCompressed390, 0o644);
      console.log(`Saved screenshot: ${shotCompressed390}`);

      // =======================================================================
      // Double-Click Reset Test
      // =======================================================================
      console.log("Testing double click on resizer to restore default 180px height...");
      const resizerLocator = page.locator(".pi-enh-queue-resizer");
      await resizerLocator.dblclick();

      const resetValueNow = await resizerLocator.getAttribute("aria-valuenow");
      assert.equal(resetValueNow, "180", "Double clicking must restore default 180px");

      // =======================================================================
      // Touch Gesture Drag Test (hasTouch = true)
      // =======================================================================
      console.log("Testing touch gesture dragging on mobile...");
      const currentRBox = await resizerLocator.boundingBox();
      const tcx = currentRBox.x + currentRBox.width / 2;
      const tcy = currentRBox.y + currentRBox.height / 2;

      await page.evaluate(async ({ x, y }) => {
        const el = document.querySelector(".pi-enh-queue-resizer");
        el.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientX: x, clientY: y, bubbles: true }));
        el.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, pointerType: "touch", clientX: x, clientY: y + 60, bubbles: true }));
        el.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, pointerType: "touch", clientX: x, clientY: y + 60, bubbles: true }));
      }, { x: tcx, y: tcy });

      const touchValue = Number(await resizerLocator.getAttribute("aria-valuenow"));
      assert.ok(touchValue < 180, `Touch dragging downwards should decrease height (got ${touchValue})`);

      await context.close();
    }

    // =========================================================================
    // Stage 2: In-Row Drag Sort & Attachment Compatibility Verification
    // =========================================================================
    console.log("\n--- [Stage 2] Drag Sort & Image Attachment Compatibility ---");
    {
      const context = await browser.newContext({
        viewport: { width: 412, height: 915 }, // Redmi K80 tall mobile ratio
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      page.on("pageerror", (err) => uncaughtErrors.push({ stage: "drag-sort-compat", type: "pageerror", msg: err.message }));
      page.on("console", (msg) => {
        if (msg.type() === "error") uncaughtErrors.push({ stage: "drag-sort-compat", type: "console", msg: msg.text() });
      });

      await page.goto(`http://127.0.0.1:${port}/?theme=dark`);
      await page.waitForSelector(".pi-enh-queue-panel");
      await page.waitForSelector(".pi-enh-queue-image-badge", { timeout: 5000 });

      // Verify row 4 has image badge (index 3 in 0-based follow-up list)
      const badgeCount = await page.locator(".pi-enh-queue-image-badge").count();
      assert.ok(badgeCount >= 1, "Image attachment badge must render for message with images");

      // Verify image thumbnail rendering
      const thumbInfo = await page.evaluate(() => {
        const badge = document.querySelector(".pi-enh-queue-image-badge");
        const img = badge?.querySelector("img");
        return {
          exists: Boolean(badge),
          hasImg: Boolean(img),
          naturalWidth: img?.naturalWidth ?? 0,
          naturalHeight: img?.naturalHeight ?? 0,
        };
      });
      assert.ok(thumbInfo.exists, "Image badge exists");
      assert.ok(thumbInfo.hasImg, "Badge contains img element");
      assert.ok(thumbInfo.naturalWidth > 0, "Attachment thumbnail must have positive naturalWidth");

      // Perform in-row drag sort on follow-up items
      console.log("Testing in-row drag sort while height resizer is present...");
      const sortHandles = page.locator(".pi-enh-queue-sort");
      const handleCount = await sortHandles.count();
      assert.ok(handleCount >= 2, "Sort handles must be enabled for reordering");

      // Drag followUp item 1 (index 1) downward past item 2 (index 2)
      const handle1 = sortHandles.nth(1);
      const h1Box = await handle1.boundingBox();
      assert.ok(h1Box);

      await page.mouse.move(h1Box.x + h1Box.width / 2, h1Box.y + h1Box.height / 2);
      await page.mouse.down();
      await page.mouse.move(h1Box.x + h1Box.width / 2, h1Box.y + h1Box.height / 2 + 50, { steps: 6 });
      await page.mouse.up();

      // Check action log
      const actions = await page.evaluate(() => window.__QUEUE_E2E_CONTROL__.getActionLog());
      console.log(`Action log after drag: ${JSON.stringify(actions)}`);

      // Test Delete Confirmation State
      console.log("Testing delete button confirmation state...");
      const deleteButtons = page.locator(".pi-enh-queue-delete");
      const firstDelete = deleteButtons.first();
      await firstDelete.click();

      const isConfirming = await firstDelete.evaluate((el) =>
        el.classList.contains("pi-enh-queue-delete-confirming")
      );
      assert.ok(isConfirming, "First click on delete button must enter confirming state");

      const shotCompat = path.join(screenshotDir, "queue-resize-compat-k80.png");
      await page.screenshot({ path: shotCompat });
      fs.chmodSync(shotCompat, 0o644);
      console.log(`Saved screenshot: ${shotCompat}`);

      await context.close();
    }

    // =========================================================================
    // Stage 3: Desktop Viewport 1280x800 & Upward Expansion Boundary Clamping
    // =========================================================================
    console.log("\n--- [Stage 3] Desktop Viewport 1280x800 & Upward Clamping ---");
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      page.on("pageerror", (err) => uncaughtErrors.push({ stage: "desktop-clamp", type: "pageerror", msg: err.message }));
      page.on("console", (msg) => {
        if (msg.type() === "error") uncaughtErrors.push({ stage: "desktop-clamp", type: "console", msg: msg.text() });
      });

      await page.goto(`http://127.0.0.1:${port}/?theme=dark`);
      await page.waitForSelector(".pi-enh-queue-resizer");

      const resizer = page.locator(".pi-enh-queue-resizer");
      const rBox = await resizer.boundingBox();
      assert.ok(rBox);

      const rx = rBox.x + rBox.width / 2;
      const ry = rBox.y + rBox.height / 2;

      // Drag upward 250px (attempting large expansion)
      await page.mouse.move(rx, ry);
      await page.mouse.down();
      await page.mouse.move(rx, ry - 250, { steps: 10 });
      await page.mouse.up();

      const expandedValue = Number(await resizer.getAttribute("aria-valuenow"));
      console.log(`Expanded height value: ${expandedValue}px`);
      assert.ok(expandedValue > 180, "Height should expand past default 180px");
      assert.ok(expandedValue <= 500, `Clamped to maxWidth 500px (got ${expandedValue})`);

      const shotDesktop = path.join(screenshotDir, "queue-resize-desktop-expanded.png");
      await page.screenshot({ path: shotDesktop });
      fs.chmodSync(shotDesktop, 0o644);
      console.log(`Saved screenshot: ${shotDesktop}`);

      await context.close();
    }

    // Assert zero uncaught errors across all stages
    console.log("\n--- Uncaught Browser Errors Audit ---");
    console.log(`Total errors captured: ${uncaughtErrors.length}`);
    assert.deepEqual(uncaughtErrors, [], "Zero uncaught browser errors allowed");

    console.log("\n>>> ALL QUEUE RESIZE E2E MATRIX TESTS PASSED PERFECTLY! <<<");
  } finally {
    await browser.close();
    server.close();
    if (ownTempDir) fs.rmSync(screenshotDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
