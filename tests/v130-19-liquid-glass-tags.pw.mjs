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
const { compileSettingsCss } = require("./native-settings-css.cjs");

const root = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = process.env.AWP_SCREENSHOT_DIR || "";

test("v1.30.19 renders restrained Liquid Glass tag pills across sidebar, filter bar, settings panel, dark and light themes", async () => {
  const clientLines = [
    'import React, { useState } from "react";',
    'import { createRoot } from "react-dom/client";',
    'import { I18nProvider } from "./hooks/useI18n";',
    'import { SessionSidebar } from "./components/SessionSidebar";',
    'import { SessionSearchTagFilter } from "./components/SessionSearch";',
    'import { TagsSettingsPanel } from "./components/settings/TagsSettingsPanel";',
    'const NOW = Date.parse("2026-12-06T06:00:00Z");',
    "const TAG_DEFS = [",
    '  { id: "tag-pi", name: "Pi未完成", color: "#facc15" },',
    '  { id: "tag-order", name: "订单", color: "#fb923c" },',
    '  { id: "tag-think", name: "思考", color: "#38bdf8" },',
    '  { id: "tag-verify", name: "已验收", color: "#34d399" },',
    '  { id: "tag-urgent", name: "紧急", color: "#fb7185" },',
    "];",
    "const TAG_MAPPINGS = {",
    '  "s-1": ["tag-pi"],',
    '  "s-2": ["tag-order"],',
    '  "s-3": ["tag-pi"],',
    '  "s-4": ["tag-think"],',
    '  "s-5": ["tag-verify", "tag-think", "tag-urgent"],',
    "};",
    'let activeFilterId = "tag-think";',
    'localStorage.setItem("pi-enh-session-tags-definitions-v1", JSON.stringify(TAG_DEFS));',
    'localStorage.setItem("pi-enh-session-tags-mapping-v1", JSON.stringify(TAG_MAPPINGS));',
    "window.__PI_ENH_IS_PLUGIN_ENABLED__ = () => true;",
    "window.__PI_ENH_GET_SEARCH_TAG_FILTER__ = () => ({",
    "  enabled: true,",
    "  activeTagId: activeFilterId,",
    '  tags: TAG_DEFS.map((t) => ({ ...t, bg: "rgba(56, 189, 248, 0.16)", border: "rgba(56, 189, 248, 0.35)" })), ',
    "  mappings: TAG_MAPPINGS,",
    "});",
    "window.__PI_ENH_SET_SEARCH_TAG_FILTER__ = (id) => {",
    "  activeFilterId = id;",
    '  window.dispatchEvent(new Event("pi:session-tag-filter-change"));',
    "};",
    "const SESSIONS = [",
    '  { id: "s-1", path: "/tmp/s1.jsonl", cwd: "/workspace/work", name: "WireGuard代理分流与出海网络配置优化", modified: new Date(NOW - 10 * 86400e3).toISOString(), created: new Date(NOW - 20 * 86400e3).toISOString(), messageCount: 3310, firstMessage: "WireGuard", pinned: true, nativeMetadata: { pinningSupported: true, model: "gpt-6.1-sol · xhigh" } },',
    '  { id: "s-2", path: "/tmp/s2.jsonl", cwd: "/workspace/work", name: "雪车配件询价表匹配供应商价格与历史报价", modified: new Date(NOW - 25 * 86400e3).toISOString(), created: new Date(NOW - 30 * 86400e3).toISOString(), messageCount: 373, firstMessage: "雪车配件", pinned: true, nativeMetadata: { pinningSupported: true, model: "gpt-6.1-sol · xhigh" } },',
    '  { id: "s-3", path: "/tmp/s3.jsonl", cwd: "/workspace/work", name: "agent会话归档误唤醒与移动端交互优化", modified: new Date(NOW - 25 * 86400e3).toISOString(), created: new Date(NOW - 35 * 86400e3).toISOString(), messageCount: 4503, firstMessage: "归档优化", pinned: true, nativeMetadata: { pinningSupported: true, model: "gpt-6.1-sol · high" } },',
    '  { id: "s-4", path: "/tmp/s4.jsonl", cwd: "/workspace/work", name: "验收测试的思考", modified: new Date(NOW - 28 * 86400e3).toISOString(), created: new Date(NOW - 36 * 86400e3).toISOString(), messageCount: 385, firstMessage: "思考", pinned: true, nativeMetadata: { pinningSupported: true, model: "gemini-3.8-flash-high" } },',
    '  { id: "s-5", path: "/tmp/s5.jsonl", cwd: "/workspace/work", name: "多标签收敛测试（含 +1 液态玻璃胶囊）", modified: new Date(NOW - 29 * 86400e3).toISOString(), created: new Date(NOW - 38 * 86400e3).toISOString(), messageCount: 128, firstMessage: "多标签", pinned: true, nativeMetadata: { pinningSupported: true, model: "gemini-3.8-flash-high" } },',
    "];",
    "const BOOTSTRAP = {",
    "  renderedAt: NOW,",
    "  sessions: SESSIONS,",
    "  sessionListVersion: 1,",
    "  runningSessionIds: [],",
    "  completionNotificationSuppressedSessionIds: [],",
    "  decorations: { ok: true, revision: 1, state: { sessionTagsDefinitions: TAG_DEFS, sessionTagMappings: TAG_MAPPINGS, sessionColors: {}, enhancementSettingsByClient: {} }, storageVersion: 1 },",
    "};",
    "function FixtureApp() {",
    '  const [selectedId, setSelectedId] = useState("s-1");',
    "  const params = new URLSearchParams(window.location.search);",
    '  const view = params.get("view") || "sidebar";',
    "  return (",
    '    <div className="ag-app-shell" style={{ minHeight: "100dvh", display: "flex", background: "var(--ag-shell-bg, var(--bg-panel))", color: "var(--text)" }}>',
    '      {view === "settings" ? (',
    '        <div style={{ width: 680, padding: 24, margin: "0 auto", background: "var(--ow-modal-bg, var(--bg-panel))" }}>',
    "          <TagsSettingsPanel />",
    "        </div>",
    "      ) : (",
    "        <>",
    '          <aside id="fixture-sidebar-shell" style={{ width: 288, flexShrink: 0, height: 640, display: "flex", flexDirection: "column", background: "var(--ag-shell-bg, var(--bg-panel))", borderRight: "1px solid var(--border)" }}>',
    '            <div style={{ padding: "8px 10px 0", width: "100%", boxSizing: "border-box" }}>',
    "              <SessionSearchTagFilter open={true} />",
    "            </div>",
    '            <div style={{ flex: 1, minHeight: 0, minWidth: 0, width: "100%", display: "flex", flexDirection: "column" }}>',
    '              <SessionSidebar bootstrap={BOOTSTRAP} initialCwd="/workspace/work" initialSessionId={selectedId} selectedSessionId={selectedId} onSelectSession={(s) => setSelectedId(s.id)} onNewSession={() => {}} />',
    "            </div>",
    "          </aside>",
    '          <main className="ag-chat-canvas-sheet" style={{ flex: 1, padding: 24, background: "var(--ag-canvas-bg, var(--bg))" }} />',
    "        </>",
    "      )}",
    "    </div>",
    "  );",
    "}",
    'createRoot(document.getElementById("root")).render(<I18nProvider initialLocale="zh-CN"><FixtureApp /></I18nProvider>);',
  ];
  const clientCode = clientLines.join("\n");

  const bundle = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: clientCode },
    bundle: true,
    write: false,
    outfile: "v130-19-fixture.js",
    format: "iife",
    alias: { "@": root },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.NEXT_PUBLIC_APP_VERSION": '"1.30.19"',
      "process.env": JSON.stringify({ NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.30.19" }),
      process: JSON.stringify({ env: { NODE_ENV: "development", NEXT_PUBLIC_APP_VERSION: "1.30.19" } }),
    },
  });

  const css = [
    await compileSettingsCss(),
    fs.readFileSync(path.join(root, "app/enhancements.css"), "utf8"),
    ...bundle.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text),
  ].join("\n");

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/bundle.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(bundle.outputFiles.find((f) => f.path.endsWith(".js")).text);
    }
    if (u.pathname.startsWith("/api/")) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ ok: true, sessions: [], entries: [], files: [], home: "/workspace/work" }));
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    const htmlClass = u.searchParams.get("theme") === "light" ? "" : "dark";
    const dataTheme = u.searchParams.get("theme") === "light" ? "light" : "dark";
    res.end(
      '<!doctype html><html class="' + htmlClass + '" data-theme="' + dataTheme + '"><head><meta charset="utf-8"><style>' +
      css +
      '</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>'
    );
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const pageErrors = [];

  try {
    if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

    {
      const page = await browser.newPage({ viewport: { width: 960, height: 700 }, deviceScaleFactor: 2 });
      page.on("pageerror", (e) => pageErrors.push("dark-sidebar: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/?view=sidebar&theme=dark");
      await page.locator(".pi-enh-session-tag-pill").first().waitFor();

      const pillInfo = await page.locator(".pi-enh-session-tag-pill").first().evaluate((el) => {
        const s = getComputedStyle(el);
        const before = getComputedStyle(el, "::before");
        const dot = el.querySelector(".pi-enh-tag-dot");
        const r = el.getBoundingClientRect();
        return {
          radius: s.borderRadius,
          borderTopWidth: s.borderTopWidth,
          backdrop: s.backdropFilter,
          bgColor: s.backgroundColor,
          bgImage: s.backgroundImage,
          boxShadow: s.boxShadow,
          color: s.color,
          beforeContent: before.content,
          dotDisplay: dot ? getComputedStyle(dot).display : "none",
          height: r.height,
        };
      });
      assert.equal(pillInfo.radius, "3px", "Sidebar tag must use Semi Design 3px square radius");
      assert.equal(pillInfo.borderTopWidth, "0px", "Sidebar tag must be borderless like Semi Design light variant");
      assert.equal(pillInfo.backdrop, "none", "Sidebar tag must avoid blur refraction");
      assert.equal(pillInfo.bgImage, "none", "Sidebar tag must use flat tint without gradient overlay");
      assert.equal(pillInfo.boxShadow, "none", "Sidebar tag must avoid specular shadows");
      assert.equal(pillInfo.beforeContent, "none", "Sidebar tag must omit pseudo sheen overlay");
      assert.equal(pillInfo.dotDisplay, "none", "Sidebar tag must hide dot in Semi Design style");
      assert.notEqual(pillInfo.bgColor, "rgba(0, 0, 0, 0)", "Sidebar tag must render translucent tint fill");
      assert.ok(pillInfo.height >= 18 && pillInfo.height <= 21, "Sidebar tag must preserve compact 19px height");

      const rowBoxes = await page.locator("[data-pi-enh-session-id]").evaluateAll((nodes) =>
        nodes.map((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, height: r.height };
        }).sort((a, b) => a.top - b.top)
      );
      assert.equal(rowBoxes.length, 5);
      for (let i = 1; i < rowBoxes.length; i++) {
        assert.ok(rowBoxes[i].top >= rowBoxes[i - 1].bottom - 0.5, "Tagged rows must not overlap vertically");
      }

      const activeFilter = page.locator(".pi-enh-tag-filter-pill.is-active");
      const filterInfo = await activeFilter.evaluate((el) => {
        const s = getComputedStyle(el);
        return { radius: s.borderRadius, backdrop: s.backdropFilter, boxShadow: s.boxShadow, borderTopWidth: s.borderTopWidth };
      });
      assert.equal(filterInfo.radius, "3px");
      assert.equal(filterInfo.backdrop, "none");
      assert.equal(filterInfo.borderTopWidth, "0px");
      assert.notEqual(filterInfo.boxShadow, "none");

      if (screenshotDir) {
        const sidebarBox = await page.locator("#fixture-sidebar-shell").boundingBox();
        await page.screenshot({
          path: path.join(screenshotDir, "v130-19-sidebar-tags-dark.png"),
          clip: { x: sidebarBox.x, y: sidebarBox.y, width: sidebarBox.width, height: 640 },
        });
      }
      await page.close();
    }

    {
      const page = await browser.newPage({ viewport: { width: 760, height: 640 }, deviceScaleFactor: 2 });
      page.on("pageerror", (e) => pageErrors.push("dark-settings: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/?view=settings&theme=dark");
      await page.locator(".settings-tags-pill").first().waitFor();
      const sPill = await page.locator(".settings-tags-pill").first().evaluate((el) => {
        const s = getComputedStyle(el);
        const dot = el.querySelector(".settings-tags-dot");
        return {
          radius: s.borderRadius,
          backdrop: s.backdropFilter,
          bgImage: s.backgroundImage,
          borderTopWidth: s.borderTopWidth,
          dotDisplay: dot ? getComputedStyle(dot).display : "none",
        };
      });
      assert.equal(sPill.radius, "3px");
      assert.equal(sPill.borderTopWidth, "0px");
      assert.equal(sPill.backdrop, "none");
      assert.equal(sPill.bgImage, "none");
      assert.equal(sPill.dotDisplay, "none");
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, "v130-19-settings-tags-dark.png") });
      }
      await page.close();
    }

    {
      const page = await browser.newPage({ viewport: { width: 960, height: 700 }, deviceScaleFactor: 2 });
      page.on("pageerror", (e) => pageErrors.push("light-sidebar: " + e.message));
      await page.goto("http://127.0.0.1:" + port + "/?view=sidebar&theme=light");
      await page.locator(".pi-enh-session-tag-pill").first().waitFor();
      const lightLum = await page.locator(".pi-enh-session-tag-pill").first().evaluate((el) => {
        const raw = getComputedStyle(el).color;
        if (raw.startsWith("color(srgb")) {
          const [r, g, b] = raw.slice(10, -1).trim().split(/\s+/).map((n) => Number(n) * 255);
          return { raw, r, g, b };
        }
        const [r, g, b] = raw.match(/\d+(\.\d+)?/g).map(Number);
        return { raw, r, g, b };
      });
      assert.ok(lightLum.r < 105 && lightLum.g < 105 && lightLum.b < 105, "Light mode tag text must remain dark crisp ink, got " + JSON.stringify(lightLum));
      if (screenshotDir) {
        const sidebarBox = await page.locator("#fixture-sidebar-shell").boundingBox();
        await page.screenshot({
          path: path.join(screenshotDir, "v130-19-sidebar-tags-light.png"),
          clip: { x: sidebarBox.x, y: sidebarBox.y, width: sidebarBox.width, height: 640 },
        });
      }
      await page.close();
    }

    assert.deepEqual(pageErrors, []);
    console.log(JSON.stringify({ status: "passed", version: "1.31.1" }));
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
