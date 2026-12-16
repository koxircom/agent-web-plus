import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import React from "react";
globalThis.React = React;
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");
const { AddProviderPicker } = await jiti.import("../components/models-config/AddProviderPicker.tsx");
const { isSwarmCommandText, isBareSwarmCommandText, parseSwarmCommand } = await jiti.import("../lib/swarm-command.ts");
const { getBuiltinSlashCommand, isExactSlashCommand, submitsSlashCommandOnEnter } = await jiti.import("../components/chat-input/chat-input-helpers.tsx");

test("1. AddProviderPicker keeps logged-in OAuth subscriptions visible with 已登录 badge", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { initialLocale: "zh-CN" },
      React.createElement(AddProviderPicker, {
        oauthProviders: [
          { id: "google-ai-ultra", name: "Google AI Ultra plan", loggedIn: true },
          { id: "openai-codex", name: "OpenAI (ChatGPT subscription)", loggedIn: false },
        ],
        apiKeyProviders: [],
        onSelectOAuth: () => {},
        onSelectApiKey: () => {},
        onAddCustom: () => {},
        onClose: () => {},
      }),
    ),
  );
  assert.match(html, /Google AI Ultra plan/);
  assert.match(html, /data-oauth-logged-in="true"/);
  assert.match(html, /data-oauth-logged-in-badge="true"/);
  assert.match(html, /已登录/);
  assert.match(html, /OpenAI \(ChatGPT subscription\)/);
  assert.match(html, /data-oauth-logged-in="false"/);
});

test("2. Composer resize handle CSS auto-reveals on hover/touch/focus and uses gray unlocked vs white locked", () => {
  const css = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");
  assert.match(css, /\.chat-composer-card:hover \.chat-composer-resizer-line/);
  assert.match(css, /\.chat-composer-card\[data-composer-touch-active="true"\] \.chat-composer-resizer-line/);
  assert.match(css, /\.chat-composer-card:focus-within \.chat-composer-resizer-line/);
  assert.match(css, /html\.dark \.chat-composer-resizer-line[\s\S]*rgba\(255,\s*255,\s*255,\s*0\.36\)/);
  assert.match(css, /html\.dark \.chat-composer-resizer\.chat-composer-height-locked \.chat-composer-resizer-line[\s\S]*#ffffff/);
});

test("3. SwarmPanel captures Escape and focuses dialog surface", () => {
  const src = readFileSync(new URL("../components/SwarmPanel.tsx", import.meta.url), "utf8");
  assert.match(src, /focusModalPanel\(document,\s*panelRef\.current/);
  assert.match(src, /listenForStackedDialogEscape\(document,/);
});

test("4. /swarm and /Swarm commands work case-insensitively across parser and slash submit helpers", () => {
  assert.equal(isSwarmCommandText("/swarm"), true);
  assert.equal(isSwarmCommandText("/Swarm"), true);
  assert.equal(isSwarmCommandText("/SWARM 并行分析"), true);
  assert.equal(isBareSwarmCommandText("/Swarm"), true);
  assert.equal(isBareSwarmCommandText("  /SWARM  "), true);
  assert.equal(parseSwarmCommand("/Swarm 并行排查")?.kind, "start");
  assert.equal(parseSwarmCommand("/Swarm status")?.kind, "status");

  const cmd = getBuiltinSlashCommand("/Swarm");
  assert.equal(cmd?.name, "swarm");
  assert.equal(isExactSlashCommand("/Swarm", cmd), true);
  assert.equal(submitsSlashCommandOnEnter("/Swarm", cmd, true), true);
});
