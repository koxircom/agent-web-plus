import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { NativeTurnUsage } from "./components/NativeTurnUsage";
      const complete = new URLSearchParams(location.search).has("complete");
      const single = new URLSearchParams(location.search).has("single");
      const full = {
        input: 12000, output: 345, cacheRead: 700, cacheWrite: 80, totalTokens: 13125,
        cost: 0.0123, stepCount: single ? 1 : 3, toolStepCount: 2, model: "fixture/model",
        lastStep: { input: 3000, output: 120, cacheRead: 200, cacheWrite: 10, cost: 0.0034 },
        subagent: { callCount: 1, input: 500, output: 60, cacheRead: 20, cacheWrite: 0, totalTokens: 580,
          cost: complete ? 0.0006 : null,
          ...(complete ? { items: [{ agent: "worker", model: "fixture/child-model", input: 500, output: 60, cacheRead: 20, cacheWrite: 0, cost: 0.0006 }] } : {}) },
        subagentIncomplete: !complete,
      };
      const empty = {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: null, stepCount: 0, toolStepCount: 0, model: null,
        lastStep: null, subagent: null, subagentIncomplete: false,
      };
      createRoot(document.getElementById("root")).render(
        <main id="fixture" data-empty={location.search.includes("empty")}>
          <button id="outside" type="button">外部按钮</button>
          <div id="anchor"><NativeTurnUsage usage={location.search.includes("empty") ? empty : full} /></div>
        </main>
      );
    `,
  },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  nodePaths: [path.join(root, "node_modules")],
  alias: { "@": root },
  plugins: [{
    name: "enhancement-preference-fixture",
    setup(esbuild) {
      esbuild.onResolve({ filter: /hooks\/useEnhancementPreference$/ }, () => ({ path: "preference", namespace: "fixture" }));
      esbuild.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        loader: "tsx",
        resolveDir: root,
        contents: `
          import { useSyncExternalStore } from "react";
          let enabled = true;
          const listeners = new Set();
          window.__setTurnUsageEnabled = next => { enabled = next; for (const listener of listeners) listener(); };
          export function useEnhancementPreference(id) {
            return useSyncExternalStore(
              listener => { listeners.add(listener); return () => listeners.delete(listener); },
              () => id === "turn-usage-total" ? enabled : true,
              () => true,
            );
          }
        `,
      }));
    },
  }],
  loader: { ".module.css": "local-css" },
  define: { "process.env.NODE_ENV": '"production"' },
  outdir: "/fixture",
});

const javascript = bundle.outputFiles.find((file) => file.path.endsWith(".js"));
const stylesheet = await readFile(path.join(root, "components/NativeTurnUsage.css"), "utf8");
assert.ok(javascript, "component fixture JavaScript bundle was emitted");
assert.ok(stylesheet, "native component CSS is available");

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
  if (pathname === "/bundle.js") {
    response.setHeader("content-type", "text/javascript; charset=utf-8");
    response.end(javascript.text);
    return;
  }
  if (pathname === "/bundle.css") {
    response.setHeader("content-type", "text/css; charset=utf-8");
    response.end(stylesheet);
    return;
  }
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(`<!doctype html>
    <html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="/bundle.css"><style>
      * { box-sizing: border-box; }
      html, body { margin: 0; min-height: 100%; font-family: system-ui, sans-serif; }
      html { --bg: #fff; --bg-panel: #f5f5f5; --text: #18181b; --text-muted: #3f3f46; --text-dim: #71717a; --border: #d4d4d8; --accent: #0284c7; }
      html.dark { --bg: #09090b; --bg-panel: #242424; --text: #f4f4f5; --text-muted: #d4d4d8; --text-dim: #a1a1aa; --border: #52525b; --accent: #38bdf8; }
      body { padding: 20px; background: var(--bg); color: var(--text); }
      #anchor { position: fixed; right: 4px; bottom: 4px; }
      #outside { position: fixed; left: 12px; top: 12px; min-height: 36px; }
      #fixture[data-empty="true"] #anchor { left: 4px; right: auto; top: 4px; bottom: auto; }
    </style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);
});

