import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import React from "react";
import { renderToString } from "react-dom/server";

const root = process.cwd();
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

test("v1.31.1 defines Semi Design square-light tag tokens across dark and light themes", async () => {
  const [globalsCss, enhCss, settingsCss] = await Promise.all([
    readFile(path.join(root, "app/globals.css"), "utf8"),
    readFile(path.join(root, "app/enhancements.css"), "utf8"),
    readFile(path.join(root, "app/settings.css"), "utf8"),
  ]);

  assert.match(globalsCss, /:root,[\s\S]*?--pi-tag-bg-alpha: 15%;[\s\S]*?--pi-tag-fg-base: #1c1f23;/);
  assert.match(globalsCss, /html\.dark,[\s\S]*?--pi-tag-bg-alpha: 15%;[\s\S]*?--pi-tag-fg-base: #f5f5f7;/);

  assert.match(
    enhCss,
    /\.pi-enh-session-tag-pill \{[\s\S]*?border-radius: 3px;[\s\S]*?border: none;[\s\S]*?backdrop-filter: none;/,
  );
  assert.doesNotMatch(enhCss, /\.pi-enh-session-tag-pill::before\s*\{/);
  assert.match(enhCss, /\.pi-enh-session-tag-pill \.pi-enh-tag-dot,\s*\.pi-enh-tag-filter-pill \.pi-enh-tag-dot\s*\{\s*display: none;\s*\}/);
  assert.match(enhCss, /\.pi-enh-session-row-host:hover \.pi-enh-session-tag-pill,\s*\.pi-enh-session-row-host\.is-selected \.pi-enh-session-tag-pill/);

  assert.match(enhCss, /\.pi-enh-tag-filter-pill \{[\s\S]*?border-radius: 3px;[\s\S]*?border: none;[\s\S]*?backdrop-filter: none;/);
  assert.match(settingsCss, /\.settings-tags-pill \{[\s\S]*?border-radius: 3px;[\s\S]*?border: none;[\s\S]*?backdrop-filter: none;/);
  assert.doesNotMatch(settingsCss, /\.settings-tags-pill::before\s*\{/);
});

test("v1.30.19 tag components delegate palette toning to --pi-tag-accent instead of flat muddy inline fills", async () => {
  const [itemHelpers, sessionSearch, searchEngine, tagsPanel, tagsPopover] = await Promise.all([
    readFile(path.join(root, "components/session-sidebar/SessionSidebarItemHelpers.tsx"), "utf8"),
    readFile(path.join(root, "components/SessionSearch.tsx"), "utf8"),
    readFile(path.join(root, "lib/native-session-search-engine.ts"), "utf8"),
    readFile(path.join(root, "components/settings/TagsSettingsPanel.tsx"), "utf8"),
    readFile(path.join(root, "components/NativeSessionTagsPopover.tsx"), "utf8"),
  ]);

  assert.doesNotMatch(itemHelpers, /color-mix\(in srgb, \$\{color\} 16%, transparent\)/);
  assert.match(itemHelpers, /"--pi-tag-accent": color/);
  assert.match(sessionSearch, /"--pi-tag-accent": tag\.color/);
  assert.match(searchEngine, /--pi-tag-accent:\$\{tag\.color\}/);
  assert.match(tagsPanel, /"--pi-tag-accent": color\?\.trim\(\) \|\| "#9ca3af"/);
  assert.match(tagsPopover, /"--pi-tag-accent": tag\.color/);
});

test("v1.30.19 SSR SessionSidebar renders Liquid Glass tag CSS variable cleanly without flat inline fill overrides", async () => {
  const { SessionSidebar } = await jiti.import("../components/SessionSidebar.tsx");
  const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");
  const state = {
    sessionTagsDefinitions: [
      { id: "pi-todo", name: "Pi未完成", color: "#facc15" },
      { id: "orders", name: "订单", color: "#fb923c" },
      { id: "think", name: "思考", color: "#38bdf8" },
    ],
    sessionTagMappings: { "sess-glass": ["pi-todo", "orders", "think"] },
    sessionColors: {},
    enhancementSettingsByClient: {},
  };
  const bootstrap = {
    renderedAt: Date.parse("2026-12-06T06:00:00Z"),
    sessions: [
      {
        id: "sess-glass",
        path: "/tmp/sess-glass.jsonl",
        cwd: "/workspace/work",
        name: "液态玻璃标签首屏验收",
        modified: "2026-12-06T05:59:00Z",
        created: "2026-12-06T05:00:00Z",
        messageCount: 12,
        firstMessage: "液态玻璃标签首屏验收",
        pinned: true,
        nativeMetadata: { pinningSupported: true },
      },
    ],
    sessionListVersion: 1,
    runningSessionIds: [],
    completionNotificationSuppressedSessionIds: [],
    decorations: { ok: true, revision: 9, state, storageVersion: 1 },
  };
  const html = renderToString(
    React.createElement(
      I18nProvider,
      { initialLocale: "zh-CN" },
      React.createElement(SessionSidebar, {
        bootstrap,
        initialSessionId: "sess-glass",
        onSelectSession() {},
        onNewSession() {},
      }),
    ),
  );
  assert.match(html, /class="pi-enh-session-tag-pill"[^>]*style="--pi-tag-accent:#facc15"/);
  assert.match(html, /class="pi-enh-session-tag-pill"[^>]*style="--pi-tag-accent:#fb923c"/);
  assert.match(html, /pi-enh-session-tag-more[^>]*>\+(?:<!-- -->)?1</);
  assert.doesNotMatch(html, /background:color-mix/);
});
