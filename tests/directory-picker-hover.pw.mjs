// Isolated real DirectoryPicker rendering with synthetic browse/create endpoints.
// No user directory, deployed service, or physical device is used.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const fixturePath = path.join(root, "tests/fixtures/directory-picker-hover.fixture.tsx");

function cssBlock(source, start, end) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.ok(startIndex >= 0 && endIndex > startIndex, `missing CSS block: ${start}`);
  return source.slice(startIndex, endIndex);
}

const componentSource = await readFile(path.join(root, "components/DirectoryPicker.tsx"), "utf8");
const legacyEnhancementSource = await readFile(path.join(root, "app/enhancements.css"), "utf8");
const nativeCssSource = await readFile(path.join(root, "app/globals.css"), "utf8");
const legacyDirectoryCss = cssBlock(
  legacyEnhancementSource,
  "/* 选择目录弹窗（DirectoryPicker）悬停与新建文件夹样式 */",
  "@keyframes pi-enh-pulse-highlight {",
);
const nativeDirectoryCss = cssBlock(
  nativeCssSource,
  "/* Native DirectoryPicker hover states retain the workspace-picker-hover setting gate. */",
  "@media (max-width: 640px) {",
);

assert.match(componentSource, /data-pi-native-directory-picker="true"/);
assert.match(legacyDirectoryCss, /\.directory-picker-panel:not\(\[data-pi-native-directory-picker\]\) \.directory-picker-entry:hover/);
assert.match(legacyDirectoryCss, /\.directory-picker-panel:not\(\[data-pi-native-directory-picker\]\) form button\.directory-picker-action:not\(:disabled\):hover/);
assert.match(legacyDirectoryCss, /html\.pi-enh-workspace-picker-hover-active \.directory-picker-new-folder-btn:hover/);
assert.match(nativeDirectoryCss, /\[data-pi-native-directory-picker\]\[data-pi-workspace-hover="true"\] \.directory-picker-entry:hover/);
assert.match(nativeDirectoryCss, /\.directory-picker-entry:focus-visible/);

const bundle = esbuild.buildSync({
  entryPoints: [fixturePath],
  bundle: true,
  write: false,
  format: "iife",
  target: "es2022",
  nodePaths: [path.join(root, "node_modules")],
  alias: { "@": root },
  loader: { ".css": "empty" },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    "process.env.NEXT_PUBLIC_APP_VERSION": JSON.stringify("1.5.124"),
    "process.env.NEXT_PUBLIC_PI_VERSION": JSON.stringify("0.86.0"),
  },
}).outputFiles[0].text;

const apiRequests = [];
const createRequests = [];
const createdPaths = new Map();
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url || "/", "http://127.0.0.1");
  const engine = url.searchParams.get("engine") === "codex" ? "codex" : "pi";
  apiRequests.push({ method: request.method, path: url.pathname, engine, connectionId: url.searchParams.get("connectionId") });
  response.setHeader("cache-control", "no-store");
  response.setHeader("content-type", "application/json; charset=utf-8");

  if (url.pathname === "/bundle.js") {
    response.setHeader("content-type", "text/javascript; charset=utf-8");
    return response.end(bundle);
  }
  if (url.pathname === "/api/cwd/browse" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    const parsed = JSON.parse(body);
    const createdPath = `${parsed.path}/${parsed.name}`;
    createRequests.push({ engine, connectionId: url.searchParams.get("connectionId"), path: parsed.path, name: parsed.name });
    createdPaths.set(createdPath, { parentPath: parsed.path, directories: [] });
    return response.end(JSON.stringify({ success: true, path: createdPath }));
  }
  if (url.pathname === "/api/cwd/browse") {
    const directory = url.searchParams.get("path") || (engine === "codex" ? "/fixture/codex" : "/fixture/work");
    const known = {
      "/fixture": { parentPath: null, directories: [{ name: "work", path: "/fixture/work" }, { name: "codex", path: "/fixture/codex" }] },
      "/fixture/work": { parentPath: "/fixture", directories: [{ name: "alpha", path: "/fixture/work/alpha" }, { name: "beta", path: "/fixture/work/beta" }] },
      "/fixture/work/alpha": { parentPath: "/fixture/work", directories: [{ name: "nested", path: "/fixture/work/alpha/nested" }] },
      "/fixture/work/beta": { parentPath: "/fixture/work", directories: [] },
      "/fixture/codex": { parentPath: "/fixture", directories: [{ name: "repo", path: "/fixture/codex/repo" }] },
      "/fixture/codex/repo": { parentPath: "/fixture/codex", directories: [] },
    };
    const value = known[directory] ?? createdPaths.get(directory) ?? null;
    if (!value) {
      response.statusCode = 404;
      return response.end(JSON.stringify({ error: "Synthetic path not found" }));
    }
    return response.end(JSON.stringify({ path: directory, ...value, drives: null }));
  }

  response.setHeader("content-type", "text/html; charset=utf-8");
  return response.end(`<!doctype html>
<html lang="zh-CN" class="pi-enh-workspace-picker-hover-active" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>DirectoryPicker hover fixture</title>
  <style>
    :root { --bg:#fff; --bg-panel:#f5f5f5; --bg-hover:#eee; --bg-selected:#e8e8e8; --border:#e0e0e0; --text:#1a1a1a; --text-muted:#515c6b; --text-dim:#5e6673; --accent:#245bce; --accent-contrast:#fff; --font-mono:monospace; }
    html, body, #root { margin:0; width:100%; height:100%; overflow:hidden; font-family:Arial,sans-serif; }
    ${nativeDirectoryCss}
    ${legacyDirectoryCss}
  </style>
  <script>window.process={env:{NODE_ENV:"production"},platform:"linux"}; window.__DIRECTORY_PICKER_ENGINE__=${JSON.stringify(new URL(request.url || "/", "http://127.0.0.1").searchParams.get("engine") === "codex" ? "codex" : "pi")};</script>
</head>
<body>
  <div id="root"></div>
  <script src="/bundle.js"></script>
</body>
</html>`);

});

