// Render the maintained SessionSidebar and its source CSS in an isolated browser.
// The status bridge is a controlled fixture; no agent or user session is opened.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const { chromium } = require(process.env.COMPOSER_PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const cssSource = await readFile(path.join(root, "app/globals.css"), "utf8");

const cssStart = cssSource.indexOf(".pi-native-session-title,");
const cssEnd = cssSource.indexOf(".pi-native-session-menu {", cssStart);
assert.ok(cssStart >= 0 && cssEnd > cssStart, "native session status CSS block must exist");
const sidebarStatusCss = cssSource.slice(cssStart, cssEnd);

const selectedSession = {
  id: "selected-session",
  cwd: "/fixture/workspace",
  projectKey: "/fixture/workspace",
  projectRoot: "/fixture/workspace",
  name: "Selected Session",
  firstMessage: "Selected session fixture",
  path: "selected-session.jsonl",
  created: "2026-11-23T10:00:00Z",
  modified: "2026-11-23T10:00:00Z",
  messageCount: 1,
  pinned: false,
};
const runningSession = {
  ...selectedSession,
  id: "running-session",
  name: "Running Session",
  firstMessage: "Running session fixture",
  path: "running-session.jsonl",
};
const failedSession = {
  ...selectedSession,
  id: "failed-session",
  name: "Failed Session",
  firstMessage: "Failed session fixture",
  path: "failed-session.jsonl",
};
const sessions = [selectedSession, runningSession, failedSession];
const failedStatus = {
  id: failedSession.id,
  status: "interrupted",
  unseenError: true,
  runId: "failed-run-1",
};
const bootstrap = {
  renderedAt: Date.now(),
  sessions,
  sessionListVersion: 1,
  runningSessionIds: [runningSession.id],
  completionNotificationSuppressedSessionIds: [],
  decorations: {
    ok: true,
    revision: 1,
    state: { sessionTagsDefinitions: [], sessionTagMappings: {} },
    storageVersion: 1,
  },
};

const bundle = await esbuild.build({
  entryPoints: [path.join(root, "tests/fixtures/native-sidebar-release.tsx")],
  bundle: true,
  write: false,
  format: "iife",
  alias: { "@": root },
  define: { "process.env.NODE_ENV": '"production"' },
});

let runningRevision = 0;
const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  res.setHeader("cache-control", "no-store");
  if (url.pathname === "/bundle.js") {
    res.setHeader("content-type", "text/javascript; charset=utf-8");
    res.end(bundle.outputFiles[0].text);
    return;
  }
  if (url.pathname === "/api/agent/running") {
    runningRevision += 1;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({
      runningSessionIds: [runningSession.id],
      completionNotificationSuppressedSessionIds: [],
      sessionListVersion: 1,
      statusSnapshot: {
        version: 1,
        epoch: "sidebar-marker-fixture",
        revision: runningRevision,
        executions: [{ sessionId: runningSession.id, state: "running", runId: "running-run-1" }],
      },
      interactionState: { version: 1, sessions: [] },
    }));
    return;
  }
  if (url.pathname === "/api/sessions") {
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ sessions, sessionListVersion: 1, runningSessionIds: [runningSession.id] }));
    return;
  }
  if (url.pathname === "/api/home") {
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ home: "/fixture/workspace" }));
    return;
  }
  if (url.pathname === "/api/worktrees") {
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ projectRoot: "/fixture/workspace", worktrees: [] }));
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ...bootstrap, isGit: false, entries: [], files: [], home: "/fixture/workspace" }));
    return;
  }

  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <style>
    :root {
      color-scheme: light;
      --text-muted: #515c6b;
      --bg-panel: #f5f5f5;
      --accent: #245bce;
      --pi-session-selected-bg: rgba(0, 0, 0, 0.07);
      --pi-session-hover-bg: rgba(0, 0, 0, 0.035);
      --pi-session-selected-text: #09090b;
    }
    ${sidebarStatusCss}
  </style>
  <script>
    window.__TEST_STATUS__ = ${JSON.stringify({ [failedSession.id]: failedStatus })};
    window.__TEST_ACKNOWLEDGEMENTS__ = [];
    window.__PI_ENH_IS_PLUGIN_ENABLED__ = () => true;
    window.__PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__ = (id) => window.__TEST_STATUS__[id] || null;
    window.__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__ = (id) => {
      window.__TEST_ACKNOWLEDGEMENTS__.push(id);
      const current = window.__TEST_STATUS__[id];
      if (current) current.unseenError = false;
      window.__PI_ENH_RERENDER_SESSIONS__?.();
    };
    window.process = { env: { NODE_ENV: "production" }, platform: "linux" };
  </script>
