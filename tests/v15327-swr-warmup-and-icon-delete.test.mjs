import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import React from "react";
import { renderToString } from "react-dom/server";

const root = process.cwd();
const read = (rel) => readFile(path.join(root, rel), "utf8");
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

test("models-cache supports subscriber invalidation hooks, active cwd enumeration, and sequential keep-warm refresh", async () => {
  const {
    getCachedModelsCwds,
    invalidateModelsCache,
    loadModelsWithCache,
    onModelsCacheInvalidate,
    warmModelsWithCache,
  } = await jiti.import("../lib/models-cache.ts");

  invalidateModelsCache();
  let invalidatedCount = 0;
  const unsub = onModelsCacheInvalidate(() => {
    invalidatedCount += 1;
  });

  const makeCatalog = (id) => ({
    models: { [`p:${id}`]: id },
    modelList: [{ id, name: id, provider: "p" }],
    defaultModel: null,
    defaultThinkingLevel: null,
    thinkingLevels: {},
    thinkingLevelMaps: {},
    thinkingLevelPins: {},
  });

  await loadModelsWithCache("/workspace/a", async () => makeCatalog("a1"));
  await loadModelsWithCache("/workspace/b", async () => makeCatalog("b1"));
  assert.deepEqual(getCachedModelsCwds(), ["/workspace/b", "/workspace/a"]);

  // Fresh entry is NOT reloaded during warmModelsWithCache
  let warmCalls = 0;
  const freshWarm = await warmModelsWithCache("/workspace/a", async () => {
    warmCalls += 1;
    return makeCatalog("a2");
  });
  assert.equal(warmCalls, 0);
  assert.equal(freshWarm.modelList[0].id, "a1");

  // Expired (but within SWR window) entry IS refreshed synchronously by warmModelsWithCache so TTL extends
  globalThis.__piModelsCacheState.entries.get("/workspace/a").expiresAt = Date.now() - 5;
  const refreshedWarm = await warmModelsWithCache("/workspace/a", async () => {
    warmCalls += 1;
    return makeCatalog("a2");
  });
  assert.equal(warmCalls, 1);
  assert.equal(refreshedWarm.modelList[0].id, "a2");
  assert.ok(globalThis.__piModelsCacheState.entries.get("/workspace/a").expiresAt > Date.now() + 30_000);

  invalidateModelsCache();
  assert.equal(invalidatedCount, 1);
  unsub();
  invalidateModelsCache();
  assert.equal(invalidatedCount, 1);
});

test("TrashConfirmIconButton renders crisp vector trash icon with zero visible text in idle, confirming, and busy states", async () => {
  const { TrashConfirmIconButton } = await jiti.import("../components/TrashConfirmIconButton.tsx");

  const stripTags = (html) => html.replace(/<[^>]+>/g, "").trim();

  const idleHtml = renderToString(
    React.createElement(TrashConfirmIconButton, {
      confirmId: "tag-1",
      confirming: false,
      idleLabel: "删除标签「订单」",
      confirmLabel: "再次点击确认删除标签「订单」",
    }),
  );
  assert.equal(stripTags(idleHtml), "");
  assert.match(idleHtml, /class="pi-icon-delete-btn"/);
  assert.doesNotMatch(idleHtml, /is-confirming/);
  assert.match(idleHtml, /aria-label="删除标签「订单」"/);
  assert.match(idleHtml, /data-inline-confirm-id="tag-1"/);
  assert.match(idleHtml, /<svg[^>]*viewBox="0 0 24 24"/);

  const confirmHtml = renderToString(
    React.createElement(TrashConfirmIconButton, {
      confirmId: "tag-1",
      confirming: true,
      idleLabel: "删除标签「订单」",
      confirmLabel: "再次点击确认删除标签「订单」",
    }),
  );
  assert.equal(stripTags(confirmHtml), "");
  assert.match(confirmHtml, /class="pi-icon-delete-btn is-confirming"/);
  const dupHtml = renderToString(React.createElement(TrashConfirmIconButton, { confirmId: "tag-1", confirming: true, className: "is-confirming custom-slot", idleLabel: "删除", confirmLabel: "确认删除" }));
  assert.match(dupHtml, /class="pi-icon-delete-btn is-confirming custom-slot"/);
  assert.match(confirmHtml, /aria-label="再次点击确认删除标签「订单」"/);

  const busyHtml = renderToString(
    React.createElement(TrashConfirmIconButton, {
      confirmId: "tag-1",
      confirming: false,
      busy: true,
      idleLabel: "删除",
      confirmLabel: "确认删除",
      busyLabel: "正在删除…",
    }),
  );
  assert.equal(stripTags(busyHtml), "");
  assert.match(busyHtml, /class="pi-icon-delete-btn is-confirming"/);
  assert.match(busyHtml, /aria-label="正在删除…"/);
});

test("legacy Settings and Account delete buttons use TrashConfirmIconButton + solid red #dc2626 confirming CSS", async () => {
  const [globalsCss, settingsCss, codexEngineSrc, instSrc] = await Promise.all([
    read("app/globals.css"),
    read("app/settings.css"),
    read("lib/execution-engines/codex-native-engine.ts"),
    read("instrumentation-node.ts"),
  ]);

  for (const css of [globalsCss, settingsCss]) {
    assert.match(css, /button\.pi-icon-delete-btn\.is-confirming[\s\S]*?background:\s*#dc2626;[\s\S]*?color:\s*#ffffff;/);
  }

  assert.match(codexEngineSrc, /PROBE_CACHE_SWR_MS/);
  assert.match(codexEngineSrc, /SESSION_CACHE_SWR_MS/);
  assert.match(codexEngineSrc, /cachedActiveSessions/);
  assert.match(codexEngineSrc, /cachedArchivedSessions/);
  assert.match(codexEngineSrc, /getInFlightSharedPoolMaps/);
  assert.match(instSrc, /warmPiModelsForCwds/);
  assert.match(instSrc, /warmNativeCodexDiscoveryCaches/);

  const upgradedComponents = [
    "components/settings/TagsSettingsPanel.tsx",
    "components/settings/PiArchivedSessionsTab.tsx",
    "components/CodexArchivedPanel.tsx",
    "components/settings/UsersSettingsPanel.tsx",
    "components/account-permissions/UsersTab.tsx",
    "components/account-permissions/GroupsTab.tsx",
    "components/AgentsConfig.tsx",
    "components/models-config/ModelsConfigFields.tsx",
    "components/models-config/ProviderDetail.tsx",
    "components/models-config/ModelDetail.tsx",
    "components/PluginsConfig.tsx",
  ];
  for (const rel of upgradedComponents) {
    const src = await read(rel);
    assert.match(src, /TrashConfirmIconButton/, `${rel} should use TrashConfirmIconButton`);
    assert.match(src, /useInlineConfirm/, `${rel} should use useInlineConfirm`);
  }
});
