import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");

const root = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = process.env.AWP_SCREENSHOT_DIR || "";

function loadRawSettingsCss() {
  const globals = fs
    .readFileSync(path.join(root, "app/globals.css"), "utf8")
    .replace(/^@(?:import|source)\s+[^\r\n]+$/gm, "")
    .replace(/@theme\s*\{[\s\S]*?\}\r?\n?/, "");
  const settings = fs.readFileSync(path.join(root, "app/settings.css"), "utf8");
  return `${globals}\n${settings}`;
}

const HARNESS_SCRIPT = `
import React from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./hooks/useI18n";
import { ModelsConfig } from "./components/ModelsConfig";

function App() {
  return (
    <I18nProvider>
      <div style={{ width: "100vw", height: "100vh", padding: 16, boxSizing: "border-box", display: "flex", justifyContent: "center", alignItems: "center", background: "rgba(0,0,0,0.45)" }}>
        <div style={{ width: "min(980px, 100%)", height: "min(720px, 100%)" }}>
          <ModelsConfig embedded cwd="/tmp" onClose={() => {}} />
        </div>
      </div>
    </I18nProvider>
  );
}

createRoot(document.getElementById("root")).render(<App />);
`;

const WORKBUDDY_MODELS = [
  { id: "max-model", name: "Max Model", reasoning: true },
  { id: "hy4std", name: "HY4 Std", reasoning: true },
  { id: "hy4flash-free", name: "HY4 Flash Free", reasoning: true },
  { id: "minimax-m4", name: "MiniMax M4", reasoning: true },
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", reasoning: true },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", reasoning: true },
  { id: "gpt-6-astra", name: "GPT-6 Astra", reasoning: true },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", reasoning: true },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", reasoning: true },
  { id: "gpt-6-sol", name: "GPT-6 Sol", reasoning: true },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", reasoning: true },
  { id: "gpt-6-luna", name: "GPT-6 Luna", reasoning: true },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", reasoning: true },
  { id: "gpt-5.6-terra", name: "GPT-5.6 Terra", reasoning: true },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", reasoning: true },
  { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", reasoning: true },
];

const INITIAL_ENABLED_IDS = new Set([
  "max-model",
  "gpt-6.2-sol",
  "gpt-6-sol",
  "gpt-6-astra",
  "gemini-3.8-flash",
]);

function makeInitialState() {
  const modelsJson = {
    providers: {
      workbuddy2api: {
        baseUrl: "http://10.0.0.22:18090/v1",
        api: "openai-completions",
        apiKey: "sk-workbuddy-demo-key-1234567890",
        models: WORKBUDDY_MODELS.map((m) => ({ ...m })),
      },
    },
  };
  const enabledRefs = new Set([
    "openai/gpt-5",
    "openai/gpt-4.1",
    "openai/gpt-4o",
    "openai/o3",
    ...[...INITIAL_ENABLED_IDS].map((id) => `workbuddy2api/${id}`),
  ]);
  const buildEnabledView = () => {
    const customModels = modelsJson.providers.workbuddy2api.models.map((m) => {
      const ref = `workbuddy2api/${m.id}`;
      return {
        id: m.id,
        name: m.name ?? m.id,
        ref,
        enabled: enabledRefs.has(ref),
      };
    });
    const openaiModels = ["gpt-5", "gpt-4.1", "gpt-4o", "o3", "gpt-4.1-mini"].map((id) => {
      const ref = `openai/${id}`;
      return { id, name: id.toUpperCase(), ref, enabled: enabledRefs.has(ref) };
    });
    return {
      allEnabled: false,
      patterns: [...enabledRefs],
      stalePatterns: [],
      enabledTotal: enabledRefs.size,
      availableTotal: customModels.length + openaiModels.length,
      providers: [
        {
          id: "openai",
          name: "OpenAI",
          kind: "builtin",
          enabledCount: openaiModels.filter((m) => m.enabled).length,
          models: openaiModels,
        },
        {
          id: "workbuddy2api",
          name: "workbuddy2api",
          kind: "custom",
          enabledCount: customModels.filter((m) => m.enabled).length,
          models: customModels,
        },
      ],
      scope: "global",
      settingsPath: "~/.pi/agent/settings.json",
      editable: true,
    };
  };
  return { modelsJson, enabledRefs, buildEnabledView };
}