</head>
<body>
  <div id="root"></div>
  <script>
    window.__NATIVE_SIDEBAR_CONFIG__ = {
      bootstrap: ${JSON.stringify(bootstrap)},
      executionEngine: "pi",
      codexEnabled: false,
      selectedSessionId: ${JSON.stringify(selectedSession.id)},
      selectedCwd: "/fixture/workspace",
    };
  </script>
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
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.AWP_9A_CHROMIUM || undefined,
    args: ["--no-sandbox"],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  page.on("pageerror", error => pageErrors.push({ message: error.message, stack: error.stack }));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("requestfailed", request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  await page.route("**/*", route => {
    const target = new URL(route.request().url());
    return target.origin === origin ? route.continue() : route.abort();
  });

  await page.goto(origin);
  try {
    await page.waitForFunction(() => Boolean(window.__FIXTURE_API__?.getSelectedSessionId()), undefined, { timeout: 10000 });
  } catch (error) {
    const body = await page.locator("body").innerText().catch(() => "<unavailable>");
    throw new Error(`${error.message}; fixture diagnostics=${JSON.stringify({ pageErrors, consoleErrors, failedRequests, body: body.slice(0, 1000) })}`);
  }
  const selectedRow = page.locator(`[data-pi-enh-session-id="${selectedSession.id}"]`);
  const runningRow = page.locator(`[data-pi-enh-session-id="${runningSession.id}"]`);
  const failedRow = page.locator(`[data-pi-enh-session-id="${failedSession.id}"]`);
  await Promise.all([selectedRow.waitFor(), runningRow.waitFor(), failedRow.waitFor()]);
  await page.waitForFunction(id => document.querySelector(`[data-pi-enh-session-id="${id}"]`)?.getAttribute("data-pi-title-highlight") === "true", runningSession.id);

  const runningTitleColor = await runningRow.locator(".pi-native-session-title").evaluate(node => getComputedStyle(node).color);
  const selectedTitleColor = await selectedRow.locator(".pi-native-session-title").evaluate(node => getComputedStyle(node).color);
  assert.equal(await selectedRow.getAttribute("aria-current"), "page", "selected comparison row must be selected");
  assert.equal(await runningRow.locator(".pi-running-session-indicator").count(), 1, "fixture row must render as running");
  assert.equal(runningTitleColor, selectedTitleColor, "running title must use the same computed color as selected title");

  await page.waitForFunction(id => document.querySelector(`[data-pi-enh-session-id="${id}"]`)?.getAttribute("data-pi-unseen-error") === "true", failedSession.id);
  const failurePaint = await failedRow.evaluate(row => {
    const style = getComputedStyle(row);
    return { backgroundColor: style.backgroundColor, boxShadow: style.boxShadow };
  });
  assert.notEqual(failurePaint.backgroundColor, "rgba(0, 0, 0, 0)", "unseen failure must paint a background");
  assert.match(failurePaint.boxShadow, /rgb\(153,\s*27,\s*27\)/, "unseen failure must paint the dark red rail edge");
  assert.match(failurePaint.boxShadow, /rgb\(248,\s*113,\s*113\)/, "unseen failure must paint the red rail center");
  const failureIsRedTint = await failedRow.evaluate(row => {
    const value = getComputedStyle(row).backgroundColor;
    const rgb = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (rgb) return Number(rgb[1]) > Number(rgb[2]) && Number(rgb[1]) > Number(rgb[3]);
    const srgb = value.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
    return Boolean(srgb && Number(srgb[1]) > Number(srgb[2]) && Number(srgb[1]) > Number(srgb[3]));
  });
  assert.equal(failureIsRedTint, true, `unseen failure background must be red-tinted: ${failurePaint.backgroundColor}`);

  await failedRow.click();
  await page.waitForFunction(id => document.querySelector(`[data-pi-enh-session-id="${id}"]`)?.getAttribute("data-pi-unseen-error") !== "true", failedSession.id);
  assert.deepEqual(await page.evaluate(() => window.__TEST_ACKNOWLEDGEMENTS__), [failedSession.id], "click must acknowledge the exact failed session");
  assert.equal(await failedRow.getAttribute("aria-current"), "page", "click must select the failed session while clearing its marker");
  assert.equal(await failedRow.getAttribute("data-pi-unseen-error"), null, "clearing must remove the error styling hook");
  const clearedPaint = await failedRow.evaluate(row => {
    const style = getComputedStyle(row);
    return { backgroundColor: style.backgroundColor, boxShadow: style.boxShadow };
  });
  assert.notEqual(clearedPaint.backgroundColor, failurePaint.backgroundColor, "click must clear the red-tinted background");
  assert.doesNotMatch(clearedPaint.boxShadow, /rgb\(153,\s*27,\s*27\)|rgb\(248,\s*113,\s*113\)/, "click must clear the red inset rail");
  assert.deepEqual(pageErrors, [], "fixture must not produce uncaught browser errors");

  console.log(JSON.stringify({
    status: "passed",
    test: "sidebar-running-error-markers",
    selectedTitleColor,
    runningTitleColor,
    failureBackground: failurePaint.backgroundColor,
    failureRail: failurePaint.boxShadow,
    clickAcknowledgedExactSession: true,
    clearedFailurePaint: clearedPaint,
    fixtureBoundary: "native React sidebar and extracted globals.css status rules; status source and acknowledgement persistence are controlled fixture hooks",
  }));
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
