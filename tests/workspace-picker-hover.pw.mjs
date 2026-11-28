// Isolated real SessionSidebar rendering with synthetic sessions and mocked APIs.
// No agent session, user filesystem, deployed service, or physical device is used.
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
const fixturePath = path.join(root, "tests/fixtures/workspace-picker-hover.fixture.tsx");

function cssBlock(source, start, end) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.ok(startIndex >= 0 && endIndex > startIndex, `missing CSS block: ${start}`);
  return source.slice(startIndex, endIndex);
}

const sidebarSource = await readFile(path.join(root, "components/SessionSidebar.tsx"), "utf8");
const legacyEnhancementSource = await readFile(path.join(root, "app/enhancements.css"), "utf8");
const nativeCssSource = await readFile(path.join(root, "app/globals.css"), "utf8");
const legacyWorkspaceCss = cssBlock(
  legacyEnhancementSource,
  "/* 工作区选择器下拉菜单悬停与点击交互反馈 */",
  "/* 选择目录弹窗（DirectoryPicker）悬停与新建文件夹样式 */",
);
const nativeMenuCss = cssBlock(
  nativeCssSource,
  "@keyframes pi-native-menu-enter {",
  "/* Mobile navigation is an explicit overlay; never reserve a desktop rail on first paint. */",
);
const nativeWorkspaceCss = cssBlock(
  nativeCssSource,
  "/* Native workspace menu hover states stay scoped to the React-owned sidebar host. */",
  "/* Mobile navigation is an explicit overlay; never reserve a desktop rail on first paint. */",
);

assert.match(sidebarSource, /data-pi-native-workspace-picker="true"/);
assert.match(legacyWorkspaceCss, /div\[style\*="position: relative"\]:not\(\[data-pi-native-workspace-picker\]\)/);
assert.match(nativeWorkspaceCss, /\[data-pi-native-workspace-picker\]\[data-pi-workspace-hover="true"\] > \.pi-native-menu-motion button:hover/);
assert.match(nativeWorkspaceCss, /button:active/);
assert.match(nativeWorkspaceCss, /button:focus-visible/);

