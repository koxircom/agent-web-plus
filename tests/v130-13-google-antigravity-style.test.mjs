import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("v1.30.13 defines Google Antigravity obsidian inset-sheet tokens across dark, light, and black themes", async () => {
  const globalsCss = await readFile(path.join(root, "app/globals.css"), "utf8");

  // Dark theme tokens
  assert.match(
    globalsCss,
    /html\.dark,[\s\S]*?--bg: #070708;[\s\S]*?--bg-panel: #111114;[\s\S]*?--pi-session-selected-bg: #1f1f24;[\s\S]*?--ag-shell-bg: #111114;[\s\S]*?--ag-canvas-bg: #070708;[\s\S]*?--ag-canvas-edge: rgba\(255, 255, 255, 0\.085\);[\s\S]*?--ag-canvas-radius: 12px;[\s\S]*?--ag-canvas-gap: 8px;[\s\S]*?--ag-inline-code-bg: #141418;/,
  );

  // Light theme tokens
  assert.match(
    globalsCss,
    /:root,[\s\S]*?\[data-theme="light"\][\s\S]*?--ag-shell-bg: #f3f4f6;[\s\S]*?--ag-canvas-bg: #ffffff;[\s\S]*?--ag-canvas-radius: 12px;[\s\S]*?--ag-canvas-gap: 8px;[\s\S]*?--ag-inline-code-bg: #f1f3f6;/,
  );

  // Black theme tokens
  assert.match(
    globalsCss,
    /html\[data-theme="black"\],[\s\S]*?--ag-shell-bg: #08080a;[\s\S]*?--ag-canvas-bg: #000000;[\s\S]*?--ag-inline-code-bg: #111114;/,
  );

  // Composer pins strictly preserved
  assert.match(
    globalsCss,
    /html\.dark:not\(\[data-theme="black"\]\):not\(\[data-theme="pine"\]\) \.chat-composer-card,[\s\S]*?--bg: #121215;[\s\S]*?--chat-composer-bg: #16161a;[\s\S]*?--accent: #a4c2f4;/,
  );
});

test("v1.30.13 wires inset-sheet shell classes, rounded pill session rows, and editorial markdown rules", async () => {
  const [globalsCss, appShell, appSidebar, appTopBar, appChatArea] = await Promise.all([
    readFile(path.join(root, "app/globals.css"), "utf8"),
    readFile(path.join(root, "components/AppShell.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellSidebar.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellTopBar.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellChatWindowArea.tsx"), "utf8"),
  ]);

  assert.match(appShell, /className="ag-app-shell"/);
  assert.match(appShell, /className="ag-center-column"/);
  assert.match(appShell, /right-panel-container ag-right-panel/);
  assert.match(appSidebar, /background: "var\(--ag-shell-bg, var\(--bg-panel\)\)"/);
  assert.match(appTopBar, /className="ag-topbar-bar"/);
  assert.match(appChatArea, /ag-chat-canvas-sheet/);

  assert.match(
    globalsCss,
    /\.pi-native-session-row \{[\s\S]*?border-radius: 9px;[\s\S]*?margin: 0 6px;[\s\S]*?width: calc\(100% - 12px\);/,
  );
  assert.match(
    globalsCss,
    /\.pi-native-session-row\.is-selected \{[\s\S]*?box-shadow: inset 0 0 0 1px var\(--pi-session-selected-border/,
  );
  assert.match(
    globalsCss,
    /\.markdown-body h1, \.markdown-body h2 \{[\s\S]*?letter-spacing: -0\.015em;/,
  );
  assert.match(
    globalsCss,
    /\.markdown-body \.markdown-inline-code \{[\s\S]*?background: var\(--ag-inline-code-bg/,
  );
  assert.match(globalsCss, /\.ag-chat-canvas-sheet::after \{/);
  assert.match(globalsCss, /\.ag-chat-canvas-sheet\.has-sidebar-open::before \{/);
  assert.match(
    globalsCss,
    /\.ag-chat-canvas-sheet\.has-sidebar-open::before \{[\s\S]*?opacity: 0;/,
  );
  assert.match(
    globalsCss,
    /\.ag-app-shell:has\(\.panel-resize-handle\.sidebar-resize-handle:hover\) \.ag-chat-canvas-sheet\.has-sidebar-open::before[\s\S]*?opacity: 1;/,
  );
  assert.match(
    globalsCss,
    /\.ag-chat-canvas-sheet \{[\s\S]*?border-radius: var\(--ag-canvas-sheet-radius, 10px\);/,
  );
  assert.match(
    globalsCss,
    /\.ag-chat-canvas-sheet\.has-sidebar-open::before \{[\s\S]*?linear-gradient\(to right, #000 0, #000 2px, transparent 11px\)/,
  );
});
