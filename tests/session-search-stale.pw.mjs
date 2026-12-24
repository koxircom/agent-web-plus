// Session search must reconcile cached result rows with the current catalogue.
// This fixture is local-only and also supports --baseline/SOURCE_ROOT runs.
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require(process.env.COMPOSER_PLAYWRIGHT_MODULE || "playwright");
const sourceRoot = process.env.SOURCE_ROOT || process.env.SESSION_SEARCH_SOURCE_ROOT
  || fileURLToPath(new URL("..", import.meta.url));
const baseline = process.argv.includes("--baseline") || process.env.SESSION_SEARCH_BASELINE === "1";

const currentTitle = "更新CLIProxyAPI 管理配置";
const staleTitle = "sub2api生成cliproxy Gemini账";
const sessions = {
  title: { id: "title-hit", path: "/fixture/title-hit.jsonl", cwd: "/fixture", name: currentTitle, created: "2026-10-13T00:00:00.000Z", modified: "2026-10-14T00:00:00.000Z", messageCount: 2, firstMessage: currentTitle },
  remove: { id: "remove-hit", path: "/fixture/remove-hit.jsonl", cwd: "/fixture", name: "可移除的 CLIProxy 记录", created: "2026-10-13T00:00:00.000Z", modified: "2026-10-14T00:00:01.000Z", messageCount: 2, firstMessage: "可移除的 CLIProxy 记录" },
  delete: { id: "delete-hit", path: "/fixture/delete-hit.jsonl", cwd: "/fixture", name: "点击前删除的 CLIProxy 记录", created: "2026-10-13T00:00:00.000Z", modified: "2026-10-14T00:00:02.000Z", messageCount: 2, firstMessage: "点击前删除的 CLIProxy 记录" },
  valid: { id: "valid-hit", path: "/fixture/valid-hit.jsonl", cwd: "/fixture", name: "有效 CLIProxy 记录", created: "2026-10-13T00:00:00.000Z", modified: "2026-10-14T00:00:03.000Z", messageCount: 2, firstMessage: "有效 CLIProxy 记录" },
  recent: { id: "recent-hit", path: "/fixture/recent-hit.jsonl", cwd: "/fixture", projectRoot: "/fixture/worktree", name: "刚索引的 CLIProxy 记录", created: "2026-10-13T00:00:00.000Z", modified: "2026-10-14T00:00:04.000Z", messageCount: 2, firstMessage: "刚索引的 CLIProxy 记录" },
  freshTitle: { id: "title-hit", path: "/fixture/title-hit.jsonl", cwd: "/fixture", name: "API 更新后的 CLIProxy 标题", created: "2026-10-13T00:00:00.000Z", modified: "2026-10-15T00:00:00.000Z", messageCount: 2, firstMessage: "API 更新后的 CLIProxy 标题" },
  emptyPath: { id: "empty-path-hit", path: null, cwd: "/fixture", name: "路径暂缺的 CLIProxy 记录", created: "2026-10-13T00:00:00.000Z", modified: "2026-10-14T00:00:05.000Z", messageCount: 2, firstMessage: "路径暂缺的 CLIProxy 记录" },
  archived: { id: "archived-hit", path: "/fixture/archived-hit.jsonl", cwd: "/fixture", name: "归档 CLIProxy 记录", created: "2026-10-13T00:00:00.000Z", modified: "2026-10-14T00:00:06.000Z", messageCount: 2, firstMessage: "归档 CLIProxy 记录" },
  source: { id: "codex:11111111-1111-4111-8111-111111111111", path: "codex:11111111-1111-4111-8111-111111111111", cwd: "/fixture", name: "相同目录记录", created: "2026-10-13T00:00:00.000Z", modified: "2026-10-14T00:00:07.000Z", messageCount: 2, firstMessage: "相同目录记录" },
};
const connectionA = "cc_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionB = "cc_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const staleSession = { ...sessions.title, id: "stale-sub2api", name: staleTitle, firstMessage: staleTitle };
const staleResult = (session) => ({ session, blockIndex: 0, before: "", match: "clipro", after: " 配置" });
const resultFor = (name) => {
  if (name === "stale") return staleResult(staleSession);
  if (name === "source-a" || name === "source-b") return { ...staleResult(sessions.source), before: name === "source-a" ? "来源 A " : "来源 B " };
  return staleResult(sessions[name]);
};

