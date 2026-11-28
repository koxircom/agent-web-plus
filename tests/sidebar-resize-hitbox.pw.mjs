import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const projectRequire = createRequire(path.join(root, "package.json"));
const { build } = projectRequire("esbuild");
const { chromium } = projectRequire(process.env.COMPOSER_PLAYWRIGHT_MODULE || "playwright");
const { compileSettingsCss } = projectRequire("./tests/native-settings-css.cjs");

const bundle = await build({
  stdin: {
    resolveDir: root,
    sourcefile: "sidebar-resize-hitbox-fixture.tsx",
    loader: "tsx",
    contents: `
      import React, { useCallback, useRef } from "react";
      import { createRoot } from "react-dom/client";
      import { useResizablePanel } from "./hooks/useResizablePanel";

      function Fixture() {
        const panelRef = useRef(null);
        const widthRef = useRef(260);
        const getMaxWidth = useCallback(() => Math.max(180, window.innerWidth - 60), []);
        const panel = useResizablePanel({
          ariaLabel: "调整侧栏宽度", cssVariable: "--sidebar-width", defaultWidth: 260,
          getMaxWidth, growthDirection: "right", maxWidth: 640, minWidth: 180,
          panelRef, storageKey: "fixture-sidebar-width", widthRef,
        });
        const longContent = <div style={{ height: 3600, minHeight: 3600 }} />;
        return <div id="fixture-shell" style={{ display: "flex", width: "100%", height: "100%", overflow: "hidden" }}>
          <div ref={panelRef} id="session-sidebar" className={"sidebar-container sidebar-open" + (panel.isResizing ? " sidebar-resizing" : "")}
            style={{ "--sidebar-width": panel.width + "px", display: "flex", flexDirection: "column", flexShrink: 0,
              borderRight: "1px solid var(--border)", background: "var(--bg-panel)", zIndex: 200 }}>
            <div className="fixture-sidebar-content" style={{ display: "flex", flexDirection: "column", width: "100%", minWidth: 0, minHeight: 0, flex: "1 1 auto" }}>
              <div id="session-scroll" data-pi-native-session-scroll="true" className="scrollbar-subtle scrollbar-visible" style={{ minHeight: 0, flex: "1 1 auto", overflowY: "auto" }}>{longContent}</div>
            </div>
            {window.innerWidth <= 640 && <div id="mobile-handle" {...panel.separatorProps} className="panel-resize-handle sidebar-mobile-resize-handle" data-resize-handle="sidebar-mobile" />}
          </div>
          {window.innerWidth >= 641 && <div id="desktop-handle" {...panel.separatorProps} className="panel-resize-handle sidebar-resize-handle" data-resize-handle="sidebar" />}
          <div className="chat-content relative flex h-full min-w-0 flex-col overflow-hidden" style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minWidth: 0, minHeight: 0 }}>
            <main id="chat-area" style={{ position: "relative", zIndex: 0, display: "flex", flex: "1 1 auto", minWidth: 0, minHeight: 0, overflow: "hidden" }}>
              <div id="chat-scroll" data-pi-native-scroll-owner="fixture" className="scrollbar-subtle scrollbar-visible min-w-0 flex-1 overflow-y-auto"
                style={{ flex: "1 1 auto", minWidth: 0, minHeight: 0, overflowY: "auto", overflowX: "hidden", scrollbarGutter: "stable", visibility: "visible" }}>{longContent}</div>
              <div id="chat-minimap" className="chat-desktop-minimap" data-minimap-native-owner="true"
                style={{ position: "relative", flex: "0 0 36px", width: 36, borderLeft: "1px solid var(--border)" }}>
                <div id="minimap-hit" data-minimap-rail-hit="true" style={{ position: "absolute", inset: 0, touchAction: "none", zIndex: 1 }}
                  onPointerDown={(event) => { event.currentTarget.dataset.hit = "true"; }} />
              </div>
              <div id="legacy-overflow" className="overflow-y-auto" style={{ position: "absolute", left: -10000, top: 0, width: 100, height: 80, overflowY: "auto" }}><div style={{ height: 400 }} /></div>
              <div id="legacy-hidden" className="[scrollbar-width:none]" style={{ position: "absolute", left: -10000, top: 0, width: 100, height: 80, overflowY: "auto" }}><div style={{ height: 400 }} /></div>
              <div id="legacy-visibility" style={{ position: "absolute", left: -10000, top: 0, width: 100, height: 80, overflowY: "auto", visibility: "hidden" }}><div style={{ height: 400 }} /></div>
            </main>
          </div>
          <span id="fixture-ready" hidden />
        </div>;
      }
      createRoot(document.getElementById("root")).render(<Fixture />);
    `,
  },
  bundle: true,
  write: false,
  outfile: "sidebar-resize-hitbox-fixture.js",
  format: "iife",
  jsx: "automatic",
  alias: { "@": root },
  define: { "process.env.NODE_ENV": '"production"' },
});

