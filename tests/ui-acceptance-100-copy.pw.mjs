import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const esbuild = require("esbuild");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const selectedScenario = process.env.AWP_COPY_SCENARIO || "";
const productionBuildRoot = process.env.AWP_COPY_BUILD_ROOT || path.join(root, ".next");
const productionBuildId = fs.readFileSync(path.join(productionBuildRoot, "BUILD_ID"), "utf8").trim();

assert.equal(version, "1.5.71", "this acceptance test is scoped to the 1.5.71 candidate");
assert.ok(chromiumExecutable, "PLAYWRIGHT_CHROMIUM_EXECUTABLE must point to the isolated Chromium wrapper");
assert.ok(productionBuildId, "a production Next build is required for authentic application styles");
if (process.env.AWP_EXPECTED_COPY_BUILD_ID) {
  assert.equal(productionBuildId, process.env.AWP_EXPECTED_COPY_BUILD_ID, "the supplied production build ID must match");
}

const messages = [
  {
    kind: "user",
    expected: "合成用户消息 100：复制后仍可再次复制。",
    message: { role: "user", content: "合成用户消息 100：复制后仍可再次复制。", timestamp: 1795456800000 },
  },
  {
    kind: "assistant",
    expected: "合成助手消息 100：复制后仍可再次复制。",
    message: { role: "assistant", content: [{ type: "text", text: "合成助手消息 100：复制后仍可再次复制。" }], timestamp: 1795456801000, stopReason: "stop" },
  },
  {
    kind: "custom",
    expected: "合成扩展消息 100：复制后仍可再次复制。",
    message: { role: "custom", customType: "synthetic-copy-acceptance", content: "合成扩展消息 100：复制后仍可再次复制。", timestamp: 1795456802000 },
  },
];

const viewports = [
  { id: "desktop", viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1, activate: "hover" },
  { id: "tablet", ...devices["iPad Pro 11"], viewport: { width: 834, height: 1194 }, activate: "tap" },
  { id: "phone", ...devices["iPhone 13"], viewport: { width: 390, height: 844 }, activate: "tap" },
];