let browser;
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || process.env.AWP_DIRECTORY_PICKER_CHROMIUM;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
  const results = [];
  const pageErrors = [];
  const consoleErrors = [];
  const viewports = [
    { name: "desktop", width: 1280, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ];

  for (const engine of ["pi", "codex"]) for (const viewport of viewports) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, locale: "zh-CN" });
    context.setDefaultTimeout(6000);
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push({ engine, viewport: viewport.name, message: error.message }));
    page.on("console", message => { if (message.type() === "error") consoleErrors.push({ engine, viewport: viewport.name, message: message.text() }); });
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      return url.origin === origin ? route.continue() : route.abort("accessdenied");
    });
    await page.goto(`${origin}/?engine=${engine}`);
    const createRequestStart = createRequests.length;

    const panel = page.locator('[data-pi-native-directory-picker="true"]');
    await panel.waitFor({ state: "visible", timeout: 10000 });
    await page.waitForFunction(() => document.querySelector("#directory-path")?.value === (window.__DIRECTORY_PICKER_ENGINE__ === "codex" ? "/fixture/codex" : "/fixture/work"));
    const entry = panel.locator('.directory-picker-entry[title="/fixture/work/alpha"]');
    const codexEntry = panel.locator('.directory-picker-entry[title="/fixture/codex/repo"]');
    const firstEntry = engine === "pi" ? entry : codexEntry;
    await firstEntry.waitFor({ state: "visible" });
    assert.equal(await panel.locator(".directory-picker-new-folder-btn").count(), 0);
    assert.equal(await panel.locator(".directory-picker-new-folder-row").count(), 0);
    assert.equal(await firstEntry.evaluate(node => node.matches('html.pi-enh-workspace-picker-hover-active .directory-picker-panel:not([data-pi-native-directory-picker]) .directory-picker-entry:hover')), false);

    const closeAction = panel.locator(":scope > div:first-child button[title]");
    await closeAction.hover();
    await page.waitForTimeout(160);
    const closeHover = await closeAction.evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color, radius: style.borderRadius, transitionProperty: style.transitionProperty };
    });
    assert.deepEqual(closeHover, {
      background: "rgb(238, 238, 238)",
      color: "rgb(26, 26, 26)",
      radius: "4px",
      transitionProperty: "background-color, color",
    });

    await page.locator("#directory-path").focus();
    await page.keyboard.press("Tab"); // go action
    const goAction = panel.locator('form button.directory-picker-action[type="submit"]');
    assert.equal(await goAction.evaluate(node => node.matches(":focus-visible")), true);
    await page.keyboard.press("Tab"); // first entry
    assert.equal(await firstEntry.evaluate(node => node.matches(":focus-visible")), true);
    const entryFocus = await firstEntry.evaluate(node => {
      const style = getComputedStyle(node);
      return { outline: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor };
    });
    assert.deepEqual(entryFocus, { outline: "solid", width: "2px", color: "rgb(36, 91, 206)" });

    await page.mouse.move(0, 0);
    await firstEntry.hover();
    await page.waitForTimeout(160);
    const enabledHover = await firstEntry.evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color, paddingLeft: style.paddingLeft, transitionProperty: style.transitionProperty };
    });
    assert.deepEqual(enabledHover, {
      background: "rgb(238, 238, 238)",
      color: "rgb(26, 26, 26)",
      paddingLeft: "10px",
      transitionProperty: "background-color, color, padding-left",
    });

    await page.evaluate(() => document.documentElement.classList.remove("pi-enh-workspace-picker-hover-active"));
    await page.waitForTimeout(160);
    assert.equal(await firstEntry.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(238, 238, 238)", "native hover must not depend on the legacy root class");
    await page.evaluate(() => window.__DIRECTORY_PICKER_FIXTURE__.setHover(false));
    await page.waitForTimeout(160);
    const disabledHover = await firstEntry.evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color, paddingLeft: style.paddingLeft, transitionProperty: style.transitionProperty };
    });
    assert.deepEqual(disabledHover, {
      background: "rgba(0, 0, 0, 0)",
      color: "rgb(81, 92, 107)",
      paddingLeft: "8px",
      transitionProperty: "all",
    });
    await page.evaluate(() => window.__DIRECTORY_PICKER_FIXTURE__.setHover(true));
    await page.waitForTimeout(160);
    assert.equal(await firstEntry.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(238, 238, 238)");

    await page.mouse.down();
    await page.waitForTimeout(160);
    assert.equal(await firstEntry.evaluate(node => node.matches(":active")), true);
    assert.equal(await firstEntry.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(232, 232, 232)");
    await page.mouse.up();
    const expectedChildPath = engine === "pi" ? "/fixture/work/alpha" : "/fixture/codex/repo";
    await page.waitForFunction(path => document.querySelector("#directory-path")?.value === path, expectedChildPath);

    const backAction = panel.locator(".directory-picker-back");
    assert.equal(await backAction.isDisabled(), false);
    await backAction.hover();
    await page.waitForTimeout(160);
    const backHover = await backAction.evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color, borderColor: style.borderTopColor, transitionProperty: style.transitionProperty };
    });
    assert.deepEqual(backHover, {
      background: "rgb(232, 232, 232)",
      color: "rgb(26, 26, 26)",
      borderColor: "rgb(81, 92, 107)",
      transitionProperty: "background-color, color, border-color",
    });
    await backAction.click();
    const parentPath = engine === "pi" ? "/fixture/work" : "/fixture/codex";
    await page.waitForFunction(path => document.querySelector("#directory-path")?.value === path, parentPath);
    await backAction.click();
    await page.waitForFunction(() => document.querySelector("#directory-path")?.value === "/fixture");
    assert.equal(await backAction.isDisabled(), true);
    const disabledBackBefore = await backAction.evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color, borderColor: style.borderTopColor };
    });
    await backAction.hover();
    await page.waitForTimeout(160);
    const disabledBackAfter = await backAction.evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color, borderColor: style.borderTopColor };
    });
    assert.deepEqual(disabledBackAfter, disabledBackBefore);

    await goAction.hover();
    await page.waitForTimeout(160);
    const goHover = await goAction.evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color, borderColor: style.borderTopColor, transitionProperty: style.transitionProperty };
    });
    assert.deepEqual(goHover, {
      background: "rgb(232, 232, 232)",
      color: "rgb(26, 26, 26)",
      borderColor: "rgb(81, 92, 107)",
      transitionProperty: "background-color, color, border-color",
    });

    const pathInput = panel.locator("#directory-path");
    await pathInput.fill("");
    assert.equal(await goAction.isDisabled(), true);
    await goAction.hover();
    await page.waitForTimeout(160);
    assert.equal(await goAction.evaluate(node => getComputedStyle(node).transitionProperty), "all");
    await pathInput.fill("/fixture");
    await page.waitForFunction(() => document.querySelector("#directory-path")?.value === "/fixture");

    const primaryAction = panel.locator(".directory-picker-footer button[style*='var(--accent)']");
    assert.equal(await primaryAction.isDisabled(), false);
    await primaryAction.hover();
    await page.waitForTimeout(160);
    const primaryHover = await primaryAction.evaluate(node => ({ filter: getComputedStyle(node).filter, boxShadow: getComputedStyle(node).boxShadow }));
    assert.equal(primaryHover.filter, "brightness(1.12)");
    assert.match(primaryHover.boxShadow, /rgba\(0, 0, 0, 0\.25\).*0px 2px 8px/);
    await pathInput.fill("/fixture/draft-path");
    assert.equal(await primaryAction.isDisabled(), true);
    await primaryAction.hover();
    await page.waitForTimeout(160);
    assert.equal(await primaryAction.evaluate(node => getComputedStyle(node).filter), "none");
    await pathInput.fill("/fixture");
    await page.waitForFunction(() => document.querySelector("#directory-path")?.value === "/fixture");

    const cancelAction = panel.locator(".directory-picker-footer button").filter({ hasText: "取消" });
    assert.notEqual(await cancelAction.evaluate(node => getComputedStyle(node).display), "none");

    const newDirectoryAction = panel.locator(".directory-picker-footer button").filter({ hasText: "新建目录" });
    assert.equal(await newDirectoryAction.isDisabled(), engine === "codex");
    if (engine === "pi") {
      await page.evaluate(() => document.documentElement.classList.remove("pi-enh-workspace-picker-hover-active"));
      await pathInput.fill("/fixture/work");
      await goAction.click();
      await page.waitForFunction(() => document.querySelector("#directory-path")?.value === "/fixture/work");
      await newDirectoryAction.click();
      const createDialog = panel.getByRole("dialog", { name: "新建目录" });
      await createDialog.waitFor({ state: "visible" });
      await createDialog.locator("#new-directory-name").fill("synthetic-new-folder");
      await page.evaluate(() => document.documentElement.classList.add("pi-enh-workspace-picker-hover-active"));
      const createAction = createDialog.getByRole("button", { name: "创建" });
      await createAction.hover();
      await page.waitForTimeout(160);
      assert.equal(await createAction.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(232, 232, 232)");
      await createAction.click();
      await page.waitForFunction(() => document.querySelector("#directory-path")?.value === "/fixture/work/synthetic-new-folder");
      assert.equal(createRequests.length - createRequestStart, 1);
      assert.deepEqual(createRequests.at(-1), { engine: "pi", connectionId: null, path: "/fixture/work", name: "synthetic-new-folder" });
    } else {
      await newDirectoryAction.hover();
      assert.equal(await newDirectoryAction.isDisabled(), true);
      assert.equal(await panel.getByRole("dialog", { name: "新建目录" }).count(), 0);
    }

    const legacyPanel = await page.evaluateHandle(() => {
      const panel = document.createElement("div");
      panel.id = "legacy-directory-picker-test";
      panel.className = "directory-picker-panel";
      panel.style.cssText = "position:fixed;left:0;top:0;z-index:3000;width:280px;height:250px;display:block;background:var(--bg);padding:8px";
      panel.innerHTML = `
        <button class="directory-picker-entry" style="display:block;width:220px;padding-left:8px;background:none;color:var(--text-muted)">Legacy folder</button>
        <button class="directory-picker-new-folder-btn" style="display:block;margin-top:8px">Legacy create</button>
        <div class="directory-picker-new-folder-row"><div class="directory-picker-new-folder-input">Legacy input</div></div>
        <div class="directory-picker-footer"><button id="legacy-cancel" style="background:none">取消</button><button id="legacy-primary" style="background:var(--accent)">选择</button></div>`;
      document.body.appendChild(panel);
      return panel;
    });
    await page.evaluate(() => document.documentElement.classList.add("pi-enh-workspace-picker-hover-active"));
    const legacyItem = page.locator("#legacy-directory-picker-test .directory-picker-entry");
    const legacyNewFolder = page.locator("#legacy-directory-picker-test .directory-picker-new-folder-btn");
    assert.equal(await page.locator("#legacy-directory-picker-test").getAttribute("data-pi-native-directory-picker"), null);
    await legacyItem.hover();
    await page.waitForTimeout(160);
    assert.equal(await legacyItem.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(238, 238, 238)");
    assert.equal(await legacyItem.evaluate(node => getComputedStyle(node).paddingLeft), "10px");
    await legacyNewFolder.hover();
    await page.waitForTimeout(160);
    assert.equal(await legacyNewFolder.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(232, 232, 232)");
    assert.equal(await page.locator("#legacy-cancel").evaluate(node => getComputedStyle(node).display), "none");
    assert.notEqual(await page.locator("#legacy-primary").evaluate(node => getComputedStyle(node).display), "none");
    await page.evaluate(() => document.documentElement.classList.remove("pi-enh-workspace-picker-hover-active"));
    await page.waitForTimeout(160);
    assert.equal(await legacyItem.evaluate(node => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
    await page.evaluate(() => document.documentElement.classList.add("pi-enh-workspace-picker-hover-active"));
    await page.waitForTimeout(160);

    const layout = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }));
    assert.ok(layout.document <= viewport.width, `${engine}/${viewport.name}: horizontal overflow ${JSON.stringify(layout)}`);
    await page.evaluate(() => window.__DIRECTORY_PICKER_FIXTURE__.setHover(false));
    await page.reload();
    const restoredPanel = page.locator('[data-pi-native-directory-picker="true"]');
    await restoredPanel.waitFor();
    assert.equal(await restoredPanel.getAttribute("data-pi-workspace-hover"), null, "disabled preference survives refresh");
    results.push({ engine, viewport: viewport.name, nativeStyleAndCreateFlow: true, layout });
    await legacyPanel.dispose();
    await context.close();
  }

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(createRequests.filter(request => request.engine === "codex"), []);
  assert.ok(apiRequests.some(request => request.engine === "codex" && request.connectionId === "fixture-connection"));
  console.log(JSON.stringify({ status: "passed", scope: "isolated-real-DirectoryPicker", results, pageErrors, consoleErrors, apiRequests: apiRequests.length, createRequests }));
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