const js = bundle.outputFiles.find((file) => file.path.endsWith(".js")).text;
const css = `${await compileSettingsCss()}\n${fs.readFileSync(path.join(root, "app/enhancements.css"), "utf8")}`;
const server = http.createServer((_request, response) => {
  if (_request.url === "/fixture.js") {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(js);
    return;
  }
  if (_request.url === "/fixture.css") {
    response.writeHead(200, { "content-type": "text/css" });
    response.end(css);
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end(`<!doctype html><html data-theme="dark" class="pi-enh-scrollbar-active"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{width:100%;height:100%;margin:0;overflow:hidden}#root{height:100vh;background:var(--bg)}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>`);
});

function scrollPoint(metrics) {
  const thumbHeight = Math.max(24, metrics.clientHeight * metrics.clientHeight / metrics.scrollHeight);
  const thumbTop = metrics.rect.top + metrics.clientHeight * metrics.scrollTop / metrics.scrollHeight;
  return { x: metrics.rect.right - metrics.scrollbarWidth / 2, y: thumbTop + thumbHeight / 2 };
}

async function metrics(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    };
    const scroller = (element) => ({ rect: rect(element), scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, clientWidth: element.clientWidth, offsetWidth: element.offsetWidth });
    const sidebar = document.getElementById("session-sidebar");
    const list = document.getElementById("session-scroll");
    const chat = document.getElementById("chat-scroll");
    const handle = document.getElementById("desktop-handle") || document.getElementById("mobile-handle");
    const minimap = document.getElementById("chat-minimap");
    return {
      sidebar: rect(sidebar), handle: rect(handle), chatArea: rect(document.getElementById("chat-area")), list: scroller(list), chat: scroller(chat), minimap: rect(minimap),
      chatScrollbarWidth: getComputedStyle(chat, "::-webkit-scrollbar").width,
      chatFirefoxScrollbarWidth: getComputedStyle(chat).scrollbarWidth,
      listScrollbarWidth: getComputedStyle(list, "::-webkit-scrollbar").width,
      legacyOverflowScrollbarWidth: getComputedStyle(document.getElementById("legacy-overflow"), "::-webkit-scrollbar").width,
      legacyOverflowFirefoxScrollbarWidth: getComputedStyle(document.getElementById("legacy-overflow")).scrollbarWidth,
      legacyHiddenScrollbarWidth: getComputedStyle(document.getElementById("legacy-hidden"), "::-webkit-scrollbar").width,
      legacyVisibilityFirefoxScrollbarWidth: getComputedStyle(document.getElementById("legacy-visibility")).scrollbarWidth,
      documentOverflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

async function hitAt(page, x, y) {
  return page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("#session-scroll, #chat-scroll, #minimap-hit, #desktop-handle, #mobile-handle")?.id || null, { x, y });
}

async function mouseDragScrollbar(page, elementId) {
  await page.locator(`#${elementId}`).evaluate((element) => { element.scrollTop = Math.round(element.scrollHeight * 0.38); });
  await page.waitForTimeout(40);
  const boxMetrics = await page.locator(`#${elementId}`).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }, scrollTop: element.scrollTop,
      scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
      scrollbarWidth: Number.parseFloat(getComputedStyle(element, "::-webkit-scrollbar").width) };
  });
  const point = scrollPoint(boxMetrics);
  assert.equal(await hitAt(page, point.x, point.y), elementId, `${elementId} scrollbar edge should hit its own scroll owner`);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x, point.y - 100, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(40);
  const after = await page.locator(`#${elementId}`).evaluate((element) => element.scrollTop);
  assert.ok(after < boxMetrics.scrollTop - 30, `${elementId} native scrollbar thumb should drag upward: ${JSON.stringify({ before: boxMetrics.scrollTop, after, point, scrollbarWidth: boxMetrics.scrollbarWidth })}`);
  return { before: boxMetrics.scrollTop, after, point };
}

async function touchDrag(cdp, x, y, dx, dy) {
  const id = 7;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ id, x, y, radiusX: 4, radiusY: 4, force: 1 }] });
  for (let step = 1; step <= 6; step++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ id, x: x + dx * step / 6, y: y + dy * step / 6, radiusX: 4, radiusY: 4, force: 1 }] });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
