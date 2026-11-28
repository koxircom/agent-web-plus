import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const timeStart = Date.UTC(2026, 10, 25, 1, 2, 3);
const timeEnd = Date.UTC(2026, 10, 25, 1, 5, 32);

const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
      import React, { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { NativeTurnDuration } from "./components/NativeTurnDuration";

      const metric = {
        totalSec: 209.2,
        activeSec: 180,
        pausedSec: 3.3,
        queueSec: 25.6,
        steerCount: 2,
        interruptCount: 1,
        uTime: ${timeStart},
        aTime: ${timeEnd},
        toolCounts: { bash: 2, "<img src=x onerror=alert(1)>": 1 },
        toolSec: null,
        thinkingSec: 42,
        approximate: true,
      };

      function Fixture() {
        const [expanded, setExpanded] = useState(false);
        const top = new URLSearchParams(location.search).get("position") === "top";
        return (
          <div id="mount" data-position={top ? "top" : "bottom"}>
            <button type="button" id="process-disclosure" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
              过程详情
            </button>
            <NativeTurnDuration metric={metric} />
          </div>
        );
      }

      createRoot(document.getElementById("root")).render(<Fixture />);
    `,
  },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  nodePaths: [path.join(root, "node_modules")],
  alias: { "@": root },
  loader: { ".css": "empty", ".svg": "text", ".woff2": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});

test("NativeTurnDuration owns a separate accessible detail popover on mouse, keyboard, and touch", async () => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/bundle.js") {
      res.setHeader("content-type", "text/javascript; charset=utf-8");
      res.end(bundle.outputFiles[0].text);
      return;
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(`<!doctype html>
      <html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <style>
        * { box-sizing: border-box; }
        html, body { margin: 0; min-height: 100%; font-family: system-ui, sans-serif; }
        #mount { position: fixed; right: 4px; bottom: 4px; display: flex; align-items: center; gap: 6px; }
        #mount[data-position="top"] { top: 4px; bottom: auto; }
        #process-disclosure { min-height: 32px; }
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

    const desktop = await browser.newContext({
      viewport: { width: 1024, height: 768 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    const desktopPage = await desktop.newPage();
    const pageErrors = [];
    desktopPage.on("pageerror", (error) => pageErrors.push(error.message));
    await desktopPage.addInitScript(() => {
      localStorage.setItem("pi-enh-settings-v1", JSON.stringify({
        modules: { "task-insights": { enabled: true } },
        features: { "turn-duration": { enabled: true } },
      }));
    });
    await desktopPage.goto(origin);

    const trigger = desktopPage.locator('[data-pi-native-turn-duration-host="true"] button');
    await trigger.waitFor({ state: "visible" });
    assert.equal(await desktopPage.locator('[data-pi-native-turn-duration="true"]').count(), 1);
    assert.equal(await trigger.getAttribute("data-total-sec"), "209.2");
    assert.match(await trigger.getAttribute("aria-label"), /任务耗时约/);
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");

    // Mouse click opens the detail view without toggling the neighboring process disclosure.
    await trigger.click();
    const details = desktopPage.locator('[data-pi-native-turn-duration-details="true"]');
    await details.waitFor({ state: "visible" });
    assert.equal(await details.getAttribute("role"), "tooltip");
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    assert.equal(await desktopPage.locator("#process-disclosure").getAttribute("aria-expanded"), "false");
    assert.equal(await trigger.getAttribute("aria-controls"), await details.getAttribute("id"));

    const text = await details.innerText();
    assert.match(text, /以下时间为估算值/);
    assert.match(text, /总耗时\s+约3分29秒/);
    assert.match(text, /活动时长\s+约3分0秒/);
    assert.match(text, /等待开始\s+约25\.6秒/);
    assert.match(text, /暂停 \/ 中断\s+约3\.3秒/);
    assert.match(text, /工具耗时\s+不可用/);
    assert.match(text, /思考耗时\s+约42\.0秒/);
    assert.match(text, /引导次数\s+2次/);
    assert.match(text, /中断次数\s+1次/);
    assert.match(text, /下达时间/);
    assert.match(text, /完成时间/);
    assert.match(text, /bash × 2/);
    assert.match(text, /<img src=x onerror=alert\(1\)> × 1/);
    assert.equal(await details.locator("img").count(), 0, "Tool names render as text, not HTML");

    // The popover stays inside the viewport and is repositioned below a top-edge trigger.
    const bounds = async () => details.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, placement: el.dataset.placement };
    });
    let box = await bounds();
    assert(box.left >= 8 && box.right <= 1016, JSON.stringify(box));
    assert(box.top >= 8 && box.bottom <= 760, JSON.stringify(box));
    assert.equal(box.placement, "above");

    await desktopPage.locator("#mount").evaluate((el) => { el.dataset.position = "top"; });
    await desktopPage.evaluate(() => window.dispatchEvent(new Event("resize")));
    box = await bounds();
    assert(box.left >= 8 && box.right <= 1016, JSON.stringify(box));
    assert(box.top >= 8 && box.bottom <= 760, JSON.stringify(box));
    assert.equal(box.placement, "below");

    // Keyboard activation uses the native button contract; Escape closes and returns focus.
    await trigger.click();
    await trigger.focus();
    await desktopPage.keyboard.press("Space");
    await details.waitFor({ state: "visible" });
    await desktopPage.keyboard.press("Escape");
    await details.waitFor({ state: "detached" });
    assert.equal(await trigger.evaluate((el) => document.activeElement === el), true);

    await desktopPage.keyboard.press("Enter");
    await details.waitFor({ state: "visible" });
    await desktopPage.mouse.click(12, 12);
    await details.waitFor({ state: "detached" });

    // Disabling the existing turn-duration preference closes details and removes the badge.
    await desktopPage.evaluate(() => {
      const config = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}");
      config.modules["task-insights"].enabled = true;
      config.features["turn-duration"].enabled = false;
      const value = JSON.stringify(config);
      localStorage.setItem("pi-enh-settings-v1", value);
      window.dispatchEvent(new StorageEvent("storage", { key: "pi-enh-settings-v1", newValue: value }));
    });
    await trigger.waitFor({ state: "detached" });
    await details.waitFor({ state: "detached" });
    await desktopPage.evaluate(() => {
      const config = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}");
      config.features["turn-duration"].enabled = true;
      const value = JSON.stringify(config);
      localStorage.setItem("pi-enh-settings-v1", value);
      window.dispatchEvent(new StorageEvent("storage", { key: "pi-enh-settings-v1", newValue: value }));
    });
    await trigger.waitFor({ state: "visible" });
    assert.equal(await trigger.getAttribute("aria-expanded"), "false", "Re-enabling does not reopen old details");
    await trigger.click();
    await details.waitFor({ state: "visible" });
    await desktopPage.mouse.click(12, 12);
    await details.waitFor({ state: "detached" });
    assert.deepEqual(pageErrors, []);
    await desktop.close();

    // Touchscreen tap opens the same content and a second outside tap closes it.
    const mobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    const mobilePage = await mobile.newPage();
    mobilePage.on("pageerror", (error) => pageErrors.push(error.message));
    await mobilePage.addInitScript(() => {
      localStorage.setItem("pi-enh-settings-v1", JSON.stringify({
        modules: { "task-insights": { enabled: true } },
        features: { "turn-duration": { enabled: true } },
      }));
    });
    await mobilePage.goto(origin);
    const mobileTrigger = mobilePage.locator('[data-pi-native-turn-duration-host="true"] button');
    await mobileTrigger.waitFor({ state: "visible" });
    const triggerBox = await mobileTrigger.boundingBox();
    assert(triggerBox && triggerBox.height >= 32, "Touch target retains the legacy hit-area scale");
    await mobilePage.touchscreen.tap(triggerBox.x + triggerBox.width / 2, triggerBox.y + triggerBox.height / 2);
    const mobileDetails = mobilePage.locator('[data-pi-native-turn-duration-details="true"]');
    await mobileDetails.waitFor({ state: "visible" });
    const mobileBox = await mobileDetails.boundingBox();
    assert(mobileBox && mobileBox.x >= 8 && mobileBox.x + mobileBox.width <= 382, JSON.stringify(mobileBox));
    assert(mobileBox.y >= 8 && mobileBox.y + mobileBox.height <= 836, JSON.stringify(mobileBox));
    await mobilePage.touchscreen.tap(12, 12);
    await mobileDetails.waitFor({ state: "detached" });
    assert.deepEqual(pageErrors, []);
    await mobile.close();
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
