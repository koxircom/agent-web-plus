import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("v1.30.4 bottom-left footer avatar is 80% scale monochrome white/ink and preserves composer tokens", async () => {
  const [globalsCss, userMsgSrc, sidebarMenuCss, settingsCss, swarmCss, cpCss, askCss] = await Promise.all([
    readFile(path.join(root, "app/globals.css"), "utf8"),
    readFile(path.join(root, "components/message/UserMessageView.tsx"), "utf8"),
    readFile(path.join(root, "app/sidebar-menu.css"), "utf8"),
    readFile(path.join(root, "app/settings.css"), "utf8"),
    readFile(path.join(root, "app/swarm.css"), "utf8"),
    readFile(path.join(root, "app/checkpoint-ui.css"), "utf8"),
    readFile(path.join(root, "app/ask-user.css"), "utf8"),
  ]);

  // Footer avatar shrunk to 80% (27px / 11.5px) and monochrome white CTA token
  assert.match(
    globalsCss,
    /\.sidebar-footer-avatar \{[\s\S]*?width: 27px;[\s\S]*?height: 27px;[\s\S]*?font-size: 11\.5px;/,
  );
  assert.match(
    globalsCss,
    /\.sidebar-footer-avatar\.is-admin \{[\s\S]*?background: var\(--ow-cta-bg, #f5f5f5\);[\s\S]*?color: var\(--ow-cta-fg, #0d0d0d\);/,
  );

  // Composer input box tokens explicitly pinned inside .chat-composer-card
  assert.match(
    globalsCss,
    /html\.dark:not\(\[data-theme="black"\]\):not\(\[data-theme="pine"\]\) \.chat-composer-card,[\s\S]*?--bg: #121215;[\s\S]*?--chat-composer-bg: #16161a;[\s\S]*?--accent: #a4c2f4;/,
  );

  // Dark obsidian canvas (#070708) & graphite shell (#111114) hierarchy (evolved from Open WebUI -> Google Antigravity)
  assert.match(
    globalsCss,
    /html\.dark,[\s\S]*?--bg: #070708;[\s\S]*?--bg-panel: #111114;[\s\S]*?--user-bg: #16161a;/,
  );

  // User message bubble drops legacy blue border
  assert.doesNotMatch(userMsgSrc, /rgba\(59,130,246/);
  assert.match(userMsgSrc, /border: "1px solid var\(--ow-border, var\(--border\)\)"/);
  assert.match(userMsgSrc, /borderRadius: 18/);

  // Elevated floating menus & Open WebUI modal surfaces
  assert.match(globalsCss, /\.pi-native-session-menu \{[\s\S]*?border-radius: 13px;[\s\S]*?var\(--ow-menu-bg/);
  assert.match(globalsCss, /--ow-radius-menu:\s*13px;[\s\S]*--ow-radius-menu-item:\s*8px;[\s\S]*--ow-radius-modal:\s*16px;/);
  assert.match(globalsCss, /\.ow-safety-menu \{[\s\S]*?border-radius: 13px;/);
  assert.match(globalsCss, /\.ow-safety-menu-item \{[\s\S]*?border-radius: 8px;/);
  assert.match(sidebarMenuCss, /\.sidebar-menu \{[\s\S]*?border-radius: 13px;[\s\S]*?var\(--ow-menu-bg/);
  assert.match(settingsCss, /\.config-panel-root\.is-modal > \.config-panel-surface \{[\s\S]*?border-radius: 16px;/);
  assert.match(settingsCss, /\.project-trust-dialog \{[\s\S]*?border-radius: 16px;/);
  assert.match(settingsCss, /\.models-provider-dropdown-menu \{[\s\S]*?border-radius: 13px;/);
  assert.match(swarmCss, /\.swarm-btn\.is-primary \{[\s\S]*?var\(--ow-cta-bg/);
  assert.match(cpCss, /\.cp-dialog \{[\s\S]*?border-radius: 16px;[\s\S]*?var\(--ow-modal-bg/);
  assert.match(askCss, /\.pi-native-ask-submit \{[\s\S]*?var\(--ow-cta-bg/);

  const [dirPickerSrc, diffModalSrc] = await Promise.all([
    readFile(path.join(root, "components/DirectoryPicker.tsx"), "utf8"),
    readFile(path.join(root, "components/GitMultiDiffModal.tsx"), "utf8"),
  ]);
  assert.match(dirPickerSrc, /borderRadius: 16/);
  assert.match(diffModalSrc, /borderRadius: 16/);
});