test("v1.31.2 renders custom provider model toggles in right pane and keeps sidebar to provider nodes", async () => {
  const css = loadRawSettingsCss();
  const bundle = await build({
    stdin: { contents: HARNESS_SCRIPT, resolveDir: root, loader: "tsx" },
    bundle: true,
    write: false,
    format: "iife",
    alias: { "@": root },
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "awp-pw-test-stubs",
        setup(b) {
          b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: "next-dynamic-stub", namespace: "stub" }));
          b.onLoad({ filter: /^next-dynamic-stub$/, namespace: "stub" }, () => ({
            contents: `import React from "react"; export default function dynamic() { return () => null; }`,
            loader: "js",
          }));
          b.onLoad({ filter: /\.module\.css$/ }, () => ({ contents: "export default {};", loader: "js" }));
        },
      },
    ],
  });

  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });

  try {
    const state = makeInitialState();
    const putCalls = [];

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.addInitScript(() => {
      window.localStorage.setItem("pi-locale", "zh-CN");
    });

    const html = `<!doctype html><html lang="zh-CN" class="dark" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); }</style></head><body><div id="root"></div><script>${bundle.outputFiles[0].text}</script></body></html>`;

    await page.route("http://127.0.0.1:4199/**", async (route) => {
      const url = new URL(route.request().url());
      const method = route.request().method();
      if (url.pathname === "/") {
        return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
      }
      if (url.pathname === "/api/models-config" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.modelsJson) });
      }
      if (url.pathname === "/api/auth/providers") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            oauthProviders: [],
            apiKeyProviders: [
              { id: "openai", displayName: "OpenAI", configured: true, modelCount: 5 },
            ],
          }),
        });
      }
      if (url.pathname === "/api/models/enabled") {
        if (method === "PUT") {
          const body = JSON.parse(route.request().postData() || "{}");
          putCalls.push(body);
          if (body.op === "models" && Array.isArray(body.refs)) {
            for (const ref of body.refs) {
              if (body.enabled) state.enabledRefs.add(ref);
              else state.enabledRefs.delete(ref);
            }
          } else if (body.op === "provider" && body.provider === "workbuddy2api") {
            for (const m of state.modelsJson.providers.workbuddy2api.models) {
              const ref = `workbuddy2api/${m.id}`;
              if (body.enabled) state.enabledRefs.add(ref);
              else state.enabledRefs.delete(ref);
            }
          }
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.buildEnabledView()) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    await page.goto("http://127.0.0.1:4199/");
    await page.waitForSelector(".enabled-models-list");

    const trigger = page.locator('[data-models-provider-dropdown-trigger="true"]');
    await trigger.waitFor({ state: "visible" });
    assert.equal(await page.locator(".models-config-layout .config-sidebar").count(), 0, "Sidebar must not mount under unified dropdown layout");
    await trigger.click();
    const dropdownMenu = page.locator('[data-models-provider-dropdown-menu="true"]');
    await dropdownMenu.waitFor({ state: "visible" });
    const dropdownOptions = await dropdownMenu.locator('[role="option"]').count();
    const indentedItems = await page.locator(".models-sidebar-indented-item").count();
    assert.equal(dropdownOptions, 2, "Dropdown should only list provider nodes (OpenAI + workbuddy2api)");
    assert.equal(indentedItems, 0, "Dropdown must not render child model rows under custom provider");
    await page.keyboard.press("Escape");
    await dropdownMenu.waitFor({ state: "hidden" });

    const section = page.locator(".enabled-models-section");
    await section.locator(".enabled-models-count").waitFor();
    assert.equal(await section.locator(".enabled-models-count").textContent(), "已启用 5/16");
    assert.equal(await section.locator(".enabled-models-row").count(), 16);
    assert.equal(await section.locator(".enabled-models-filter").getAttribute("placeholder"), "筛选 16 个模型…");

    // 1. Desktop Dark (1280x800) screenshot
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, "v131-2-custom-provider-dark.png") });
    }

    // 2. Desktop Light (1280x800) overflow + screenshot
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      document.documentElement.className = "light";
    });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1),
      false,
      "Light desktop layout should not overflow horizontally",
    );
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v131-2-custom-provider-light.png") });
    }

    // 3. Mobile Dark (390x844) overflow + screenshot
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
      document.documentElement.className = "dark";
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1),
      false,
      "Mobile 390px layout should not overflow horizontally",
    );
    await section.scrollIntoViewIfNeeded();
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v131-2-custom-provider-mobile.png") });
    }

    // Restore 1280x800 desktop for interactive behavioral assertions
    await page.setViewportSize({ width: 1280, height: 800 });

    // Toggle gpt-6.1-sol switch ON, verify PUT /api/models/enabled and updated badge
    const targetRow = section.locator(".enabled-models-row", { hasText: "gpt-6.1-sol" });
    const targetSwitch = targetRow.getByRole("switch");
    assert.equal(await targetSwitch.getAttribute("aria-checked"), "false");
    await targetSwitch.click();
    await page.waitForFunction(
      () => document.querySelector(".enabled-models-count")?.textContent === "已启用 6/16",
    );
    assert.equal(await targetSwitch.getAttribute("aria-checked"), "true");
    assert.equal(putCalls.at(-1)?.op, "models");
    assert.deepEqual(putCalls.at(-1)?.refs, ["workbuddy2api/gpt-6.1-sol"]);
    assert.equal(putCalls.at(-1)?.enabled, true);

    // Verify top dropdown badge updated to 6/16 (both trigger & menu option)
    const triggerBadge = await trigger.locator(".models-sidebar-badge").textContent();
    assert.equal(triggerBadge, "6/16");
    await trigger.click();
    await dropdownMenu.waitFor({ state: "visible" });
    const optionBadge = await dropdownMenu.locator('[role="option"]', { hasText: "workbuddy2api" }).locator(".models-sidebar-badge").textContent();
    assert.equal(optionBadge, "6/16");
    await page.keyboard.press("Escape");
    await dropdownMenu.waitFor({ state: "hidden" });

    // Toggle back OFF -> restores 5/16
    await targetSwitch.click();
    await page.waitForFunction(
      () => document.querySelector(".enabled-models-count")?.textContent === "已启用 5/16",
    );

    // Filter search narrows rows & switches bulk button labels
    const filterInput = section.locator(".enabled-models-filter");
    await filterInput.fill("gpt-6.1");
    await page.waitForFunction(
      () => document.querySelectorAll(".enabled-models-row").length === 2,
    );
    assert.ok(await section.getByRole("button", { name: "开启筛选结果" }).isVisible());
    assert.ok(await section.getByRole("button", { name: "关闭筛选结果" }).isVisible());
    await filterInput.fill("");
    await page.waitForFunction(
      () => document.querySelectorAll(".enabled-models-row").length === 16,
    );

    // Click model row title -> opens ModelDetail with back button & shows active provider/model in top dropdown trigger
    await targetRow.locator(".custom-model-row-main").click();
    await page.locator(".models-detail-back-button").waitFor();
    assert.match((await page.locator(".models-detail-back-button").textContent()) || "", /workbuddy2api/);
    assert.match((await trigger.textContent()) || "", /workbuddy2api/);
    assert.match((await trigger.locator(".models-provider-dropdown-sub").textContent()) || "", /gpt-6\.1-sol/);

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v131-2-model-detail-back-dark.png") });
    }

    // Click back button -> returns to ProviderDetail toggle list
    await page.locator(".models-detail-back-button").click();
    await section.locator(".enabled-models-list").waitFor();

    // Multi-select + delete + Done exit
    await section.getByRole("button", { name: "多选" }).click();
    await section.locator(".enabled-models-row.is-selecting", { hasText: "gpt-5.6-terra" }).click();
    await section.locator(".enabled-models-row.is-selecting", { hasText: "gpt-5.6-luna" }).click();
    await section.getByRole("button", { name: "删除 (2)" }).click();
    await section.getByRole("button", { name: "完成" }).click();
    await page.waitForFunction(
      () => document.querySelectorAll(".enabled-models-row").length === 14,
    );

    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
  }
});

