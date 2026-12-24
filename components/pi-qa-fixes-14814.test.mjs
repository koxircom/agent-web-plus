import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});

test("# session reference picker requests engine-scoped sessions and exposes ARIA listbox/option semantics", async () => {
  const completions = await readFile(new URL("./chat-input/useChatInputCompletions.ts", import.meta.url), "utf8");
  const popovers = await readFile(new URL("./chat-input/ChatInputPopovers.tsx", import.meta.url), "utf8");
  assert.match(completions, /fetch\(`\/api\/sessions\?engine=\$\{encodeURIComponent\(requestedEngine\)\}`/);
  assert.doesNotMatch(completions, /fetch\("\/api\/sessions"\)/);
  const hashStart = popovers.indexOf('data-pi-session-picker="true"');
  const hashSection = popovers.slice(hashStart, popovers.indexOf("{historyMenuOpen", hashStart));
  assert.match(hashSection, /role="listbox"/);
  assert.match(hashSection, /role="option"/);
  assert.match(hashSection, /aria-selected=\{active\}/);
});

test("archived Pi session title sync always queries ?engine=pi", async () => {
  const nativeEngine = await readFile(new URL("../lib/native-archive-state-engine.ts", import.meta.url), "utf8");
  const sidebarEngine = await readFile(new URL("../lib/sidebar/archive-pin-state.ts", import.meta.url), "utf8");
  assert.match(nativeEngine, /fetch\("\/api\/sessions\?engine=pi"/);
  assert.match(sidebarEngine, /fetch\("\/api\/sessions\?engine=pi"/);
});

test("LazyAttachmentImagePreview delegates 1st-click open via deterministic autoOpen prop instead of 20-frame rAF polling", async () => {
  const lazyControls = await readFile(new URL("./chat-input/ChatInputLazyControls.tsx", import.meta.url), "utf8");
  const preview = await readFile(new URL("./ImagePreview.tsx", import.meta.url), "utf8");
  const attachStart = lazyControls.indexOf("export function LazyAttachmentImagePreview");
  const attachSection = lazyControls.slice(attachStart, lazyControls.indexOf("export const LazyComposerQueue", attachStart));
  assert.match(attachSection, /autoOpen=\{pendingOpen\}/);
  assert.match(attachSection, /onAutoOpenHandled=\{handleAutoOpenHandled\}/);
  assert.doesNotMatch(attachSection, /attempts < 20/);
  assert.match(preview, /autoOpen\?: boolean/);
  assert.match(preview, /onAutoOpenHandled\?: \(\) => void/);
});

test("FileViewer falls back to directory listing when /api/files?type=read returns Not a file", async () => {
  const viewer = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");
  assert.match(viewer, /d\.error === "Not a file" && offset === 0/);
  assert.match(viewer, /getFileApiUrl\(filePath, "list"/);
  assert.match(viewer, /data-file-viewer-directory="true"/);
  assert.match(viewer, /filePath: dirEntries === null \? filePath : ""/);
});

test("desktop topbar stats keep intrinsic width and prioritize cost instead of clipping beside sibling buttons", async () => {
  const { SessionUsageSummary } = await jiti.import("./SessionUsageSummary.tsx");
  const html = renderToStaticMarkup(React.createElement(SessionUsageSummary, {
    mobile: false,
    pushRight: false,
    cost: 0.02,
    usage: {
      contextUsage: { tokens: 41300, contextWindow: 600000, percent: 6.9 },
      tokens: { input: 49300, output: 125, cacheRead: 32800, cacheWrite: 0, total: 82225 },
    },
  }));
  assert.match(html, /class="session-usage-summary ow-topbar-btn"/);
  assert.match(html, /data-cost-usage="true"/);
  assert.match(html, /data-token-usage="true"/);
  const css = await readFile(new URL("./SessionUsageSummary.css", import.meta.url), "utf8");
  assert.match(css, /\.session-usage-summary\s*\{[^}]*flex:\s*0 0 auto;/);
  assert.match(css, /\.session-usage-token\s*\{[^}]*text-overflow:\s*ellipsis;/);
  assert.match(css, /\.session-usage-cost\s*\{[^}]*flex:\s*0 0 auto;/);
  assert.doesNotMatch(css, /!important/);
  const topbar = await readFile(new URL("./app-shell/AppShellTopBar.tsx", import.meta.url), "utf8");
  const toolbar = await readFile(new URL("./app-shell/AppShellToolbar.tsx", import.meta.url), "utf8");
  assert.match(topbar, /className="ag-topbar-bar"[\s\S]*?minWidth: 0, overflow: "hidden"/);
  assert.match(topbar, /display: "inline-flex", alignItems: "center", gap: 2, minWidth: 0, flex: "0 4 auto", overflow: "hidden"/);
  assert.match(toolbar, /display: "inline-flex", alignItems: "center", gap: 3, minWidth: 0, flex: "0 0 auto", maxWidth: "100%", overflow: "hidden"/);
  assert.doesNotMatch(toolbar, /gap: 3, minWidth: 0, flex: "0 1 auto"/);
});