let browser;
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {}),
  });

  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript((selectedTheme) => {
      if (selectedTheme !== "dark") return;
      const setTheme = () => document.documentElement.classList.add("dark");
      if (document.documentElement) setTheme();
      else document.addEventListener("DOMContentLoaded", setTheme, { once: true });
    }, theme);
    await page.goto(origin);
    const trigger = page.locator('[data-pi-native-turn-usage="true"]');
    await trigger.waitFor({ state: "visible" });
    assert.match(await trigger.innerText(), /13\.1K tokens/);
    assert.match(await trigger.innerText(), /3步/);
    await trigger.focus();
    await page.keyboard.press("Enter");
    const details = page.locator('[data-pi-native-turn-usage-details="true"]');
    await details.waitFor({ state: "visible" });
    const cardRadius = await details.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius));
    assert.ok(cardRadius >= 14, `${theme}: usage details popover must render as a rounded card (got ${cardRadius}px)`);
    assert.match(await details.innerText(), /回合用量明细/);
    assert.match(await details.innerText(), /13\.1K/);
    assert.match(await details.innerText(), /输入 Tokens\s+12K/);
    assert.match(await details.innerText(), /费用\s+\$0\.0123/);
    await details.locator("summary").click();
    assert.match(await details.innerText(), /最终单步/);
    assert.match(await details.innerText(), /子任务用量未完整提供/);
    assert.match(await details.innerText(), /子任务[\s\S]*580 · 不可用/);
    assert.match(await details.innerText(), /主\+子任务参考费（不含缓存写入）\s+不可用/);
    assert.match(await details.innerText(), /实记费用包含缓存写入，参考折算不含缓存写入，倍数不可比/);
    assert.match(await details.innerText(), /DeepSeek-V4\.1 Flash 低峰参考折算/);
    assert.match(await details.innerText(), /不含缓存写入/);
    assert.doesNotMatch(await details.innerText(), /参考估算|免费\s*\/\s*未计费/);

    const bounds = await details.boundingBox();
    assert.ok(bounds && bounds.x >= 8 && bounds.y >= 8, `${theme}: popover stays inside the viewport origin`);
    assert.ok(bounds.x + bounds.width <= 1272 && bounds.y + bounds.height <= 792, `${theme}: popover stays inside the viewport end`);
    assert.equal(await details.evaluate((element) => element.dataset.placement), "above");
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "detached" });
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true, `${theme}: Escape restores focus`);

    await page.keyboard.press("Space");
    await details.waitFor({ state: "visible" });
    await page.getByRole("button", { name: "外部按钮" }).click();
    await details.waitFor({ state: "detached" });

    await page.evaluate(() => window.__setTurnUsageEnabled(false));
    assert.equal(await trigger.count(), 0, `${theme}: live preference disables the view`);
    await page.evaluate(() => window.__setTurnUsageEnabled(true));
    await trigger.waitFor({ state: "visible" });
    assert.deepEqual(errors, [], `${theme}: no browser errors`);
    await page.close();
  }

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: "zh-CN" });
  await mobile.goto(origin);
  const mobileTrigger = mobile.locator('[data-pi-native-turn-usage="true"]');
  await mobileTrigger.waitFor({ state: "visible" });
  await mobileTrigger.tap();
  const mobileDetails = mobile.locator('[data-pi-native-turn-usage-details="true"]');
  await mobileDetails.waitFor({ state: "visible" });
  const mobileBounds = await mobileDetails.boundingBox();
  assert.ok(mobileBounds && mobileBounds.x >= 8 && mobileBounds.y >= 8);
  assert.ok(mobileBounds.x + mobileBounds.width <= 382 && mobileBounds.y + mobileBounds.height <= 836);
  assert.equal(await mobileDetails.evaluate((element) => element.dataset.placement), "above");
  await mobile.getByRole("button", { name: "外部按钮" }).tap();
  await mobileDetails.waitFor({ state: "detached" });
  await mobile.close();

  const singlePage = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  await singlePage.goto(`${origin}/?single=1`);
  const singleTrigger = singlePage.locator('[data-pi-native-turn-usage="true"]');
  await singleTrigger.waitFor({ state: "visible" });
  assert.match(await singleTrigger.innerText(), /13\.1K tokens/);
  await singleTrigger.click();
  const singleDetails = singlePage.locator('[data-pi-native-turn-usage-details="true"]');
  await singleDetails.waitFor({ state: "visible" });
  await singleTrigger.click();
  await singleDetails.waitFor({ state: "detached" });
  await singlePage.close();

  const completePage = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  await completePage.goto(`${origin}/?complete=1`);
  await completePage.locator('[data-pi-native-turn-usage="true"]').click();
  const completeDetails = completePage.locator('[data-pi-native-turn-usage-details="true"]');
  await completeDetails.waitFor({ state: "visible" });
  await completeDetails.locator("summary").click();
  assert.match(await completeDetails.innerText(), /主\+子任务参考费（不含缓存写入）\s+\$0\.0021/);
  assert.match(await completeDetails.innerText(), /主\+子任务实记费用\s+\$0\.0129/);
  assert.match(await completeDetails.innerText(), /实记费用 \/ 参考费\s+不可用/);
  assert.match(await completeDetails.innerText(), /实记费用包含缓存写入，参考折算不含缓存写入，倍数不可比/);
  assert.match(await completeDetails.innerText(), /worker/);
  assert.match(await completeDetails.innerText(), /fixture\/child-model/);
  assert.match(await completeDetails.innerText(), /子任务费用\s+\$0\.0006/);
  assert.doesNotMatch(await completeDetails.innerText(), /子任务用量未完整提供/);
  await completePage.close();

  const emptyPage = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  await emptyPage.goto(`${origin}/?empty=1`);
  const emptyTrigger = emptyPage.locator('[data-pi-native-turn-usage="true"]');
  await emptyTrigger.waitFor({ state: "visible" });
  assert.equal(await emptyTrigger.innerText(), "用量明细");
  await emptyTrigger.click();
  const emptyDetails = emptyPage.locator('[data-pi-native-turn-usage-details="true"]');
  await emptyDetails.waitFor({ state: "visible" });
  assert.match(await emptyDetails.innerText(), /暂无用量数据/);
  assert.match(await emptyDetails.innerText(), /费用\s+不可用/);
  assert.doesNotMatch(await emptyDetails.innerText(), /免费|\$0/);
  await emptyPage.close();

  console.log("native turn usage UI: themes, desktop/mobile, live preference, keyboard, outside close, viewport bounds, empty data, and complete/incomplete cost comparisons passed");
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
