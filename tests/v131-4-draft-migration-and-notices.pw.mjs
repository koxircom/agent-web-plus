import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");

const root = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = process.env.AWP_SCREENSHOT_DIR || "";

function loadRawCss() {
  const globals = fs
    .readFileSync(path.join(root, "app/globals.css"), "utf8")
    .replace(/^@(?:import|source)\s+[^\r\n]+$/gm, "")
    .replace(/@theme\s*\{[\s\S]*?\}\r?\n?/, "");
  const composer = fs.readFileSync(path.join(root, "app/composer.css"), "utf8");
  return `${globals}\n${composer}`;
}

const HARNESS_CODE = `
import React, { useReducer } from "react";
import { createRoot } from "react-dom/client";
import { NoticeShelf } from "./components/NoticeShelf";
import { noticeReducer } from "./hooks/use-agent-session/session-types-and-utils";
import * as draftStore from "./lib/draft-store";
import * as draftTx from "./lib/draft-recovery-transaction";

function Demo() {
  const [state, dispatch] = useReducer(noticeReducer, { visible: [], pending: [] });
  window.__AWP_DEMO__ = {
    addNotice(item) {
      dispatch({ type: "add", notice: item });
    },
    dismiss(id) {
      dispatch({ type: "remove", id });
    },
    getState() {
      return state;
    },
    draftStore,
    draftTx,
  };

  return React.createElement(
    "div",
    {
      style: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        height: "100dvh",
        background: "var(--bg)",
        color: "var(--text)",
        overflow: "hidden",
      },
    },
    React.createElement(
      "div",
      {
        id: "notice-wrap",
        style: {
          position: "absolute",
          top: 12,
          left: 0,
          right: 0,
          maxHeight: "min(42dvh, 280px)",
          overflowY: "hidden",
          zIndex: 40,
          display: "flex",
          justifyContent: "flex-end",
          padding: "0 16px 14px",
          pointerEvents: "none",
        },
      },
      React.createElement(NoticeShelf, {
        notices: state.visible,
        floating: true,
        onDismiss: (id) => dispatch({ type: "remove", id }),
        onRefresh: () => {},
        onOpenConnectionSettings: () => {},
        sessionId: "v1314-demo-session",
      }),
    ),
    React.createElement("div", {
      style: {
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--text-dim)",
        fontSize: 13,
      },
    }, "Pi Agent Workspace"),
    React.createElement(
      "div",
      {
        id: "demo-composer",
        style: {
          margin: "0 auto 16px",
          width: "min(100% - 32px, 820px)",
          padding: "14px 16px",
          borderRadius: 16,
          border: "1px solid var(--border)",
          background: "var(--chat-composer-bg, var(--bg-soft))",
        },
      },
      React.createElement("div", { style: { fontSize: 13, color: "var(--text-dim)" } }, "继续输入指令或上传文件…"),
    ),
  );
}

const rootEl = document.getElementById("root");
createRoot(rootEl).render(React.createElement(Demo));
`;

