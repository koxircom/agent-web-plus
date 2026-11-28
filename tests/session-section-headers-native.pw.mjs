// Isolated native React sidebar fixture with synthetic sessions and mock APIs.
// It does not load user sessions or write to a server.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const module02 = fs.readFileSync(new URL("../enhancements/modules/02-plugin-registry-and-settings-schema.js", import.meta.url), "utf8");

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing ${name}`);
  const open = source.indexOf("{", start);
  let depth = 0;
  let quote = "";
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = open; i < source.length; i += 1) {
    const char = source[i], next = source[i + 1];
    if (lineComment) { if (char === "\n") lineComment = false; continue; }
    if (blockComment) { if (char === "*" && next === "/") { blockComment = false; i += 1; } continue; }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "/" && next === "/") { lineComment = true; i += 1; continue; }
    if (char === "/" && next === "*") { blockComment = true; i += 1; continue; }
    if (char === "'" || char === '"' || char === "`") { quote = char; continue; }
    if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`unterminated function ${name}`);
}

const legacyFunctions = ["removeSessionSectionHeaders", "applySessionSectionHeaderStyle", "syncSessionSectionHeaders"]
  .map((name) => extractFunction(module02, name)).join("\n");
const sessionSectionLayoutFunction = extractFunction(module02, "getSessionSectionLayout");
const sectionToggleStart = module02.indexOf('} else if (id === "session-section-headers") {');
const sectionToggleEnd = module02.indexOf('} else if (id === "session-model-label") {', sectionToggleStart);
assert.ok(sectionToggleStart >= 0 && sectionToggleEnd > sectionToggleStart);
const sectionToggle = module02.slice(sectionToggleStart, sectionToggleEnd);
assert.match(sectionToggle, /removeSessionSectionHeaders\(\)/);
assert.match(sectionToggle, /__PI_ENH_RERENDER_SESSIONS__/);
assert.match(sectionToggle, /requestSessionListRefresh\(\)/);

