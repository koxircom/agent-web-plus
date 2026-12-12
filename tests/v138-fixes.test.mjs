import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: "export default new Proxy({}, { get: (_, key) => String(key) });",
    };
  },
});

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  createRuntimeSyncTabId,
  createRuntimeVersionSyncManager,
  deriveRuntimeVersionState,
} = await jiti.import("@/lib/runtime-version-sync");
const { VersionStaleBanner } = await jiti.import("@/components/VersionStaleBanner");
const { classifyNotice } = await jiti.import("@/lib/notice-classifier");
const { NoticeShelf } = await jiti.import("@/components/NoticeShelf");

test("next.config.ts configures private no-store cache-control for / without weakening static assets", () => {
  const src = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
  assert.match(src, /source:\s*"\/"[\s\S]*?private,\s*no-cache,\s*no-store,\s*max-age=0,\s*must-revalidate/);
  assert.match(src, /source:\s*"\/pi-web-assets\/:path\*"[\s\S]*?immutable/);
});

test("createRuntimeSyncTabId falls back cleanly when crypto.randomUUID is unavailable", () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
  try {
    const id = createRuntimeSyncTabId();
    assert.match(id, /^tab-/);
  } finally {
    if (desc) Object.defineProperty(globalThis, "crypto", desc);
  }
});

test("runtime-version-sync handles pageshow persisted BFCache checks and cross-tab BroadcastChannel/localStorage sync", async () => {
  const storageMap = new Map();
  const channelMessages = [];
  const winListeners = new Map();
  const docListeners = new Map();
  let fetchCalls = 0;

  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: (k) => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v) } };
  try {
    const manager = createRuntimeVersionSyncManager({
      senderId: "tab-a",
      fetchVersion: async () => {
        fetchCalls += 1;
        return "1.38.0";
      },
      createChannel: () => ({
        postMessage: (data) => channelMessages.push(data),
        addEventListener: () => {},
        removeEventListener: () => {},
        close: () => {},
      }),
      storage: {
        getItem: (k) => storageMap.get(k) ?? null,
        setItem: (k, v) => storageMap.set(k, v),
      },
      addWindowListener: (type, handler) => winListeners.set(type, handler),
      removeWindowListener: (type) => winListeners.delete(type),
      addDocumentListener: (type, handler) => docListeners.set(type, handler),
      removeDocumentListener: (type) => docListeners.delete(type),
      isDocumentHidden: () => false,
    });

    const unsub = manager.subscribe(() => {}, "1.37.9");
    await winListeners.get("pageshow")({ persisted: true });
    assert.equal(fetchCalls, 1);
    assert.equal(manager.getSnapshot().serverVersion, "1.38.0");
    assert.equal(channelMessages.some((m) => m.type === "version-observed" && m.version === "1.38.0"), true);

    const state = deriveRuntimeVersionState(manager.getSnapshot(), "1.37.9");
    assert.equal(state.stale, true);

    // Peer reload broadcast from another tab via storage event
    manager.handlePeerEvent(
      JSON.stringify({ type: "reload-requested", version: "1.38.1", timestamp: Date.now(), senderId: "tab-b" }),
      "1.37.9",
    );
    assert.equal(manager.getSnapshot().reloadRequestedByPeer, true);
    assert.equal(manager.getSnapshot().serverVersion, "1.38.1");
    unsub();
  } finally {
    globalThis.window = originalWindow;
  }
});

test("VersionStaleBanner renders only when server version differs from current page version", () => {
  const cleanHtml = renderToStaticMarkup(
    React.createElement(VersionStaleBanner, { currentVersion: "1.38.0", initialServerVersion: "1.38.0" }),
  );
  assert.equal(cleanHtml, "");

  const staleHtml = renderToStaticMarkup(
    React.createElement(VersionStaleBanner, { currentVersion: "1.37.9", initialServerVersion: "1.38.0" }),
  );
  assert.match(staleHtml, /data-version-stale-banner="true"/);
  assert.match(staleHtml, /发现新版本 v1\.38\.0/);
  assert.match(staleHtml, /立即刷新/);
});

test("notice-classifier suppresses stale extension ctx and NAS guard noise while preserving actionable model/auth/network errors", () => {
  const staleNotice = {
    id: "n-stale",
    type: "error",
    message: "This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession().",
  };
  assert.equal(classifyNotice(staleNotice).tier, "internal-debug");
  assert.equal(classifyNotice(staleNotice).suppressShelf, true);

  const nasNotice = {
    id: "n-nas",
    type: "error",
    message: "已拦截可能导致卡死或损害 NAS 的高危操作",
  };
  assert.equal(classifyNotice(nasNotice).suppressShelf, true);

  const quietNotice = {
    id: "n-ttsr",
    type: "error",
    message: "TTSR 规则已拦截并注入纠偏：prefer-rg",
  };
  assert.equal(classifyNotice(quietNotice).tier, "internal-quiet");
  assert.equal(classifyNotice(quietNotice).suppressRecoveryWall, true);

  const authError = {
    id: "n-auth",
    type: "error",
    message: "401 Unauthorized: Invalid API key",
    recovery: "connection",
  };
  assert.equal(classifyNotice(authError).tier, "actionable-error");
  assert.equal(classifyNotice(authError).suppressShelf, false);
  assert.equal(classifyNotice(authError).suppressRecoveryWall, false);

  const suppressedShelfHtml = renderToStaticMarkup(
    React.createElement(NoticeShelf, {
      notices: [staleNotice, nasNotice],
      onDismiss() {},
    }),
  );
  assert.equal(suppressedShelfHtml, "");

  const mixedShelfHtml = renderToStaticMarkup(
    React.createElement(NoticeShelf, {
      notices: [staleNotice, quietNotice, authError],
      onDismiss() {},
    }),
  );
  assert.doesNotMatch(mixedShelfHtml, /extension ctx is stale/);
  assert.match(mixedShelfHtml, /TTSR 规则已拦截/);
  assert.match(mixedShelfHtml, /401 Unauthorized: Invalid API key/);
  assert.match(mixedShelfHtml, /打开连接设置/);
});
