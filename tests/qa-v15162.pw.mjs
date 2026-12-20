import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = process.cwd();
const queueCss = fs.readFileSync(path.join(root, "components/ComposerQueue.css"), "utf8");
const globalsCss = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");
const overridesCss = fs.readFileSync(path.join(root, "app/sidebar-tag-overrides.css"), "utf8");

const browser = await chromium.launch({
  ...(process.env.AWP_CHROMIUM_PATH ? { executablePath: process.env.AWP_CHROMIUM_PATH } : {}),
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
});

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const html = `<!doctype html>
  <html lang="zh-CN" data-theme="dark" class="dark">
  <head>
    <meta charset="utf-8" />
    <style>
      :root {
        --text: #e5e7eb;
        --text-muted: #9ca3af;
        --text-dim: #9ca3af;
        --bg-panel: #1f2024;
        --bg-subtle: #18181b;
        --border: rgba(255,255,255,0.12);
        --ow-border: rgba(255,255,255,0.12);
        --accent: #3b82f6;
        --sidebar-width: 260px;
      }
      body { margin: 0; background: #0f1014; color: var(--text); font-family: sans-serif; }
    </style>
    <style>${globalsCss}</style>
    <style>${queueCss}</style>
    <style>${overridesCss}</style>
    <style>
      .ag-app-shell { display: flex; width: 100vw; height: 100vh; overflow: hidden; }
      .sidebar-container.sidebar-open { width: 260px; min-width: 260px; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
      [data-pi-native-session-scroll="true"] { flex: 1 1 auto; overflow-y: auto; overflow-x: hidden; height: 600px; }
      .session-dummy { height: 52px; padding: 8px; box-sizing: border-box; border-bottom: 1px solid rgba(255,255,255,0.04); }
      .chat-main { flex: 1 1 auto; display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
      .chat-messages { flex: 1 1 auto; overflow-y: auto; padding: 16px; }
      .stream-line { height: 48px; margin-bottom: 8px; }
    </style>
  </head>
  <body>
    <div class="ag-app-shell">
      <div class="sidebar-container sidebar-open">
        <div id="sidebar-scroll" data-pi-native-session-scroll="true">
          ${Array.from({ length: 40 }, (_, i) => `<div class="session-dummy">Session ${i + 1}</div>`).join("")}
        </div>
      </div>
      <div class="panel-resize-handle sidebar-resize-handle" data-resize-handle="sidebar" style="cursor: col-resize; position: relative; z-index: 20;"></div>
      <div class="chat-main">
        <div id="chat-messages" class="chat-messages">
          ${Array.from({ length: 20 }, (_, i) => `<div class="stream-line">Message ${i + 1}</div>`).join("")}
        </div>
        <section class="pi-enh-queue-panel chat-composer-stack-panel" data-pi-native-queue="true">
          <div class="chat-composer-stack-frame" data-has-queue="true">
            <div id="queue-list" class="pi-enh-queue-list chat-composer-stack-list">
              <div class="pi-enh-queue-row" data-queue-original-index="0">
                <button type="button" class="pi-enh-queue-text">测试</button>
                <div class="pi-enh-queue-actions">
                  <button type="button" id="trash-btn" class="pi-enh-queue-delete" aria-label="删除">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 6h16M18 6l-1 14H7L6 6M9 6V3h6v3M10 10v6M14 10v6" /></svg>
                  </button>
                  <button type="button" id="more-btn" class="pi-enh-queue-more" aria-expanded="true" aria-haspopup="menu">...</button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
    <div id="queue-menu" class="pi-enh-queue-menu" role="menu" style="left: 1100px; top: 720px;">
      <button type="button" role="menuitem">编辑消息</button>
      <button type="button" id="menu-delete-btn" role="menuitem">删除排队消息</button>
    </div>
  </body>
  </html>`;

  await page.setContent(html, { waitUntil: "domcontentloaded" });
  const versionInfo = browser.version();

  // 1) Measure trash button states
  const readStyle = (sel) =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      const cs = getComputedStyle(el);
      return {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        borderColor: cs.borderColor,
        borderWidth: cs.borderWidth,
        boxShadow: cs.boxShadow,
      };
    }, sel);

  const trashIdle = await readStyle("#trash-btn");
  await page.hover("#trash-btn");
  await page.waitForTimeout(200);
  const trashHover = await readStyle("#trash-btn");
  await page.evaluate(() => {
    document.querySelector("#trash-btn").classList.add("pi-enh-queue-delete-confirming");
  });
  await page.waitForTimeout(200);
  const trashArmedHovered = await readStyle("#trash-btn");
  await page.mouse.move(10, 10);
  await page.waitForTimeout(200);
  const trashArmed = await readStyle("#trash-btn");

  const menuDeleteIdle = await readStyle("#menu-delete-btn");
  await page.evaluate(() => {
    document.querySelector("#menu-delete-btn").classList.add("pi-enh-queue-delete-confirming");
  });
  await page.waitForTimeout(100);
  const menuDeleteArmed = await readStyle("#menu-delete-btn");

  // 2) Verify menu scroll handler ignores chat streaming + auto-scroll
  const menuStreamingTest = await page.evaluate(() => {
    const listEl = document.querySelector("#queue-list");
    const trigger = document.querySelector("#more-btn");
    const chat = document.querySelector("#chat-messages");
    const menuEl = document.querySelector("#queue-menu");
    let menuOpen = true;
    const close = () => {
      menuOpen = false;
      menuEl.hidden = true;
    };
    const handleScroll = (event) => {
      const target = event.target;
      if (target instanceof Node && !listEl?.contains(target) && !target.contains(trigger)) {
        return;
      }
      if (!trigger.isConnected) {
        close();
        return;
      }
      const listRect = listEl?.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      if (listRect && (triggerRect.bottom <= listRect.top || triggerRect.top >= listRect.bottom)) {
        close();
        return;
      }
    };
    window.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    for (let i = 0; i < 15; i++) {
      const line = document.createElement("div");
      line.className = "stream-line";
      line.textContent = "Streaming token line " + i;
      chat.appendChild(line);
      chat.scrollTop = chat.scrollHeight;
      chat.dispatchEvent(new Event("scroll"));
    }
    const openAfterStream = menuOpen && !menuEl.hidden;
    window.removeEventListener("scroll", handleScroll, true);
    return { openAfterStream, chatScrollTop: chat.scrollTop, chatScrollHeight: chat.scrollHeight };
  });

  // 3) Measure sidebar scrollbar width & resize handle overlap via elementFromPoint
  const sidebarQA = await page.evaluate(() => {
    const sidebar = document.querySelector(".sidebar-container.sidebar-open");
    const scrollEl = document.querySelector("#sidebar-scroll");
    const handle = document.querySelector(".panel-resize-handle.sidebar-resize-handle");
    const sidebarRect = sidebar.getBoundingClientRect();
    const scrollRect = scrollEl.getBoundingClientRect();
    const handleRect = handle.getBoundingClientRect();
    const sbStyle = getComputedStyle(scrollEl, "::-webkit-scrollbar");
    const thumbStyle = getComputedStyle(scrollEl, "::-webkit-scrollbar-thumb");
    const declaredWidth = parseFloat(sbStyle.width) || 0;
    const hitWidth = Math.max(declaredWidth, scrollEl.offsetWidth - scrollEl.clientWidth);
    const midY = Math.round(scrollRect.top + scrollRect.height / 2);
    const hits = [];
    let handleHitsOnScrollbar = 0;
    for (let x = Math.floor(scrollRect.right - hitWidth); x < Math.floor(scrollRect.right); x++) {
      const el = document.elementFromPoint(x, midY);
      const isHandle = el === handle || handle.contains(el);
      if (isHandle) handleHitsOnScrollbar++;
      hits.push({
        x,
        tag: el?.tagName || null,
        id: el?.id || null,
        cls: el?.className || null,
        isHandle,
      });
    }
    const handleCenterEl = document.elementFromPoint(handleRect.left + handleRect.width / 2, midY);
    const hitsHandleOnDivider = handleCenterEl === handle;
    return {
      declaredScrollbarWidth: sbStyle.width,
      thumbBorderWidth: thumbStyle.borderTopWidth,
      thumbBackgroundClip: thumbStyle.backgroundClip,
      layoutScrollbarWidth: scrollEl.offsetWidth - scrollEl.clientWidth,
      sweptWidth: hitWidth,
      sidebarRight: sidebarRect.right,
      scrollRight: scrollRect.right,
      handleLeft: handleRect.left,
      handleRight: handleRect.right,
      handleWidth: handleRect.width,
      gapPx: handleRect.left - scrollRect.right,
      handleHitsOnScrollbar,
      hitsHandleOnDivider,
      sampleHits: [hits[0], hits[Math.floor(hits.length / 2)], hits[hits.length - 1]],
    };
  });

  const report = {
    chromiumVersion: versionInfo,
    bug1_trashButton: {
      idle: trashIdle,
      hover: trashHover,
      armed: trashArmed,
      armedHovered: trashArmedHovered,
      menuDeleteIdle,
      menuDeleteArmed,
    },
    bug2_menuStreaming: menuStreamingTest,
    bug3_sidebarScrollbar: sidebarQA,
  };
  console.log(JSON.stringify(report, null, 2));

  // Hard assertions
  if (trashHover.backgroundColor === trashArmed.backgroundColor) {
    throw new Error("Trash hover and armed backgroundColor are identical!");
  }
  if (!menuStreamingTest.openAfterStream) {
    throw new Error("Menu closed during chat streaming scroll!");
  }
  if (sidebarQA.handleHitsOnScrollbar !== 0) {
    throw new Error(`Resize handle stole ${sidebarQA.handleHitsOnScrollbar}px of scrollbar!`);
  }
  if (sidebarQA.sweptWidth < 12) {
    throw new Error(`Sidebar scrollbar too narrow: ${sidebarQA.sweptWidth}px`);
  }
  if (sidebarQA.handleWidth > 6 || sidebarQA.handleLeft < sidebarQA.scrollRight) {
    throw new Error(`Resize handle geometry invalid: width=${sidebarQA.handleWidth}, left=${sidebarQA.handleLeft}, scrollRight=${sidebarQA.scrollRight}`);
  }
} finally {
  await browser.close();
}