let scenario = "stale-extra";
let searchCalls = 0;
let searchRequests = [];
let lookupCalls = [];
let missingIds = new Set();
let heldSearches = [];
let server;

function json(res, value, status = 200) {
  if (res.destroyed || res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "private, no-store");
  res.end(JSON.stringify(value));
}
function searchPayload(call, connectionId) {
  if (scenario === "catalog-lag") return { results: [resultFor("recent")], truncated: false };
  if (scenario === "fresh-title") return { results: [staleResult(sessions.freshTitle)], truncated: false };
  if (scenario === "path-empty") return { results: [resultFor("emptyPath")], truncated: false };
  if (scenario === "archive-hit") return { results: [resultFor("archived")], truncated: false };
  if (scenario === "source-switch") return { results: [resultFor(connectionId === connectionB ? "source-b" : "source-a")], truncated: false };
  if (scenario === "catalog-removal" && call > 1) return { results: [resultFor("title")], truncated: false };
  if (scenario === "catalog-removal") return { results: [resultFor("remove"), resultFor("title")], truncated: false };
  if (scenario === "delayed-old" && call > 1) return { results: [resultFor("title")], truncated: false };
  if (scenario === "delete-between") return { results: [resultFor("delete")], truncated: false };
  if (scenario === "valid-click") return { results: [resultFor("valid")], truncated: false };
  return { results: [resultFor("stale"), { ...resultFor("title"), session: { ...sessions.title, name: "旧缓存标题" } }], truncated: false };
}
function resetScenario(name) {
  scenario = name;
  searchCalls = 0;
  searchRequests = [];
  lookupCalls = [];
  missingIds = new Set();
  heldSearches = [];
}

const bundle = await build({
  stdin: { resolveDir: sourceRoot, loader: "tsx", contents: `
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { I18nProvider } from "./hooks/useI18n";
    import { SessionSearch } from "./components/SessionSearch";
    import { reconcileSessionSearchResults } from "./lib/session-search-order";
    import { initSidebarDecorations } from "./lib/sidebar-decorations-store";
    const fixture = window.__SESSION_SEARCH_FIXTURE__;
    if (fixture.archivedIds?.length) { try { localStorage.setItem("pi-enh-session-archived", JSON.stringify(fixture.archivedIds.map((id) => ({ id, archivedAt: Date.now() })))); } catch {} }
    initSidebarDecorations({ initialPinArchive: { pinnedSessionIds: [], archivedSessionIds: fixture.archivedIds ?? [] } });
    window.__SESSION_SEARCH_RECONCILE__ = reconcileSessionSearchResults;
    const rows = fixture.rows;
    function App() {
      const [catalog, setCatalog] = useState(fixture.catalog);
      const engine = fixture.engine ?? "pi";
      const [connectionId, setConnectionId] = useState(fixture.connectionId ?? null);
      const [selected, setSelected] = useState("");
      const [navigations, setNavigations] = useState(0);
      const [unavailable, setUnavailable] = useState([]);
      const removeCatalogRow = async () => { await fetch("/fixture/catalog-remove"); setCatalog((items) => items.filter((item) => item.id !== rows.removeId)); };
      const deleteBeforeClick = async () => { await fetch("/fixture/delete-before-click"); };
      const switchSource = () => { setCatalog(fixture.nextCatalog); setConnectionId(fixture.nextConnectionId); };
      return <I18nProvider><div>
        <button id="catalog-remove" type="button" onClick={removeCatalogRow}>catalog remove</button>
        <button id="delete-before-click" type="button" onClick={deleteBeforeClick}>delete before click</button>
        {fixture.nextConnectionId && <button id="source-switch" type="button" onClick={switchSource}>switch source</button>}
        <output id="selected" data-value={selected}>{selected}</output>
        <output id="navigations" data-count={navigations}>{navigations}</output>
        <output id="unavailable" data-ids={unavailable.join(",")}>{unavailable.join(",")}</output>
        <SessionSearch executionEngine={engine} connectionId={connectionId} open={true} query="clipro" sessions={catalog} selectedSessionId={selected}
          onUnavailableSession={(id) => setUnavailable((items) => [...items, id])}
          onSelectSession={(session) => { setSelected(session.id); setNavigations((count) => count + 1); }}>
          <div id="search-child" />
        </SessionSearch>
      </div></I18nProvider>;
    }
    createRoot(document.getElementById("root")).render(<App />);
  `}, bundle: true, format: "iife", write: false, alias: { "@": sourceRoot }, define: { "process.env.NODE_ENV": '"development"' },
});