test("v1.31.7 narrow/foldable/mobile view switches top provider list to compact dropdown and maximizes detail space", async () => {
  const css = loadRawSettingsCss();
  const bundle = await build({
    stdin: { contents: HARNESS_SCRIPT, resolveDir: root, loader: "tsx" },
    bundle: true,
    write: false,
    format: "iife",
    alias: { "@": root },
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "awp-pw-test-stubs",
        setup(b) {
          b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: "next-dynamic-stub", namespace: "stub" }));
          b.onLoad({ filter: /^next-dynamic-stub$/, namespace: "stub" }, () => ({
            contents: `import React from "react"; export default function dynamic() { return () => null; }`,
            loader: "js",
          }));
          b.onLoad({ filter: /\.module\.css$/ }, () => ({ contents: "export default {};", loader: "js" }));
        },
      },
    ],
  });

  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });

  try {
    const state = makeInitialState();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.addInitScript(() => {
      window.localStorage.setItem("pi-locale", "zh-CN");
    });

    const html = `<!doctype html><html lang="zh-CN" class="dark" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); }</style></head><body><div id="root"></div><script>${bundle.outputFiles[0].text}</script></body></html>`;

    await page.route("http://127.0.0.1:4199/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") {
        return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
      }
      if (url.pathname === "/api/models-config" && route.request().method() === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.modelsJson) });
      }
      if (url.pathname === "/api/auth/providers") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            oauthProviders: [],
            apiKeyProviders: [
              { id: "openai", displayName: "OpenAI", configured: true, modelCount: 5 },
            ],
          }),
        });
      }
      if (url.pathname === "/api/models/enabled") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.buildEnabledView()) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    await page.goto("http://127.0.0.1:4199/");
    await page.waitForSelector(".enabled-models-list");

    // 1. Desktop (1280x800): no nested sidebar, unified compact top dropdown visible
    const desktopMetrics = await page.evaluate(() => {
      const split = document.querySelector(".models-config-layout > .config-split-view");
      const sidebar = document.querySelector(".models-config-layout .config-sidebar");
      const bar = document.querySelector(".models-provider-dropdown-bar");
      const detail = document.querySelector(".models-config-layout .config-detail");
      const splitRect = split.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const detailRect = detail.getBoundingClientRect();
      return {
        hasSidebar: Boolean(sidebar),
        barDisplay: getComputedStyle(bar).display,
        barHeight: barRect.height,
        detailRatio: detailRect.height / splitRect.height,
      };
    });
    assert.equal(desktopMetrics.hasSidebar, false);
    assert.equal(desktopMetrics.barDisplay, "flex");
    assert.ok(desktopMetrics.barHeight <= 56, `Desktop dropdown bar should stay compact (<=56px), got ${desktopMetrics.barHeight}`);
    assert.ok(desktopMetrics.detailRatio >= 0.7, `Desktop detail pane should take >=70% height, got ${desktopMetrics.detailRatio}`);

    // 2. Foldable narrow viewport (480x740): unified compact dropdown on top, >=65% vertical detail area
    await page.setViewportSize({ width: 480, height: 740 });
    await page.waitForTimeout(150);

    const foldableMetrics = await page.evaluate(() => {
      const split = document.querySelector(".models-config-layout > .config-split-view");
      const sidebar = document.querySelector(".models-config-layout .config-sidebar");
      const bar = document.querySelector(".models-provider-dropdown-bar");
      const detail = document.querySelector(".models-config-layout .config-detail");
      const splitRect = split.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const detailRect = detail.getBoundingClientRect();
      return {
        hasSidebar: Boolean(sidebar),
        barDisplay: getComputedStyle(bar).display,
        barHeight: barRect.height,
        detailRatio: detailRect.height / splitRect.height,
      };
    });
    assert.equal(foldableMetrics.hasSidebar, false);
    assert.equal(foldableMetrics.barDisplay, "flex");
    assert.ok(foldableMetrics.barHeight <= 56, `Dropdown bar should stay compact (<=56px), got ${foldableMetrics.barHeight}`);
    assert.ok(foldableMetrics.detailRatio >= 0.65, `Detail pane should take >=65% height, got ${foldableMetrics.detailRatio}`);

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, "v131-7-foldable-dropdown-closed.png") });
    }

    // Open dropdown, inspect menu bounds & options
    const trigger = page.locator('[data-models-provider-dropdown-trigger="true"]');
    await trigger.click();
    const menu = page.locator('[data-models-provider-dropdown-menu="true"]');
    await menu.waitFor({ state: "visible" });
    const optionTexts = await menu.locator('[role="option"]').allTextContents();
    assert.ok(optionTexts.some((t) => t.includes("OpenAI") && t.includes("4/5")), `Missing OpenAI option: ${optionTexts}`);
    assert.ok(optionTexts.some((t) => t.includes("workbuddy2api") && t.includes("5/16")), `Missing workbuddy2api option: ${optionTexts}`);
    const menuBounds = await menu.boundingBox();
    assert.ok(menuBounds && menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= 480);

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v131-7-foldable-dropdown-open.png") });
    }

    // Switch provider to OpenAI via dropdown option
    await menu.locator('[role="option"]', { hasText: "OpenAI" }).click();
    await menu.waitFor({ state: "hidden" });
    assert.match((await trigger.textContent()) || "", /OpenAI/);
    await page.getByText("GPT-5", { exact: true }).waitFor({ state: "visible" });

    // Reopen and close via Escape without closing outer dialog
    await trigger.click();
    await menu.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert.equal(await page.locator(".models-config-layout").isVisible(), true);

    // Clicking compact add button opens AddProviderPicker
    await page.locator('[data-models-provider-dropdown-add="true"]').click();
    const pickerCard = page.getByText("OpenAI / Anthropic compatible", { exact: true });
    await pickerCard.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(80);
    await page.keyboard.press("Escape");
    await pickerCard.waitFor({ state: "hidden", timeout: 5000 }).catch(async () => {
      await page.mouse.click(5, 5);
      await pickerCard.waitFor({ state: "hidden", timeout: 5000 });
    });

    // 3. Mobile Light (390x844): zero horizontal overflow & clean light styling
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      document.documentElement.className = "light";
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    await trigger.click();
    await menu.waitFor({ state: "visible" });
    const mobileCheck = await page.evaluate(() => {
      const m = document.querySelector('[data-models-provider-dropdown-menu="true"]');
      const mr = m.getBoundingClientRect();
      return {
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        menuRight: mr.right,
      };
    });
    assert.equal(mobileCheck.overflowX, false, "Mobile 390px dropdown view must not overflow horizontally");
    assert.ok(mobileCheck.menuRight <= 390 + 1);
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "v131-7-mobile-light-dropdown.png") });
    }

    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
  }
});