function session(id, minute, cwd = "/workspace/work") {
  const stamp = `2026-11-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
  return { id, path: `/workspace/work/fixture/${id}.jsonl`, cwd, name: id, created: stamp, modified: stamp, messageCount: 2, firstMessage: id };
}

const sessions = [session("master", 59), session("a1", 58), session("a2", 57), session("a3", 56),
  ...Array.from({ length: 60 }, (_, index) => session(`recent-${String(index).padStart(2, "0")}`, 55 - Math.floor(index / 2)))];
const workgroups = { A: {
  groupId: "A", groupCode: "A", masterSessionId: "master", masterTagId: "t0", rootTagId: "t0", nextWorkerIndex: 4,
  workers: ["a1", "a2", "a3"].map((sessionId, index) => ({ sessionId, tagId: `t${index + 1}`, workerIndex: index + 1 })),
} };
const tagDefinitions = [{ id: "t0", name: "主控 A", color: "#a855f7" },
  ...[1, 2, 3].map((index) => ({ id: `t${index}`, name: `被控 A${index}`, color: "#3b82f6" }))];
const tagMappings = { master: ["t0"], a1: ["t1"], a2: ["t2"], a3: ["t3"] };
const state = { sessionTagsDefinitions: tagDefinitions, sessionTagMappings: tagMappings, sessionColors: {}, enhancementSettingsByClient: {}, workgroups };
const data = { sessions, sessionListVersion: 1, runningSessionIds: [], completionNotificationSuppressedSessionIds: [] };
const bootstrap = { ...data, renderedAt: Date.now(), decorations: { ok: true, revision: 1, state } };

const componentSource = `
import React from "react";
import { createRoot } from "react-dom/client";
import { SessionSidebar } from "./components/SessionSidebar";
import { I18nProvider } from "./hooks/useI18n";

const bootstrap = ${JSON.stringify(bootstrap)};
const testState = { pinnedIds: new Set(["master"]), headersEnabled: true, pinArchiveEnabled: true };
const rowHeight = (id) => 54 + ((bootstrap.decorations.state.sessionTagMappings[id] || []).length ? 18 : 0);
function sectionLayout(groups) {
  let pinnedCount = 0;
  if (testState.headersEnabled && testState.pinArchiveEnabled) {
    while (pinnedCount < groups.length && testState.pinnedIds.has(groups[pinnedCount]?.root?.id)) pinnedCount += 1;
  }
  let top = pinnedCount > 0 ? 28 : 0;
  const itemTops = [top];
  let recentsTop = null;
  groups.forEach((group, index) => {
    top += rowHeight(group.root.id);
    for (const child of group.visibleWorkgroupChildren || []) top += rowHeight(child.root.id);
    if (pinnedCount > 0 && index === pinnedCount - 1 && pinnedCount < groups.length) {
      recentsTop = top;
      top += 34;
    }
    itemTops.push(top);
  });
  return { pinnedCount, pinnedHeaderHeight: 28, recentsTop, recentsHeaderHeight: 34, itemTops };
}
const SESSION_PINNED_HEADER_HEIGHT = 28;
const SESSION_RECENTS_HEADER_HEIGHT = 34;
function ensureSessionLayoutSnapshot(groups) {
  const layout = sectionLayout(groups);
  return { ...layout, recentsHeaderTop: layout.recentsTop };
}
${sessionSectionLayoutFunction}

window.__PI_ENH_GET_SESSION_TAGS__ = (id) => (bootstrap.decorations.state.sessionTagMappings[id] || [])
  .map((tagId) => bootstrap.decorations.state.sessionTagsDefinitions.find((tag) => tag.id === tagId)).filter(Boolean);
window.__PI_ENH_GET_SESSION_ITEM_HEIGHT__ = rowHeight;
window.__PI_ENH_PROCESS_SESSION_GROUPS__ = (groups) => [...groups].sort((a, b) =>
  Number(testState.pinnedIds.has(b.root?.id || b.id)) - Number(testState.pinnedIds.has(a.root?.id || a.id)));
window.__PI_ENH_GET_SESSION_SECTION_LAYOUT__ = getSessionSectionLayout;
window.__PI_ENH_GET_SESSION_ITEM_TOP__ = (index, groups) => sectionLayout(groups).itemTops[index] ?? sectionLayout(groups).itemTops.at(-1);
window.__PI_ENH_IS_PLUGIN_ENABLED__ = (id) => id === "session-pin-archive" ? testState.pinArchiveEnabled
  : id === "session-section-headers" ? testState.headersEnabled : true;
window.__PI_SECTION_TEST_STATE__ = testState;
window.__PI_SECTION_TEST_GROUPS__ = () => window.__PI_ENH_GET_SESSION_GROUPS__?.() || [];
window.__PI_SECTION_TEST_LAYOUT__ = (groups) => sectionLayout(groups);

createRoot(document.getElementById("root")).render(<I18nProvider><div style={{ height: "800px", width: "340px", display: "flex" }}>
  <SessionSidebar executionEngine={new URLSearchParams(location.search).get("engine") || "pi"}
    bootstrap={bootstrap} initialCwd="/workspace/work" initialSessionId="master" selectedSessionId="master"
    onSelectSession={() => {}} onNewSession={() => {}} />
</div></I18nProvider>);
`;

const bundle = await esbuild.build({
  stdin: { resolveDir: root, loader: "tsx", contents: componentSource },
  bundle: true, write: false, format: "iife", alias: { "@": root }, loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});

const requests = [];
const server = http.createServer((request, response) => {
  requests.push({ method: request.method, path: request.url });
  response.setHeader("content-type", request.url === "/bundle.js" ? "application/javascript" : "application/json");
  if (request.url === "/bundle.js") return response.end(bundle.outputFiles[0].text);
  if (request.url.startsWith("/api/enhancement-state")) return response.end(JSON.stringify({ ok: true, revision: 1, state }));
  if (request.url.startsWith("/api/")) return response.end(JSON.stringify({ ...data, isGit: false, entries: [], files: [], home: "/workspace/work" }));
  response.setHeader("content-type", "text/html");
  response.end(`<!doctype html><html><head><style>*{box-sizing:border-box}#root>div>div{width:100%}body{margin:0;font-family:system-ui;background:#222;color:#ccc}:root{--text:#ccc;--bg-panel:#222;--bg:#222;--text-muted:#aaa;--text-dim:#888;--bg-selected:#333;--border:#444;--font-sans:system-ui}.pi-native-session-row{border-bottom:1px solid #444}</style><script>window.process={env:{NODE_ENV:"production"}}</script></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);
});