server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/bundle.js") { res.setHeader("content-type", "text/javascript"); res.end(bundle.outputFiles[0].text); return; }
  if (url.pathname === "/fixture/catalog-remove") { json(res, { ok: true }); return; }
  if (url.pathname === "/fixture/delete-before-click") { missingIds.add("delete-hit"); json(res, { ok: true }); return; }
  if (url.pathname === "/fixture/release") { for (const pending of heldSearches.splice(0)) json(pending.res, pending.data); json(res, { ok: true }); return; }
  if (url.pathname === "/api/sessions/search") {
    searchCalls += 1;
    const request = { engine: url.searchParams.get("engine"), connectionId: url.searchParams.get("connectionId") };
    searchRequests.push(request);
    const data = searchPayload(searchCalls, request.connectionId);
    if ((scenario === "delayed-old" && searchCalls === 1)
        || (scenario === "source-switch" && request.connectionId === connectionB)) {
      heldSearches.push({ res, data }); return;
    }
    json(res, data); return;
  }
  if (url.pathname.startsWith("/api/sessions/") && url.searchParams.get("lookup") === "1") {
    const id = decodeURIComponent(url.pathname.split("/").at(-1));
    lookupCalls.push(id);
    if (missingIds.has(id)) { json(res, { error: "Session not found" }, 404); return; }
    json(res, { sessionId: id, exists: true }); return;
  }
  if (url.pathname.startsWith("/api/sessions/")) { json(res, { error: "Session not found" }, 404); return; }
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end('<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});

function catalogFor(name) {
  if (name === "catalog-removal" || name === "delayed-old") return [sessions.remove, sessions.title];
  if (name === "delete-between") return [sessions.delete];
  if (name === "valid-click") return [sessions.valid];
  if (name === "archive-hit") return [sessions.archived];
  if (name === "source-switch") return [sessions.source];
  return [sessions.title];
}
function fixtureFor(name) {
  return {
    rows: { removeId: "remove-hit" },
    catalog: catalogFor(name),
    ...(name === "archive-hit" ? { archivedIds: [sessions.archived.id] } : {}),
    ...(name === "source-switch" ? {
      engine: "codex", connectionId: connectionA, nextConnectionId: connectionB, nextCatalog: [sessions.source],
    } : {}),
  };
}
async function waitFor(page, predicate, message) { await page.waitForFunction(predicate, null, message); }

async function runScenario(browser, origin, name) {
  resetScenario(name);
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 980, height: 820 } });
  await context.addInitScript((fixture) => {
    window.__SESSION_SEARCH_FIXTURE__ = fixture;
    window.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__ = () => ({ enabled: true, ready: true, blocked: false, generation: 1, ids: fixture.archivedIds ?? [] });
  }, fixtureFor(name));
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  if (name === "delayed-old") {
    await page.locator('#catalog-remove').waitFor();
    await assertEventually(() => searchCalls === 1);
  } else await page.locator('button[data-search-session-id]').first().waitFor({ state: "visible", timeout: 5000 });
  const ids = () => page.locator('button[data-search-session-id]').evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-search-session-id")));
  if (name === "stale-extra" && !baseline) {
    const cases = await page.evaluate(() => {
      const reconcile = window.__SESSION_SEARCH_RECONCILE__;
      const pi = (id, path, name, extra = {}) => ({ id, path, cwd: "/work/shared", projectRoot: "/work/shared", modified: "2026-10-14T00:00:00.000Z", name, ...extra });
      const result = (session) => ({ session, blockIndex: 0, before: "", match: "cli", after: "" });
      const current = pi("current", "/sessions/current.jsonl", "当前标题");
      const catalog = new Map([[current.id, current]]);
      const conflict = reconcile([result(pi("stale", current.path, "旧结果"))], catalog, { preferCatalogIfNotOlder: true });
      const recent = reconcile([result(pi("recent", "/sessions/recent.jsonl", "新会话", { cwd: current.cwd, projectRoot: current.projectRoot }))], catalog, { preferCatalogIfNotOlder: true });
      const missingPath = reconcile([result(pi("no-path", null, "路径暂缺"))], catalog, { preferCatalogIfNotOlder: true });
      const archived = reconcile([{ ...result(current), isArchived: true }], catalog, { preferCatalogIfNotOlder: true });
      const connectionOne = "codex:cc_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:11111111-1111-4111-8111-111111111111";
      const connectionTwo = "codex:cc_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:11111111-1111-4111-8111-111111111111";
      const connectionCatalog = new Map([[connectionOne, pi(connectionOne, "/shared/path", "连接 A 标题")]]);
      const crossConnection = reconcile([result(pi(connectionTwo, "/shared/path", "连接 B 标题"))], connectionCatalog, { preferCatalogIfNotOlder: true });
      const staleTitle = reconcile([result(pi(current.id, current.path, "旧标题"))], catalog, { preferCatalogIfNotOlder: true });
      const newerSearchTitle = reconcile([result(pi(current.id, current.path, "新标题", { modified: "2026-10-15T00:00:00.000Z" }))], catalog, { preferCatalogIfNotOlder: true });
      return {
        conflict: conflict.map((item) => item.session.id),
        recent: recent.map((item) => item.session.id),
        missingPath: missingPath.map((item) => item.session.id),
        archived: archived.map((item) => [item.session.id, item.isArchived]),
        crossConnection: crossConnection.map((item) => item.session.name),
        currentTitle: staleTitle[0]?.session.name,
        newerSearchTitle: newerSearchTitle[0]?.session.name,
      };
    });
    assert.deepEqual(cases.conflict, [], "same-source, same-file path under a different ID is stale");
    assert.deepEqual(cases.recent, ["recent"], "an incomplete catalog must not hide a unique new result in the same project");
    assert.deepEqual(cases.missingPath, ["no-path"], "a missing path cannot establish an identity conflict");
    assert.deepEqual(cases.archived, [["current", true]], "archive annotation survives catalog reconciliation");
    assert.deepEqual(cases.crossConnection, ["连接 B 标题"], "a path from another Codex connection cannot replace or hide this result");
    assert.equal(cases.currentTitle, "当前标题", "catalog wins when its modified time is equal to the search row");
    assert.equal(cases.newerSearchTitle, "新标题", "a demonstrably newer search row remains authoritative");
  }
  if (name === "stale-extra") {
    const currentIds = await ids();
    assert.deepEqual(currentIds, baseline ? ["stale-sub2api", "title-hit"] : ["title-hit"]);
    if (!baseline) assert.match(await page.locator('[data-search-session-id="title-hit"]').innerText(), /更新CLIProxyAPI 管理配置/);
  } else if (name === "catalog-removal") {
    assert.deepEqual(await ids(), ["remove-hit", "title-hit"]);
    await page.locator("#catalog-remove").click();
    if (!baseline) { await waitFor(page, () => document.querySelectorAll('button[data-search-session-id]').length === 1); assert.equal(searchCalls, 2); }
    else { assert.equal(searchCalls, 1); }
    assert.deepEqual(await ids(), baseline ? ["remove-hit", "title-hit"] : ["title-hit"]);
  } else if (name === "delete-between") {
    await page.locator("#delete-before-click").click();
    await page.locator('[data-search-session-id="delete-hit"]').click();
    if (baseline) { assert.equal(await page.locator("#navigations").getAttribute("data-count"), "1"); assert.deepEqual(lookupCalls, []); }
    else { await waitFor(page, () => document.querySelector("#unavailable")?.getAttribute("data-ids") === "delete-hit"); assert.equal(await page.locator("#navigations").getAttribute("data-count"), "0"); assert.deepEqual(lookupCalls, ["delete-hit"]); assert.equal(await page.locator("#unavailable").getAttribute("data-ids"), "delete-hit"); assert.ok(await page.locator('[role="status"]').count() > 0, "search remains open after a missing lookup"); }
  } else if (name === "valid-click") {
    await page.locator('[data-search-session-id="valid-hit"]').click();
    await waitFor(page, () => document.querySelector("#navigations")?.getAttribute("data-count") === "1");
    assert.equal(await page.locator("#selected").getAttribute("data-value"), "valid-hit");
    assert.deepEqual(lookupCalls, baseline ? [] : ["valid-hit"]);
  } else if (name === "delayed-old") {
    assert.equal(searchCalls, 1);
    await page.locator("#catalog-remove").click();
    if (!baseline) { await assertEventually(() => searchCalls >= 2); await page.locator('[data-search-session-id="title-hit"]').waitFor({ state: "visible" }); }
    await fetch(`${origin}/fixture/release`);
    await page.waitForTimeout(180);
    assert.deepEqual(await ids(), baseline ? ["stale-sub2api", "title-hit"] : ["title-hit"]);
  } else if (name === "catalog-lag") {
    assert.deepEqual(await ids(), ["recent-hit"], "a unique result missing from an incomplete catalog remains searchable");
  } else if (name === "fresh-title") {
    assert.match(await page.locator('[data-search-session-id="title-hit"]').innerText(), /API 更新后的 CLIProxy 标题/, "a newer search row must override an older catalog title");
  } else if (name === "path-empty") {
    assert.deepEqual(await ids(), ["empty-path-hit"], "a result without a path is not dropped by path reconciliation");
  } else if (name === "archive-hit") {
    assert.deepEqual(await ids(), ["archived-hit"]);
    assert.equal(await page.locator('[data-search-session-id="archived-hit"]').getAttribute("data-search-archived"), "true");
  } else if (name === "source-switch") {
    assert.match(await page.locator('[data-search-session-id="codex:11111111-1111-4111-8111-111111111111"]').innerText(), /来源 A/);
    await page.locator("#source-switch").click();
    await assertEventually(() => searchCalls === 2);
    assert.equal(heldSearches.length, 1, "the second connection response is held to inspect stale rows");
    assert.deepEqual(await ids(), [], "rows from the previous source are hidden while the new source is loading");
    await fetch(`${origin}/fixture/release`);
    await page.waitForFunction(() => document.querySelector('[data-search-session-id="codex:11111111-1111-4111-8111-111111111111"]')?.innerText.includes("来源 B"));
    assert.deepEqual(await ids(), ["codex:11111111-1111-4111-8111-111111111111"]);
    assert.deepEqual(searchRequests.map(({ connectionId }) => connectionId), [connectionA, connectionB]);
  }
  assert.deepEqual(errors, [], `${name}: page errors`);
  const visibleIds = await ids();
  await context.close();
  return { name, baseline, searchCalls, searchRequests: [...searchRequests], lookupCalls: [...lookupCalls], visibleIds };
}

let browser;
async function assertEventually(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "expected server request did not arrive");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, ...(process.env.COMPOSER_CHROMIUM_PATH ? { executablePath: process.env.COMPOSER_CHROMIUM_PATH } : {}) });
  const results = [];
  for (const name of ["stale-extra", "catalog-lag", "fresh-title", "path-empty", "archive-hit", "catalog-removal", "delete-between", "valid-click", "delayed-old", "source-switch"]) results.push(await runScenario(browser, origin, name));
  console.log(JSON.stringify({ status: "passed", baseline, sourceRoot, scenarios: results }, null, 2));
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
