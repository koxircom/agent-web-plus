import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const root = process.cwd();
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { buildPiWebPlusBrandSvgString } = await jiti.import("../lib/branding.ts");
const { buildTabFaviconSvg } = await jiti.import("../lib/tab-favicon.ts");

test("v1.30.17 pure white monochrome brand assets replace legacy blue-violet gradients", () => {
  const brandComponent = readFileSync(path.join(root, "components/PiWebBrand.tsx"), "utf8");
  const iconSvg = readFileSync(path.join(root, "app/icon.svg"), "utf8");
  const offlineHtml = readFileSync(path.join(root, "public/offline.html"), "utf8");
  const publicIcon = readFileSync(path.join(root, "public/icons/pi-web-plus-icon.svg"), "utf8");
  const publicBrand = readFileSync(path.join(root, "public/icons/pi-web-plus-brand.svg"), "utf8");

  for (const src of [brandComponent, iconSvg, publicIcon, publicBrand, offlineHtml]) {
    assert.doesNotMatch(src, /#4F5AE8|#4f5ae8|#7850E8|#7850e8|#6250E9|#6250e9|#6E67F8|#6e67f8/);
  }
  assert.match(buildPiWebPlusBrandSvgString("#FFFFFF"), /#FFFFFF/);
  assert.doesNotMatch(buildPiWebPlusBrandSvgString("#FFFFFF"), /#4F5AE8|#7850E8|#6E67F8/);
  assert.match(buildTabFaviconSvg("pi"), /#FFFFFF/);
  assert.doesNotMatch(buildTabFaviconSvg("pi"), /#4F5AE8|#7850E8/);
});

test("v1.30.17 dark composer matches deep obsidian surface and protects black/pine themes", () => {
  const globalsCss = readFileSync(path.join(root, "app/globals.css"), "utf8");
  assert.match(globalsCss, /html\.dark,[\s\S]*?--chat-composer-bg: #16161a;/);
  assert.match(
    globalsCss,
    /html\.dark:not\(\[data-theme="black"\]\):not\(\[data-theme="pine"\]\) \.chat-composer-card,[\s\S]*?--chat-composer-bg: #16161a;/,
  );
  assert.match(
    globalsCss,
    /html\[data-theme="black"\] \.chat-composer-card,[\s\S]*?--chat-composer-bg: #141414;/,
  );
  assert.match(globalsCss, /\.ag-topbar-bar \{[\s\S]*?overflow: hidden;/);
});

test("v1.30.17 empty session centers hero in viewport and anchors composer at bottom", () => {
  const chatWindow = readFileSync(path.join(root, "components/ChatWindow.tsx"), "utf8");
  const brandHeader = readFileSync(path.join(root, "components/NewSessionBrandHeader.tsx"), "utf8");
  const heroIdx = chatWindow.indexOf('data-pi-new-session-hero="true"');
  const footerIdx = chatWindow.indexOf('key="chat-input-container"', heroIdx);
  assert.ok(heroIdx > 0 && footerIdx > heroIdx, "empty-session hero should sit inside upper viewport above bottom footer");
  assert.doesNotMatch(chatWindow, /isEmptyNew && <div className="min-h-0 flex-1" \/>/);
  assert.match(chatWindow, /data-pi-new-session-context="true"/);
  assert.match(brandHeader, /flexDirection: "column"/);
});

test("v1.30.17 folds idle Durable entry into plus menu and clamps all popovers in viewport", () => {
  const addMenu = readFileSync(path.join(root, "components/NativeComposerAddMenu.tsx"), "utf8");
  const durableCtrl = readFileSync(path.join(root, "components/chat-input/ChatInputDurableControl.tsx"), "utf8");
  const modelSel = readFileSync(path.join(root, "components/ModelSelector.tsx"), "utf8");
  const popovers = readFileSync(path.join(root, "components/chat-input/ChatInputPopovers.tsx"), "utf8");

  assert.match(addMenu, /data-pi-durable-toggle="true"/);
  assert.match(addMenu, /data-pi-durable-status-btn="true"/);
  assert.match(durableCtrl, /showInlineControl = canUseDurable && \(Boolean\(durableModeEnabled\) \|\| inlineTriggerVisible\)/);
  assert.match(durableCtrl, /createPortal\(/);
  assert.match(durableCtrl, /Math\.min\(preferredLeft, vw - width - 8\)/);
  assert.match(modelSel, /alignRightEdge/);
  assert.match(popovers, /minmax\(min\(200px, 100%\), 1fr\)/);
});