let browser;
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || process.env.CHROMIUM_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
  const results = [];

  for (const engine of ["pi", "codex"]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}?engine=${engine}`);
    const rootList = page.locator("[data-pi-native-session-list-root='true']");
    await rootList.waitFor();
    await page.waitForFunction(() => typeof window.__PI_ENH_GET_SESSION_GROUPS__ === "function"
      && document.querySelectorAll('[data-pi-enh-section="pinned"]').length === 1
      && document.querySelectorAll('[data-pi-enh-section="recents"]').length === 1);

    const initial = await page.evaluate(() => {
      const groups = window.__PI_SECTION_TEST_GROUPS__();
      const layout = window.__PI_SECTION_TEST_LAYOUT__(groups);
      const list = document.querySelector("[data-pi-native-session-list-root='true']");
      const pinned = list.querySelector('[data-pi-enh-section="pinned"]');
      const recents = list.querySelector('[data-pi-enh-section="recents"]');
      const row = list.querySelector('[data-pi-enh-session-id="master"]');
      return {
        groups: groups.map((group) => group.root.id), layout,
        pinnedTop: Number.parseFloat(pinned.style.top), pinnedFallback: pinned.getAttribute("data-pi-enh-fallback"),
        recentsTop: Number.parseFloat(recents.style.top), recentsFallback: recents.getAttribute("data-pi-enh-fallback"),
        rowTop: Number.parseFloat(row.parentElement.style.top),
        roleTagCount: row.querySelectorAll("[data-pi-native-workgroup-role]").length,
        childRows: list.querySelectorAll('[data-pi-workgroup-children="master"] [data-pi-enh-session-id]').length,
      };
    });
    assert.equal(initial.groups[0], "master");
    assert.equal(initial.layout.pinnedCount, 1);
    assert.equal(initial.pinnedTop, 0);
    assert.equal(initial.pinnedFallback, null, "native Pinned title is a React node");
    assert.equal(initial.recentsTop, initial.layout.recentsTop);
    assert.equal(initial.recentsFallback, null, "native Recents title is a React node");
    assert.equal(initial.rowTop, initial.layout.itemTops[0]);
    assert.equal(initial.roleTagCount, 1);
    assert.equal(initial.childRows, 3, "tagged workgroup children remain under their pinned root");

    await page.evaluate(() => {
      const state = window.__PI_SECTION_TEST_STATE__;
      state.pinnedIds = new Set();
      window.__PI_ENH_RERENDER_SESSIONS__();
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-pi-enh-section="pinned"]').length === 0
      && document.querySelectorAll('[data-pi-enh-section="recents"]').length === 0);

    const allIds = await page.evaluate(() => window.__PI_SECTION_TEST_GROUPS__().map((group) => group.root.id));
    await page.evaluate((ids) => {
      window.__PI_SECTION_TEST_STATE__.pinnedIds = new Set(ids);
      window.__PI_ENH_RERENDER_SESSIONS__();
    }, allIds);
    await page.waitForFunction(() => document.querySelectorAll('[data-pi-enh-section="pinned"]').length === 1
      && document.querySelectorAll('[data-pi-enh-section="recents"]').length === 0);

    await page.evaluate(() => {
      window.__PI_SECTION_TEST_STATE__.headersEnabled = false;
      window.__PI_ENH_RERENDER_SESSIONS__();
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-pi-enh-section]').length === 0);
    const disabledTop = await page.locator('[data-pi-enh-session-id="master"]').evaluate((row) => Number.parseFloat(row.parentElement.style.top));
    assert.equal(disabledTop, 0, "turning off section headers removes the reserved header height");

    await page.evaluate(() => {
      window.__PI_SECTION_TEST_STATE__.headersEnabled = true;
      window.__PI_SECTION_TEST_STATE__.pinnedIds = new Set(["master"]);
      window.__PI_ENH_RERENDER_SESSIONS__();
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-pi-enh-section="pinned"]').length === 1
      && document.querySelectorAll('[data-pi-enh-section="recents"]').length === 1);

    await page.evaluate(() => {
      const scroll = document.querySelector('[data-pi-native-session-scroll="true"]');
      const groups = window.__PI_SECTION_TEST_GROUPS__();
      const layout = window.__PI_SECTION_TEST_LAYOUT__(groups);
      scroll.scrollTop = layout.itemTops[35] + 1;
      scroll.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelector('[data-pi-enh-session-id="recent-35"]') !== null);
    const virtualCheck = await page.evaluate(() => ({
      pinnedHeaderCount: document.querySelectorAll('[data-pi-native-session-list-root="true"] [data-pi-enh-section="pinned"]').length,
      recentsHeaderCount: document.querySelectorAll('[data-pi-native-session-list-root="true"] [data-pi-enh-section="recents"]').length,
      rowCount: document.querySelectorAll('[data-pi-native-session-list-root="true"] [data-pi-enh-session-id]').length,
    }));
    assert.equal(virtualCheck.pinnedHeaderCount, 1, "section labels stay mounted outside the virtual row window");
    assert.equal(virtualCheck.recentsHeaderCount, 1);
    assert.ok(virtualCheck.rowCount < 30, "the native list remains virtualized");

    await page.addScriptTag({ content: `
      let isDisposed = false;
      let latestKnownSessionGroups = window.__PI_SECTION_TEST_GROUPS__();
      const SESSION_PINNED_HEADER_HEIGHT = 28;
      const SESSION_RECENTS_HEADER_HEIGHT = 34;
      const isPluginEnabled = (id) => window.__PI_SECTION_TEST_STATE__[id === "session-pin-archive" ? "pinArchiveEnabled" : "headersEnabled"];
      const withMutationGuard = (callback) => callback();
      const getSessionSectionLayout = (groups) => window.__PI_ENH_GET_SESSION_SECTION_LAYOUT__(groups);
      const getPinnedSessionCount = (groups) => getSessionSectionLayout(groups).pinnedCount;
      const resolveVirtualContainerSessionGroups = (entries) => {
        const groups = window.__PI_SECTION_TEST_GROUPS__();
        const ids = new Set(groups.map((group) => group.root.id));
        return entries.every((entry) => ids.has(entry.sid)) ? { groups, indices: new Map(groups.map((group, index) => [group.root.id, index])) } : null;
      };
      ${legacyFunctions}
      window.__PI_ENH_SYNC_SESSION_SECTION_HEADERS__ = syncSessionSectionHeaders;
      window.__PI_ENH_REMOVE_SESSION_SECTION_HEADERS__ = removeSessionSectionHeaders;
    ` });

    const beforeSync = await rootList.locator(":scope > *").count();
    await page.evaluate(() => window.__PI_ENH_SYNC_SESSION_SECTION_HEADERS__());
    assert.equal(await rootList.locator('[data-pi-enh-fallback="true"]').count(), 0, "legacy synchronizer must leave the native React subtree alone");
    assert.equal(await rootList.locator(":scope > *").count(), beforeSync, "native list children are unchanged by legacy sync");

    await page.evaluate(() => {
      const legacy = document.createElement("div");
      legacy.id = "legacy-session-list";
      legacy.style.position = "relative";
      const wrapper = document.createElement("div");
      wrapper.style.position = "absolute";
      const row = document.createElement("div");
      row.className = "pi-enh-session-row-host";
      row.setAttribute("data-pi-enh-session-id", "master");
      wrapper.appendChild(row);
      legacy.appendChild(wrapper);
      document.body.appendChild(legacy);
      window.__PI_ENH_SYNC_SESSION_SECTION_HEADERS__();
    });
    const legacyList = page.locator("#legacy-session-list");
    assert.equal(await legacyList.locator('[data-pi-enh-section="pinned"][data-pi-enh-fallback="true"]').count(), 1);
    assert.equal(await legacyList.locator('[data-pi-enh-section="recents"][data-pi-enh-fallback="true"]').count(), 1);

    await page.evaluate(() => {
      window.__PI_SECTION_TEST_STATE__.headersEnabled = false;
      window.__PI_ENH_REMOVE_SESSION_SECTION_HEADERS__();
      window.__PI_ENH_SYNC_SESSION_SECTION_HEADERS__();
    });
    assert.equal(await legacyList.locator(".pi-enh-session-section-header").count(), 0, "legacy fallback still clears when disabled");
    assert.deepEqual(errors, []);
    results.push({ engine, initialRecentsTop: initial.recentsTop, virtualRowsMounted: virtualCheck.rowCount, legacyFallback: true });
    await context.close();
  }

  assert.equal(requests.filter((request) => !["GET", "HEAD"].includes(request.method)).length, 0, "fixture must not write server data");
  console.log(JSON.stringify({ status: "passed", scope: "synthetic native React component and legacy DOM compatibility", results }));
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