test("v131-4 real Chromium IndexedDB draft migration + compact NoticeShelf multi-viewport acceptance", async (t) => {
  const bundle = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: HARNESS_CODE },
    alias: { "@": root },
    bundle: true,
    write: false,
    format: "iife",
  });
  const cssText = loadRawCss();

  const server = http.createServer((req, res) => {
    if (req.url === "/app.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(bundle.outputFiles[0].text);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${cssText}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });

  t.after(async () => {
    await browser.close().catch(() => {});
    server.close();
  });

  // 1. Seed a stale conflicting IndexedDB record on reused "new:initial:/workspace:/workspace"
  // and verify migration works across reloads and even with composer-draft-cache disabled.
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => Boolean(window.__AWP_DEMO__));

    const firstPass = await page.evaluate(async () => {
      const initialKey = "new:initial:/workspace:/workspace";
      await window.__AWP_DEMO__.draftTx.changeDraft(initialKey, 0, {
        type: "set",
        draft: { value: "stale conflict from yesterday", images: [] },
      });
      await window.__AWP_DEMO__.draftTx.changeDraft(initialKey, 1, {
        type: "set",
        draft: { value: "stale rev 2", images: [] },
      });
      window.__AWP_DEMO__.draftStore.setDraft(initialKey, { value: "", images: [] });
      const moved = await window.__AWP_DEMO__.draftStore.migrateIdentifiedDraft(initialKey, "sess-live-1");
      return moved;
    });
    assert.deepEqual(firstPass, { value: "", images: [] });

    await page.reload();
    await page.waitForFunction(() => Boolean(window.__AWP_DEMO__));

    const secondPass = await page.evaluate(async () => {
      localStorage.setItem("pi-enh-plugin-composer-draft-cache", "false");
      const initialKey = "new:initial:/workspace:/workspace";
      window.__AWP_DEMO__.draftStore.setDraft(initialKey, { value: "draft with cache off", images: [] });
      const moved = await window.__AWP_DEMO__.draftStore.migrateIdentifiedDraft(initialKey, "sess-live-2");
      const recovered = await window.__AWP_DEMO__.draftStore.recoverIdentifiedDraft(
        "sess-live-2",
        { server: location.origin, session: "sess-live-2", request: "r2", operation: "rejected-to-draft-v1" },
        { value: "returned message", images: [] },
      );
      return { moved, recovered };
    });
    assert.equal(secondPass.moved?.value, "draft with cache off");
    assert.match(secondPass.recovered?.value ?? "", /returned message/);
    await context.close();
  }

  // 2. Render compact deduplicated NoticeShelf + verify geometry and screenshots across viewports.
  const viewports = [
    { name: "v131-4-foldable-notices-dark", width: 760, height: 844, theme: "dark" },
    { name: "v131-4-foldable-notices-light", width: 760, height: 844, theme: "light" },
    { name: "v131-4-mobile-notices-dark", width: 390, height: 844, theme: "dark" },
    { name: "v131-4-desktop-notices-dark", width: 1280, height: 800, theme: "dark" },
  ];

  for (const vp of viewports) {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => Boolean(window.__AWP_DEMO__));

    await page.evaluate((theme) => {
      document.documentElement.classList.remove("dark", "light");
      document.documentElement.classList.add(theme);
      document.documentElement.dataset.theme = theme;
      const demo = window.__AWP_DEMO__;
      demo.addNotice({ id: "n1", type: "warning", message: "新建会话初始化未完成，内容已退回输入框，请重试发送。" });
      demo.addNotice({ id: "n2", type: "warning", message: "新建会话初始化未完成，内容已退回输入框，请重试发送。" });
      demo.addNotice({ id: "n3", type: "error", message: "模型网关返回超时，请刷新会话状态。", recovery: "session" });
    }, vp.theme);

    await page.waitForTimeout(250);

    const metrics = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('[data-pi-native-notice="true"]'));
      const countBadge = document.querySelector('[data-pi-notice-count="2"]');
      const wrap = document.getElementById("notice-wrap").getBoundingClientRect();
      const composer = document.getElementById("demo-composer").getBoundingClientRect();
      const cardRects = items.map((el) => el.getBoundingClientRect());
      return {
        cardCount: items.length,
        hasDedupBadge: Boolean(countBadge),
        wrapBottom: wrap.bottom,
        composerTop: composer.top,
        cardHeights: cardRects.map((r) => r.height),
        uncollapsedProblemBtnCount: Array.from(document.querySelectorAll("button")).filter((b) => {
          if (!b.textContent?.includes("复制问题信息")) return false;
          const details = b.closest("details");
          return (!details || details.open) && b.getBoundingClientRect().height > 0;
        }).length,
      };
    });

    assert.equal(metrics.cardCount, 2, `${vp.name}: duplicate notices must merge into 1 card`);
    assert.equal(metrics.hasDedupBadge, true, `${vp.name}: dedup count badge ×2 expected`);
    assert.equal(metrics.uncollapsedProblemBtnCount, 0, `${vp.name}: 复制问题信息 must stay inside collapsed details`);
    assert.ok(metrics.wrapBottom < metrics.composerTop - 20, `${vp.name}: notices (${metrics.wrapBottom}) must not overlap composer (${metrics.composerTop})`);
    for (const h of metrics.cardHeights) {
      assert.ok(h <= 110, `${vp.name}: notice card height ${h}px should remain compact`);
    }

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, `${vp.name}.png`) });
    }
    await context.close();
  }
});
