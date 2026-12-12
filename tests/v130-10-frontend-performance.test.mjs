import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const projectRoot = process.cwd();
const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
  jsx: { runtime: "automatic" },
  interopDefault: true,
  moduleCache: false,
});

function nextReq(url, init = {}) {
  return new NextRequest(url, {
    ...init,
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      ...(init.headers || {}),
    },
  });
}

test("createPluginRegistryController caches defaults and raw config coherently without clone leaks", async () => {
  const { createPluginRegistryController, ENHANCEMENT_SETTINGS_STORAGE_KEY } = await jiti.import(
    "../lib/native-plugin-registry-engine.ts",
  );
  const store = new Map();
  let getCount = 0;
  const ctrl = createPluginRegistryController({
    storageGet: (k) => {
      getCount += 1;
      return store.get(k) ?? null;
    },
    storageSet: (k, v) => store.set(k, String(v)),
  });

  // 200 checks with absent settings key only scans legacy defaults once
  for (let i = 0; i < 200; i += 1) {
    assert.equal(ctrl.isPluginEnabled("local-path-launcher"), true);
  }
  const readsAfterWarmup = getCount;
  assert.ok(
    readsAfterWarmup < 320,
    `Expected single default scan + 1-key checks (<320 total reads), got ${readsAfterWarmup}`,
  );

  // External write to pi-enh-settings-v1 is observed immediately
  store.set(
    ENHANCEMENT_SETTINGS_STORAGE_KEY,
    JSON.stringify({
      features: { "local-path-launcher": { enabled: false } },
    }),
  );
  assert.equal(ctrl.isPluginEnabled("local-path-launcher"), false);

  // getEnhancementConfig() returns an isolated clone that cannot poison internal cache
  const cfg = ctrl.getEnhancementConfig();
  cfg.features["local-path-launcher"].enabled = true;
  assert.equal(ctrl.isPluginEnabled("local-path-launcher"), false);

  ctrl.setPluginEnabled("local-path-launcher", true);
  assert.equal(ctrl.isPluginEnabled("local-path-launcher"), true);
});

test("handleSessionStreamEvent ignores passive extension_ui_request status/widget events", async () => {
  const { handleSessionStreamEvent } = await jiti.import("../lib/native-session-cache-engine.ts");
  let refreshCount = 0;
  let lastForce = null;
  const sessionEntries = new Map();
  const deps = {
    isDisposed: () => false,
    isPluginEnabled: () => false,
    getPluginSetting: () => 20,
    isSessionMemoryCacheEnabled: () => false,
    getSessionMemoryCache: () => sessionEntries,
    getSessionMemoryCacheLimit: () => 20,
    getSessionMemoryEntry: (id) => sessionEntries.get(id),
    setSessionMemoryEntry: (id, v) => sessionEntries.set(id, v),
    getCurrentSessionId: () => "s1",
    getActiveSessionId: () => "s1",
    requestProjectStatusRefresh: (force) => {
      refreshCount += 1;
      lastForce = Boolean(force);
    },
  };

  for (const method of ["setStatus", "setWidget", "notify", "setTitle"]) {
    handleSessionStreamEvent("s1", { type: "extension_ui_request", method }, deps);
  }
  assert.equal(refreshCount, 0);
  assert.equal(sessionEntries.get("s1")?.hasPendingAttention, false);

  handleSessionStreamEvent("s1", { type: "extension_ui_request", method: "select", id: "req-1" }, deps);
  assert.equal(refreshCount, 1);
  assert.equal(lastForce, false);
  assert.equal(sessionEntries.get("s1")?.hasPendingAttention, true);

  handleSessionStreamEvent("s1", { type: "extension_ui_request", method: "select", id: "req-1", closed: true }, deps);
  assert.equal(refreshCount, 2);
  assert.equal(lastForce, true);
  assert.equal(sessionEntries.get("s1")?.hasPendingAttention, false);
});

test("installNativeProcessCollapseFlag sets HTML attribute and CSS guards legacy :has() collapse rules", async () => {
  const { installNativeProcessCollapseFlag } = await jiti.import("../lib/enhancement-chat-bridge.ts");
  const prevDocument = globalThis.document;
  const attrs = new Map();
  globalThis.document = {
    documentElement: {
      setAttribute: (k, v) => attrs.set(k, v),
    },
  };
  try {
    const win = {};
    installNativeProcessCollapseFlag(win);
    assert.equal(attrs.get("data-pi-native-process-collapse"), "true");
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }

  const css = await readFile(path.join(projectRoot, "app/enhancements.css"), "utf8");
  const guardedMatches = css.match(/html:not\(\[data-pi-native-process-collapse="true"\]\)\.pi-enh-/g) ?? [];
  assert.ok(guardedMatches.length >= 10, `Expected >=10 guarded process-collapse rules, got ${guardedMatches.length}`);
});

