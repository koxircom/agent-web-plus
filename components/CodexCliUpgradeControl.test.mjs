import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: true,
  alias: {
    "@": fileURLToPath(new URL("..", import.meta.url)),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});
const { CodexCliUpgradeControl, formatCodexCompactProgressLabel } = await jiti.import("./CodexCliUpgradeControl.tsx");

test("CodexCliUpgradeControl compact variant mirrors AGY in-place install and upgrade buttons without GitHub redirects", () => {
  const missingHtml = renderToStaticMarkup(
    React.createElement(CodexCliUpgradeControl, {
      variant: "compact",
      status: {
        installed: false,
        binaryPath: "/root/.pi/agent/bin/codex",
        installedVersion: null,
        latestVersion: "0.177.4",
        updateAvailable: false,
        releaseUrl: "https://www.npmjs.com/package/@openai/codex",
        platformSupported: true,
        canManage: true,
      },
    }),
  );
  assert.match(missingHtml, /data-pi-element="codex-cli-install-button"/);
  assert.match(missingHtml, /一键安装/);
  assert.equal(missingHtml.includes("github.com"), false);
  assert.equal(missingHtml.includes("<a "), false);

  const upgradableHtml = renderToStaticMarkup(
    React.createElement(CodexCliUpgradeControl, {
      variant: "compact",
      status: {
        installed: true,
        binaryPath: "/root/.pi/agent/bin/codex",
        installedVersion: "0.177.4",
        latestVersion: "0.178.0",
        updateAvailable: true,
        releaseUrl: "https://www.npmjs.com/package/@openai/codex",
        platformSupported: true,
        canManage: true,
      },
    }),
  );
  assert.match(upgradableHtml, /data-pi-element="codex-cli-upgrade-button"/);
  assert.match(upgradableHtml, /升级到 v0\.178\.0/);
  assert.equal(upgradableHtml.includes("github.com"), false);
  assert.equal(upgradableHtml.includes("<a "), false);

  assert.equal(formatCodexCompactProgressLabel({ state: "downloading", message: "", targetVersion: null, startedAt: 0, updatedAt: 0 }), "下载中…");
  assert.equal(formatCodexCompactProgressLabel({ state: "installing", message: "", targetVersion: null, startedAt: 0, updatedAt: 0 }), "安装中…");
});

test("NewSessionBrandHeader uses /api/execution-engines/codex-native/cli, compact CodexCliUpgradeControl, and centered ambient Agent Web Plus watermark for all engines", () => {
  const src = readFileSync(new URL("./NewSessionBrandHeader.tsx", import.meta.url), "utf8");
  assert.match(src, /\/api\/execution-engines\/codex-native\/cli\?localOnly=1/);
  assert.match(src, /<CodexCliUpgradeControl[\s\S]*variant="compact"/);
  assert.match(src, /data-pi-element="hero-ambient-watermark"/);
  assert.match(src, /data-pi-element="hero-ambient-wordmark"/);
  assert.equal(src.includes("<AgentWebBrand"), false, "Bottom-left AgentWebBrand logo must be removed across all three engines");
});