function productionCss() {
  const cssDir = path.join(productionBuildRoot, "static/css");
  const files = fs.readdirSync(cssDir).filter(name => name.endsWith(".css")).sort();
  assert.ok(files.length > 0, `production CSS must exist under ${cssDir}`);
  const css = files.map(name => fs.readFileSync(path.join(cssDir, name), "utf8")).join("\n");
  const layout = fs.readFileSync(path.join(root, "app/layout.tsx"), "utf8");
  assert.match(layout, /import\s+["']\.\/globals\.css["']/);
  assert.match(layout, /import\s+["']\.\/enhancements\.css["']/);
  assert.match(css, /assistant-message-copy/, "production CSS must include the real message copy action rules");
  assert.match(css, /pi-enh-session-row-host/, "production CSS must include the real enhancement stylesheet");
  return css;
}

async function buildRealMessageViewBundle() {
  const contents = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { MessageView } from "./components/MessageView";
    import { I18nProvider } from "./hooks/useI18n";
    window.__mountSyntheticCopyMessages = (fixtures) => {
      const nodes = fixtures.map(({ kind, message }) => React.createElement(
        "section",
        { key: kind, "data-copy-fixture": kind },
        React.createElement(MessageView, {
          message,
          isStreaming: false,
          toolResults: new Map(),
          modelNames: {},
          cwd: "/workspace/work/synthetic-copy-acceptance",
          executionEngine: "pi",
          composerFilePasteEnabled: true,
        }),
      ));
      createRoot(document.getElementById("root")).render(
        React.createElement(I18nProvider, { initialLocale: "zh-CN" }, React.createElement("main", null, nodes)),
      );
    };
  `;
  const result = await esbuild.build({
    stdin: { contents, resolveDir: root, loader: "tsx" },
    bundle: true,
    write: false,
    outdir: "browser-bundle",
    platform: "browser",
    format: "iife",
    tsconfig: path.join(root, "tsconfig.json"),
    jsx: "automatic",
    target: "es2022",
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".ttf": "dataurl", ".woff": "dataurl", ".woff2": "dataurl" },
    logLevel: "silent",
  });
  const javascript = result.outputFiles.find(file => file.path.endsWith(".js"));
  const styles = result.outputFiles.find(file => file.path.endsWith(".css"));
  assert.ok(javascript, "esbuild must produce the real MessageView JavaScript bundle");
  return { javascript: javascript.text, styles: styles?.text || "" };
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

function makeServer(bundle, css) {
  const html = `<!doctype html>
    <html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>AWP synthetic message copy acceptance</title><link rel="stylesheet" href="/copy.css">
    <style>body{margin:0;padding:20px;background:#18181b;color:#f4f4f5;font:14px sans-serif}main{max-width:920px;margin:auto}section{padding:12px;margin:12px 0;border:1px solid #3f3f46;border-radius:8px}button{font:inherit}</style>
    </head><body><div id="root"></div>
    <script>localStorage.setItem("pi-locale","zh-CN")</script>
    <script src="/bundle.js"></script>
    <script>window.__mountSyntheticCopyMessages(${JSON.stringify(messages)})</script>
    </body></html>`;
  return http.createServer((req, res) => {
    const pathname = new URL(req.url || "/", "http://localhost").pathname;
    if (pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    } else if (pathname === "/bundle.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(bundle.javascript);
    } else if (pathname === "/copy.css") {
      res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
      res.end(`${bundle.styles}\n${css}`);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
}

function copyButton(fixture, kind) {
  if (kind === "assistant") return fixture.locator('button.assistant-message-copy[aria-label="复制消息"]');
  if (kind === "user") return fixture.locator('button[title="复制消息"]');
  return fixture.locator("button").filter({ hasText: /^复制$/ });
}

async function readBrowserClipboard(page) {
  return page.evaluate(() => navigator.clipboard.readText());
}

test("1.5.71 MessageView copies real browser clipboard text and keeps the Copy label usable", { timeout: 120_000 }, async () => {
  const bundle = await buildRealMessageViewBundle();
  const server = makeServer(bundle, productionCss());
  const origin = await listen(server);
  let browser;
  const completed = [];

  try {
    browser = await chromium.launch({ executablePath: chromiumExecutable, headless: true });
    const scenarios = viewports.flatMap(viewport => messages.map(message => ({ viewport, message, id: `${viewport.id}-${message.kind}` })));
    const selected = selectedScenario ? scenarios.filter(scenario => scenario.id === selectedScenario) : scenarios;
    assert.ok(selected.length, `unknown AWP_COPY_SCENARIO: ${selectedScenario}`);

    for (const viewport of [...new Set(selected.map(scenario => scenario.viewport))]) {
      const context = await browser.newContext({
        viewport: viewport.viewport,
        isMobile: viewport.isMobile,
        hasTouch: viewport.hasTouch,
        deviceScaleFactor: viewport.deviceScaleFactor,
        userAgent: viewport.userAgent,
        permissions: ["clipboard-read", "clipboard-write"],
      });
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
      const page = await context.newPage();
      page.setDefaultTimeout(Number(process.env.AWP_COPY_ACTION_TIMEOUT_MS) || 8_000);
      const pageErrors = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await page.goto(origin, { waitUntil: "load" });

      const api = await page.evaluate(() => ({
        secureContext: window.isSecureContext,
        readText: typeof navigator.clipboard?.readText,
        writeText: typeof navigator.clipboard?.writeText,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        hasTouch: navigator.maxTouchPoints > 0,
        coarsePointer: window.matchMedia("(pointer: coarse)").matches,
        mobileUserAgent: /iPhone|iPad/.test(navigator.userAgent),
      }));
      assert.equal(api.secureContext, true, `${viewport.id}: clipboard origin must be a secure context`);
      assert.equal(api.readText, "function", `${viewport.id}: browser clipboard read API must be available`);
      assert.equal(api.writeText, "function", `${viewport.id}: browser clipboard write API must be available`);
      assert.equal(api.viewportWidth, viewport.viewport.width, `${viewport.id}: CSS viewport width must match the emulation`);
      assert.equal(api.viewportHeight, viewport.viewport.height, `${viewport.id}: CSS viewport height must match the emulation`);
      assert.equal(api.hasTouch, viewport.activate === "tap", `${viewport.id}: touch capability must match the emulated device`);
      if (viewport.activate === "tap") {
        assert.equal(api.coarsePointer, true, `${viewport.id}: emulated touch pointer must be coarse`);
        assert.equal(api.mobileUserAgent, true, `${viewport.id}: device UA must identify a virtual phone or tablet`);
      } else {
        assert.equal(api.mobileUserAgent, false, "desktop emulation must keep a desktop user agent");
      }

      for (const scenario of selected.filter(item => item.viewport.id === viewport.id)) {
        if (process.env.AWP_COPY_VERBOSE) console.log(`Starting ${scenario.id} (${viewport.activate})`);
        const fixture = page.locator(`[data-copy-fixture="${scenario.message.kind}"]`);
        const button = copyButton(fixture, scenario.message.kind);
        await button.waitFor({ state: "visible" });

        if (viewport.activate === "hover") {
          await fixture.hover();
          await button.click();
        } else if (scenario.message.kind === "user") {
          const bubble = fixture.locator("[data-message-role='user']").first();
          const box = await bubble.boundingBox();
          assert.ok(box, `${scenario.id}: synthetic user message must have a visible bubble`);
          await page.touchscreen.tap(box.x + Math.min(box.width / 2, 80), box.y + Math.min(box.height / 2, 20));
          await button.waitFor({ state: "visible" });
          await button.tap();
        } else {
          await button.tap();
        }

        await page.waitForFunction(expected => navigator.clipboard.readText().then(actual => actual === expected), scenario.message.expected);
        const actual = await readBrowserClipboard(page);
        assert.equal(actual, scenario.message.expected, `${scenario.id}: exact browser clipboard text`);
        assert.equal((await button.innerText()).trim(), "复制", `${scenario.id}: copy label remains unchanged after copying`);
        assert.equal(await button.isEnabled(), true, `${scenario.id}: copy action remains enabled after copying`);

        if (viewport.activate === "hover") await button.click();
        else await button.tap();
        await page.waitForFunction(expected => navigator.clipboard.readText().then(actual => actual === expected), scenario.message.expected);
        assert.equal(await readBrowserClipboard(page), scenario.message.expected, `${scenario.id}: copy remains repeatable`);
        assert.equal((await button.innerText()).trim(), "复制", `${scenario.id}: repeated copy keeps the Copy label`);
        completed.push(scenario.id);
      }

      assert.deepEqual(pageErrors, [], `${viewport.id}: React component reported no page errors`);
      await context.close();
    }

    console.log(`Chromium virtual viewport clipboard verified (physical devices not exercised): build ${productionBuildId}; ${completed.join(", ")}`);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