const sessionsForEngine = (engine) => [
  ["a", "/fixture/project-a", "2026-11-26T10:00:00.000Z"],
  ["b", "/fixture/project-b", "2026-11-26T11:00:00.000Z"],
  ["c", "/fixture/project-c", "2026-11-26T12:00:00.000Z"],
].map(([suffix, cwd, modified]) => {
  const id = engine === "codex" ? `codex:session-${suffix}` : `session-${suffix}`;
  return {
    id,
    path: `${cwd}/${id}.jsonl`,
    cwd,
    projectRoot: cwd,
    projectKey: `local|${cwd}`,
    name: `项目 ${suffix.toUpperCase()}`,
    firstMessage: `合成会话 ${suffix}`,
    created: "2026-11-26T09:00:00.000Z",
    modified,
    messageCount: 1,
    pinned: false,
  };
});
const state = {
  sessionTagsDefinitions: [],
  sessionTagMappings: {},
  sessionColors: {},
  enhancementSettingsByClient: {},
  workgroups: {},
};
const bootstrapForEngine = (engine) => ({
  renderedAt: Date.now(),
  sessions: sessionsForEngine(engine),
  sessionListVersion: 1,
  runningSessionIds: [],
  completionNotificationSuppressedSessionIds: [],
  decorations: { ok: true, revision: 1, state, storageVersion: 1 },
});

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
const writes = [];
const server = http.createServer((request, response) => {
  const url = new URL(request.url || "/", "http://127.0.0.1");
  apiRequests.push({ method: request.method, path: url.pathname });
  const engine = url.searchParams.get("engine") === "codex" ? "codex" : "pi";
  const sessions = sessionsForEngine(engine);
  const bootstrap = bootstrapForEngine(engine);
  response.setHeader("cache-control", "no-store");
  response.setHeader("content-type", "application/json; charset=utf-8");
  if (request.method !== "GET" && request.method !== "HEAD") writes.push({ method: request.method, path: url.pathname });

  if (url.pathname === "/bundle.js") {
    response.setHeader("content-type", "text/javascript; charset=utf-8");
    return response.end(bundle);
  }
  if (url.pathname === "/api/sessions") {
    return response.end(JSON.stringify({ sessions, sessionListVersion: 1, runningSessionIds: [] }));
  }
  if (url.pathname === "/api/agent/running") {
    return response.end(JSON.stringify({
      runningSessionIds: [],
      completionNotificationSuppressedSessionIds: [],
      sessionListVersion: 1,
      statusSnapshot: { version: 1, epoch: "workspace-picker-fixture", revision: 1, executions: [] },
      interactionState: { version: 1, sessions: [] },
    }));
  }
  if (url.pathname === "/api/enhancement-state") {
    return response.end(JSON.stringify({ ok: true, revision: 1, state, storageVersion: 1 }));
  }
  if (url.pathname === "/api/hidden-projects") return response.end(JSON.stringify({ projects: [] }));
  if (url.pathname === "/api/home") return response.end(JSON.stringify({ home: "/fixture" }));
  if (url.pathname === "/api/worktrees") {
    const cwd = url.searchParams.get("cwd") || "/fixture/project-a";
    return response.end(JSON.stringify({ projectRoot: cwd, isGit: false, isTopLevel: false, currentWorktreePath: null, worktrees: [] }));
  }
  if (url.pathname.startsWith("/api/")) return response.end(JSON.stringify({ ...bootstrap, home: "/fixture", entries: [], files: [] }));

  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(`<!doctype html>
<html lang="zh-CN" class="pi-enh-workspace-picker-hover-active" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Native workspace picker hover fixture</title>
  <style>
    :root { --bg:#fff; --bg-panel:#f5f5f5; --bg-hover:#eee; --bg-selected:#e8e8e8; --border:#e0e0e0; --text:#1a1a1a; --text-muted:#515c6b; --text-dim:#5e6673; --accent:#245bce; }
    html, body, #root { margin:0; width:100%; height:100%; overflow:hidden; font-family:Arial,sans-serif; }
    ${nativeMenuCss}
    ${nativeWorkspaceCss}
    ${legacyWorkspaceCss}
  </style>
  <script>window.process={env:{NODE_ENV:"production"},platform:"linux"}; window.__PI_ENH_IS_PLUGIN_ENABLED__=()=>true; window.__WORKSPACE_PICKER_BOOTSTRAP__=${JSON.stringify(bootstrap)}; window.__WORKSPACE_PICKER_ENGINE__=${JSON.stringify(engine)};</script>
</head>
<body>
  <div id="root"></div>
  <div id="legacy-workspace-test" style="position: fixed; left: 0; bottom: 0; z-index: 100000; width: 220px; height: 50px; background: var(--bg)">
    <div style="position: relative; width: 220px; height: 50px">
      <button title="Legacy trigger" style="width:200px;height:24px;border:1px solid var(--border);background:var(--bg)">Legacy trigger</button>
      <div style="position: absolute; top: 24px; left: 0; z-index: 100; width: 200px">
        <button id="legacy-workspace-item" style="width:200px;height:24px;border:0;background:var(--bg);color:var(--text-muted)">Legacy project</button>
      </div>
    </div>
  </div>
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
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || process.env.AWP_WORKSPACE_PICKER_CHROMIUM;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
  const results = [];
  const pageErrors = [];
  const consoleErrors = [];
  const viewports = [
    { name: "desktop", width: 1280, height: 900 },
    { name: "tablet", width: 768, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ];

  for (const engine of ["pi", "codex"]) for (const viewport of viewports) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push({ viewport: viewport.name, message: error.message }));
    page.on("console", message => { if (message.type() === "error") consoleErrors.push({ viewport: viewport.name, message: message.text() }); });
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      return url.origin === origin ? route.continue() : route.abort("accessdenied");
    });
    await page.goto(`${origin}/?engine=${engine}`);

    const host = page.locator('[data-pi-native-workspace-picker="true"]');
    const trigger = host.locator('button[data-current-cwd]');
    await trigger.waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await trigger.getAttribute("data-current-cwd"), "/fixture/project-a");
    await page.waitForFunction(() => Boolean(window.__WORKSPACE_PICKER_FIXTURE__?.getSelectedCwd()));
    await trigger.hover();
    await page.waitForTimeout(150);
    assert.equal(await trigger.evaluate(node => getComputedStyle(node).borderTopColor), "rgb(81, 92, 107)");

    await trigger.click();
    const projectB = host.locator('.pi-native-menu-motion button[title="/fixture/project-b"]');
    await projectB.waitFor({ state: "visible" });
    await page.waitForTimeout(220);
    await projectB.hover();
    await page.waitForTimeout(160);
    const enabledPaint = await projectB.evaluate(node => {
      const style = getComputedStyle(node);
      const legacyRule = 'html.pi-enh-workspace-picker-hover-active div[style*="position: relative"]:not([data-pi-native-workspace-picker]) > div[style*="position: absolute"][style*="z-index: 100"] button:hover';
      return { background: style.backgroundColor, color: style.color, transitionProperty: style.transitionProperty, matchesLegacyRule: node.matches(legacyRule) };
    });
    assert.deepEqual(enabledPaint, {
      background: "rgb(238, 238, 238)",
      color: "rgb(26, 26, 26)",
      transitionProperty: "background-color, color",
      matchesLegacyRule: false,
    });

    await page.evaluate(() => document.documentElement.classList.remove("pi-enh-workspace-picker-hover-active"));
    await page.waitForTimeout(160);
    assert.equal(await projectB.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(238, 238, 238)", "native hover must not depend on the legacy root class");
    await page.evaluate(() => window.__WORKSPACE_PICKER_FIXTURE__.setHover(false));
    await page.waitForTimeout(160);
    const disabledPaint = await projectB.evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color };
    });
    assert.deepEqual(disabledPaint, { background: "rgb(255, 255, 255)", color: "rgb(81, 92, 107)" });
    await page.evaluate(() => window.__WORKSPACE_PICKER_FIXTURE__.setHover(true));
    await page.waitForTimeout(160);
    assert.equal(await projectB.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(238, 238, 238)");

    await page.mouse.down();
    await page.waitForTimeout(160);
    assert.equal(await projectB.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(232, 232, 232)");
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('[data-current-cwd]')?.getAttribute("data-current-cwd") === "/fixture/project-b");

    await trigger.click();
    await page.keyboard.press("Tab");
    const focusState = await page.evaluate(() => {
      const node = document.activeElement;
      if (!(node instanceof HTMLButtonElement)) return null;
      const style = getComputedStyle(node);
      return { title: node.title, visible: node.matches(":focus-visible"), outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor };
    });
    assert.ok(focusState?.visible, `expected keyboard focus-visible in ${viewport.name}`);
    assert.equal(focusState.outlineStyle, "solid");
    assert.equal(focusState.outlineWidth, "2px");
    assert.equal(focusState.outlineColor, "rgb(36, 91, 206)");
    const keyboardSelectedCwd = focusState.title;
    await page.keyboard.press("Enter");
    await page.waitForFunction((cwd) => window.__WORKSPACE_PICKER_FIXTURE__?.getSelectedCwd() === cwd, keyboardSelectedCwd);
    assert.equal(await trigger.getAttribute("data-current-cwd"), keyboardSelectedCwd);

    await page.evaluate(() => document.documentElement.classList.add("pi-enh-workspace-picker-hover-active"));
    const legacyItem = page.locator("#legacy-workspace-item");
    await legacyItem.hover();
    await page.waitForTimeout(160);
    assert.equal(await legacyItem.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(238, 238, 238)");
    assert.equal(await legacyItem.evaluate(node => getComputedStyle(node).color), "rgb(26, 26, 26)");
    await page.evaluate(() => document.documentElement.classList.remove("pi-enh-workspace-picker-hover-active"));
    await page.waitForTimeout(160);
    assert.equal(await legacyItem.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(255, 255, 255)");
    await page.evaluate(() => document.documentElement.classList.add("pi-enh-workspace-picker-hover-active"));
    await page.waitForTimeout(160);

    const layout = await page.evaluate(() => {
      const host = document.querySelector('[data-pi-native-workspace-picker="true"]');
      const rect = host?.getBoundingClientRect();
      return { viewport: window.innerWidth, document: document.documentElement.scrollWidth, hostRight: rect?.right ?? null };
    });
    assert.ok(layout.hostRight !== null && layout.hostRight <= viewport.width + 0.5, `${viewport.name}: picker host exceeds viewport: ${JSON.stringify(layout)}`);
    assert.ok(layout.document <= viewport.width, `${viewport.name}: document overflows horizontally: ${JSON.stringify(layout)}`);
    await page.evaluate(() => window.__WORKSPACE_PICKER_FIXTURE__.setHover(false));
    await page.reload();
    const restoredHost = page.locator('[data-pi-native-workspace-picker="true"]');
    await restoredHost.waitFor();
    assert.equal(await restoredHost.getAttribute("data-pi-workspace-hover"), null, "disabled preference survives refresh");
    results.push({ engine, viewport: viewport.name, hoverToggleActiveFocus: true, keyboardSelection: keyboardSelectedCwd, layout });
    await context.close();
  }

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(writes, []);
  assert.ok(apiRequests.some(request => request.path === "/api/worktrees"));
  console.log(JSON.stringify({ status: "passed", scope: "isolated-real-SessionSidebar", results, pageErrors, consoleErrors, apiRequests: apiRequests.length, writes: writes.length }));
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