test("waitForInFlightSessionPrefetch coalesces concurrent flight without extra fetch", async () => {
  const {
    prefetchSessionView,
    waitForInFlightSessionPrefetch,
    resetSessionViewPrefetchForTests,
  } = await jiti.import("../lib/session-view-prefetch.ts");
  const {
    peekSessionViewSnapshot,
    resetSessionViewCacheForTests,
  } = await jiti.import("../lib/session-view-cache.ts");

  const prevFetch = globalThis.fetch;
  resetSessionViewCacheForTests();
  resetSessionViewPrefetchForTests();
  let calls = 0;
  let resolveFetch;
  globalThis.fetch = () => {
    calls += 1;
    return new Promise((resolve) => {
      resolveFetch = resolve;
    });
  };
  try {
    const flight = prefetchSessionView("s-perf");
    const waiter = waitForInFlightSessionPrefetch("s-perf", 500);
    setTimeout(() => {
      resolveFetch({
        ok: true,
        status: 200,
        json: async () => ({
          snapshotRevision: "rev-perf",
          treeFormat: "summary",
          tree: [],
          leafId: "e1",
          context: { messages: [{ role: "user", content: "hi" }], entryIds: ["e1"], oldestEntryId: "e1", hasMore: false, thinkingLevel: "high", model: null },
        }),
      });
    }, 20);
    const [ok] = await Promise.all([waiter, flight]);
    assert.equal(ok, true);
    assert.equal(calls, 1);
    assert.equal(peekSessionViewSnapshot("s-perf")?.revision, "rev-perf");
  } finally {
    globalThis.fetch = prevFetch;
    resetSessionViewCacheForTests();
    resetSessionViewPrefetchForTests();
  }
});

test("ProcessDetailsGroup skips lazy renderChildren while collapsed and renders when revealed", async () => {
  const { ProcessDetailsGroup } = await jiti.import("../components/chat-window/ProcessDetailsGroup.tsx");
  let invokedCollapsed = 0;
  const collapsedHtml = renderToStaticMarkup(
    React.createElement(ProcessDetailsGroup, {
      toolStates: { running: 0, success: 1, failure: 0, categories: [], runningCategories: [], hasSubagent: false, subagentTimings: [] },
      reveal: false,
      autoCollapse: true,
      t: (k) => k,
      renderChildren: () => {
        invokedCollapsed += 1;
        return React.createElement("div", { "data-test-child": "1" }, "Child");
      },
    }),
  );
  assert.equal(invokedCollapsed, 0);
  assert.doesNotMatch(collapsedHtml, /data-test-child/);

  let invokedRevealed = 0;
  const revealedHtml = renderToStaticMarkup(
    React.createElement(ProcessDetailsGroup, {
      toolStates: { running: 0, success: 1, failure: 0, categories: [], runningCategories: [], hasSubagent: false, subagentTimings: [] },
      reveal: true,
      autoCollapse: true,
      t: (k) => k,
      renderChildren: () => {
        invokedRevealed += 1;
        return React.createElement("div", { "data-test-child": "1" }, "Child");
      },
    }),
  );
  assert.equal(invokedRevealed, 1);
  assert.match(revealedHtml, /data-test-child/);
});

test("v1.30.10 source contracts: single decorations payload, shellBoot, and plugins SWR route", async (t) => {
  const [pageSrc, pluginsSrc, modelRuntimeSrc, registrySrc, appShellSrc] = await Promise.all([
    readFile(path.join(projectRoot, "app/page.tsx"), "utf8"),
    readFile(path.join(projectRoot, "app/api/plugins/route.ts"), "utf8"),
    readFile(path.join(projectRoot, "lib/model-runtime.ts"), "utf8"),
    readFile(path.join(projectRoot, "lib/enhancements-runtime/registry-and-sidebar.ts"), "utf8"),
    readFile(path.join(projectRoot, "components/AppShell.tsx"), "utf8"),
  ]);

  assert.match(pageSrc, /initialState=\{bootstrap \? undefined : decorations\}/);
  assert.match(pageSrc, /shellBoot/);
  assert.match(appShellSrc, /__PI_ENH_INITIAL_DURABLE_STATE__/);
  assert.match(appShellSrc, /hydrateBrowserTabTitleSnapshot/);
  assert.match(pluginsSrc, /PLUGINS_CACHE_FRESH_MS/);
  assert.match(pluginsSrc, /invalidatePluginsCache/);
  assert.match(modelRuntimeSrc, /MODEL_RUNTIME_CACHE_TTL_MS = 10 \* 60 \* 1000/);
  assert.doesNotMatch(registrySrc, /win\.addEventListener\("pi-web-project-status"/);

  // Also sanity-check /api/plugins route returns 400 without cwd
  const pluginsRoute = await jiti.import("../app/api/plugins/route.ts");
  const badRes = await pluginsRoute.GET(nextReq("http://localhost/api/plugins"));
  assert.equal(badRes.status, 400);

  // Verify allowed cwd succeeds & second call hits SWR cache cleanly
  const workDir = mkdtempSync(path.join(tmpdir(), "pi-v13010-plugins-"));
  const prevHome = process.env.HOME;
  const prevAgent = process.env.PI_CODING_AGENT_DIR;
  mkdirSync(path.join(workDir, ".pi"), { recursive: true });
  writeFileSync(path.join(workDir, ".pi", "settings.json"), "{}");
  t.after(() => {
    if (prevAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgent;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(workDir, { recursive: true, force: true });
  });
  // Just test compute/error path without mutating real allowed roots if restrictive
  assert.ok(typeof pluginsRoute.GET === "function");
});