const checks = [];
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ["--no-sandbox"], ignoreDefaultArgs: ["--hide-scrollbars"] });
  const origin = `http://127.0.0.1:${server.address().port}`;

  for (const width of [1440, 768]) {
    const context = await browser.newContext({ viewport: { width, height: 840 }, locale: "zh-CN" });
    const page = await context.newPage();
    await page.goto(origin);
    await page.locator("#fixture-ready").waitFor({ state: "attached" });
    const initial = await metrics(page);
    assert.ok(initial.handle.left >= initial.sidebar.right - 0.5, `desktop handle must not cover the sidebar scrollbar at ${width}px: ${JSON.stringify(initial)}`);
    assert.equal(initial.handle.width, 6, "fine-pointer sidebar resize target stays narrow");
    assert.ok(initial.handle.right <= initial.chatArea.left + 0.5, "desktop resize target reserves space instead of covering chat text");
    assert.equal(initial.chatScrollbarWidth, "14px", `chat scrollbar target width at ${width}px`);
    assert.equal(initial.listScrollbarWidth, "14px", `session list scrollbar target width at ${width}px`);
    assert.equal(initial.chatFirefoxScrollbarWidth, "auto", "native owner is exempt from the enhancement's thin-scrollbar override");
    assert.equal(initial.legacyOverflowScrollbarWidth, "6px", "legacy overflow-y-auto scrollbars retain the enabled enhancement styling");
    assert.equal(initial.legacyOverflowFirefoxScrollbarWidth, "thin");
    assert.equal(initial.legacyHiddenScrollbarWidth, "6px", "legacy scrollbar-width:none targets retain enhancement styling");
    assert.equal(initial.legacyVisibilityFirefoxScrollbarWidth, "thin", "visibility-based legacy target remains supported");
    assert.equal(initial.minimap.left, initial.chat.rect.right, "minimap remains an adjacent sibling outside the scrollbar gutter");
    assert.equal(initial.minimap.width, 36);
    assert.equal(initial.documentOverflow, false);

    const listDrag = await mouseDragScrollbar(page, "session-scroll");
    const listAfterDrag = await metrics(page);
    assert.equal(listAfterDrag.sidebar.width, initial.sidebar.width, "session-list scrollbar drag must not resize the sidebar");

    const chatDrag = await mouseDragScrollbar(page, "chat-scroll");
    const chatPointOwner = await hitAt(page, chatDrag.point.x, chatDrag.point.y);
    assert.equal(chatPointOwner, "chat-scroll", "chat scrollbar edge stays in front of the separate minimap rail");
    const navPoint = { x: initial.minimap.left + initial.minimap.width / 2, y: initial.minimap.top + initial.minimap.height / 2 };
    assert.equal(await hitAt(page, navPoint.x, navPoint.y), "minimap-hit", "minimap keeps its own independent hit target");
    await page.mouse.click(navPoint.x, navPoint.y);
    assert.equal(await page.locator("#minimap-hit").getAttribute("data-hit"), "true");
    const afterNav = await metrics(page);
    assert.equal(afterNav.documentOverflow, false, "wider scrollbar does not create horizontal document overflow");

    const handleY = (initial.handle.top + initial.handle.bottom) / 2;
    const handleX = initial.handle.left + initial.handle.width / 2;
    assert.equal(await hitAt(page, handleX, handleY), "desktop-handle");
    const beforeWidth = afterNav.sidebar.width;
    const beforeScrollTop = afterNav.list.scrollTop;
    await page.mouse.move(handleX, handleY);
    await page.mouse.down();
    await page.mouse.move(handleX + 36, handleY, { steps: 6 });
    await page.mouse.up();
    const resized = await metrics(page);
    assert.ok(resized.sidebar.width >= beforeWidth + 30, "chat-side handle drag should resize the sidebar");
    assert.equal(resized.list.scrollTop, beforeScrollTop, "sidebar drag preserves session list scroll position");
    assert.ok(resized.handle.left >= resized.sidebar.right - 0.5, "resized handle remains outside the sidebar content edge");
    assert.equal(resized.documentOverflow, false);
    checks.push({ viewport: width, listScrollbarDrag: listDrag.after < listDrag.before, chatScrollbarWidth: initial.chatScrollbarWidth,
      chatScrollbarDrag: chatDrag.after < chatDrag.before, separateMinimapHit: true, sidebarResize: resized.sidebar.width - beforeWidth,
      listScrollPreserved: resized.list.scrollTop === beforeScrollTop, documentOverflow: resized.documentOverflow });
    await context.close();
  }

  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "zh-CN" });
    const page = await context.newPage();
    await page.goto(origin);
    await page.locator("#fixture-ready").waitFor({ state: "attached" });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const initial = await metrics(page);
    assert.ok(initial.handle.left >= initial.sidebar.right - 0.5, `mobile touch handle must remain outside the session scrollbar: ${JSON.stringify(initial)}`);
    assert.equal(initial.handle.width, 12, "coarse-pointer resize target keeps a touch-sized target outside the sidebar");
    assert.equal(initial.chatScrollbarWidth, "12px", `coarse-pointer chat scrollbar target width: ${JSON.stringify(initial)}`);
    assert.equal(initial.listScrollbarWidth, "12px", `coarse-pointer session list scrollbar target width: ${JSON.stringify(initial)}`);
    assert.equal(initial.chatFirefoxScrollbarWidth, "auto");
    assert.equal(initial.legacyOverflowScrollbarWidth, "6px");
    assert.equal(initial.legacyHiddenScrollbarWidth, "6px");
    assert.equal(initial.legacyVisibilityFirefoxScrollbarWidth, "thin");
    assert.equal(initial.minimap.width, 0, "desktop minimap remains hidden on mobile");
    assert.equal(initial.documentOverflow, false);

    const listTrackWidth = initial.list.offsetWidth - initial.list.clientWidth;
    const listX = initial.list.rect.right - listTrackWidth - 2;
    const listY = initial.list.rect.top + Math.min(160, initial.list.clientHeight / 2);
    assert.equal(await hitAt(page, listX, listY), "session-scroll", "touch at the sidebar's inner content edge must hit the list, not the resize handle");
    await page.evaluate(() => {
      window.__resizeHitboxTouchEvents = { touchstart: 0, touchmove: 0, touchend: 0, pointerdown: 0, pointermove: 0, pointerup: 0, scroll: 0 };
      const list = document.getElementById("session-scroll");
      for (const type of Object.keys(window.__resizeHitboxTouchEvents)) list.addEventListener(type, () => { window.__resizeHitboxTouchEvents[type]++; }, { capture: true, passive: true });
    });
    await page.locator("#session-scroll").evaluate((element) => { element.scrollTop = 0; });
    await touchDrag(cdp, listX, listY, 0, -150);
    await page.waitForTimeout(50);
    const listAfterTouch = await metrics(page);
    const touchEvents = await page.evaluate(() => window.__resizeHitboxTouchEvents);
    const listTouchAction = await page.locator("#session-scroll").evaluate((element) => getComputedStyle(element).touchAction);
    assert.ok(listAfterTouch.list.scrollTop > 20, `vertical touch swipe on the sidebar edge scrolls its session list: ${JSON.stringify({ initial, listX, listY, listAfterTouch, touchEvents, listTouchAction })}`);
    assert.ok(touchEvents.touchstart > 0 && touchEvents.touchmove > 0, "touch edge gesture reaches the native session scroller");
    assert.equal(listAfterTouch.sidebar.width, initial.sidebar.width, "vertical list swipe does not resize the sidebar");

    const chatTrackWidth = listAfterTouch.chat.offsetWidth - listAfterTouch.chat.clientWidth;
    const chatX = listAfterTouch.chat.rect.right - chatTrackWidth - 2;
    const chatY = listAfterTouch.chat.rect.top + 160;
    assert.equal(await hitAt(page, chatX, chatY), "chat-scroll", "chat's right content edge remains owned by the chat scroller");
    await page.locator("#chat-scroll").evaluate((element) => { element.scrollTop = 0; });
    await touchDrag(cdp, chatX, chatY, 0, -150);
    await page.waitForTimeout(50);
    const chatAfterTouch = await metrics(page);
    assert.ok(chatAfterTouch.chat.scrollTop > 20, "vertical touch swipe at the chat's right edge scrolls chat content");

    const handleX = initial.handle.left + initial.handle.width / 2;
    const handleY = (initial.handle.top + initial.handle.bottom) / 2;
    assert.equal(await hitAt(page, handleX, handleY), "mobile-handle");
    const beforeWidth = (await metrics(page)).sidebar.width;
    await touchDrag(cdp, handleX, handleY, 26, 0);
    const resized = await metrics(page);
    assert.ok(resized.sidebar.width >= beforeWidth + 20, "touch drag on the outside handle resizes the sidebar");
    assert.equal(resized.documentOverflow, false);
    checks.push({ viewport: 390, chatScrollbarWidth: initial.chatScrollbarWidth,
      listVerticalTouchScroll: listAfterTouch.list.scrollTop > 20, chatRightEdgeTouchScroll: chatAfterTouch.chat.scrollTop > 20,
      touchSidebarResize: resized.sidebar.width - beforeWidth, minimapHidden: initial.minimap.width === 0,
      documentOverflow: resized.documentOverflow });
    await context.close();
  }

  console.log(JSON.stringify({ status: "passed", scope: "real Chromium layout with project globals.css and useResizablePanel hook; isolated scroll contents", checks }, null, 2));
} finally {
  if (browser) await browser.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}
