import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const projectRoot = process.cwd();
const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
  jsx: { runtime: "automatic" },
  interopDefault: true,
  moduleCache: false,
});

test("resizeChatInputTextarea fast-paths single-line growth in live browser without destructive auto reset", () => {
  const source = ts.createSourceFile(
    "chat-input-helpers.tsx",
    readFileSync(new URL("../components/chat-input/chat-input-helpers.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const declaration = source.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === "resizeChatInputTextarea",
  );
  assert.ok(declaration, "resizeChatInputTextarea declaration exists");
  const script = new Script(
    ts.transpileModule(declaration.getText(source), {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText,
  );

  let styleCalls = 0;
  const metrics = {
    paddingTop: "4px",
    paddingBottom: "4px",
    borderTopWidth: "1px",
    borderBottomWidth: "1px",
    lineHeight: "24px",
    fontSize: "15px",
  };
  const context = {
    exports: {},
    document: { documentElement: { style: { getPropertyValue: () => "15px" } } },
    getComputedStyle: () => {
      styleCalls += 1;
      return metrics;
    },
  };
  script.runInNewContext(context);
  const resize = context.exports.resizeChatInputTextarea;

  const styleWrites = [];
  let heightValue = "auto";
  const textarea = {
    value: "a",
    clientWidth: 400,
    clientHeight: 34,
    scrollHeight: 32,
    style: {
      get height() { return heightValue; },
      set height(v) { styleWrites.push(v); heightValue = v; },
    },
    closest: (sel) => (sel === ".chat-composer-card" ? { dataset: {} } : null),
  };

  resize(textarea);
  assert.equal(heightValue, "34px");
  assert.equal(styleCalls, 1);

  styleWrites.length = 0;
  textarea.value = "ab";
  resize(textarea);
  assert.equal(styleWrites.length, 0, "single-line growth inside existing height avoids auto reset and style writes");
  assert.equal(styleCalls, 1, "does not re-run getComputedStyle on single-line fast path");

  textarea.value = "ab\ncd";
  textarea.scrollHeight = 56;
  resize(textarea);
  assert.equal(heightValue, "58px", "newline still measures and grows properly");
  assert.equal(styleCalls, 1, "reuses cached metrics when width and font are unchanged");
});

test("CSS selectors avoid global body [style*=...] invalidation and apply contain: style", () => {
  const globalsCss = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const enhCss = readFileSync(new URL("../app/enhancements.css", import.meta.url), "utf8");

  assert.doesNotMatch(globalsCss, /body:has\(\[data-pi-thinking-control\] div\[style\*="position"\]\)/);
  assert.match(globalsCss, /\.chat-content:has\(\[data-pi-thinking-control\] button\[aria-expanded="true"\]\)/);
  assert.match(globalsCss, /\[data-pi-native-message-column\][\s\S]*contain:\s*style;/);
  assert.match(enhCss, /\[data-pi-native-session-scroll="true"\] div:has\(> \.pi-enh-session-row-host/);
  assert.doesNotMatch(enhCss, /html:has\(\.pi-enh-queue-panel:not\(\[hidden\]\)\)/);
});

test("processAgentSessionEvent skips redundant initial connected refreshes once per session and refreshes on reconnect", async () => {
  const { processAgentSessionEvent } = await jiti.import("../hooks/use-agent-session/processAgentEvent.ts");
  let inboxCalls = 0;
  let webCardBumps = 0;
  const sseConnectedOnceRef = { current: null };
  const ctx = {
    sessionIdRef: { current: "sess-1" },
    nativeTaskClockRef: { current: null },
    optimisticUserMessageRef: { current: null },
    extensionUiRevisionRef: { current: 0 },
    agentStateRevisionRef: { current: 0 },
    notifiedPromptRunIdRef: { current: 0 },
    rememberConsumedQueueRequest: () => {},
    stopRequestedRef: { current: false },
    executionEngine: "pi",
    observeNativeTaskStart: () => {},
    recordNativeTaskTiming: () => {},
    syncLiveModel: () => {},
    scheduleEventStreamClose: () => {},
    notifyPromptStage: () => false,
    reconcileAgentState: async () => {},
    setRetryInfo: () => {},
    setIsCompacting: () => {},
    settleUiStage: () => false,
    setContextUsage: () => {},
    setData: () => {},
    loadSession: async () => null,
    sseConnectedOnceRef,
    refreshPromptInbox: async () => { inboxCalls += 1; },
    setWebCardsRevision: () => { webCardBumps += 1; },
    dispatch: () => {},
    agentRunningRef: { current: false },
    sdkAgentActiveRef: { current: false },
    rpcPromptPendingRef: { current: false },
    setAgentRunning: () => {},
    setAgentPhase: () => {},
    cancelEventStreamGrace: () => {},
    setExtensionDialogs: () => {},
    setExtensionCustomUis: () => {},
    assistantRunIdentityRef: { current: null },
    dataRef: { current: null },
    activeLeafIdRef: { current: null },
    promptRunIdRef: { current: 1 },
  };

  processAgentSessionEvent({ type: "connected" }, ctx);
  assert.equal(inboxCalls, 0);
  assert.equal(webCardBumps, 0);
  assert.equal(sseConnectedOnceRef.current, "sess-1");

  processAgentSessionEvent({ type: "connected" }, ctx);
  assert.equal(inboxCalls, 1, "reconnect triggers prompt inbox refresh");
  assert.equal(webCardBumps, 1, "reconnect triggers web card revision bump");
});

test("settings-tab-prefetch deduplicates in-flight reads, caches values, and invalidates by prefix", async () => {
  const {
    fetchCachedSettingsJson,
    readCachedSettingsJson,
    invalidateSettingsPrefetch,
    resetSettingsTabPrefetchForTests,
  } = await jiti.import("../lib/settings-tab-prefetch.ts");

  resetSettingsTabPrefetchForTests();
  const prevFetch = globalThis.fetch;
  let fetches = 0;
  let release;
  globalThis.fetch = () => {
    fetches += 1;
    return new Promise((resolve) => {
      release = () => resolve({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, n: fetches }),
      });
    });
  };
  try {
    const p1 = fetchCachedSettingsJson("/api/plugins?cwd=/w");
    const p2 = fetchCachedSettingsJson("/api/plugins?cwd=/w");
    assert.equal(fetches, 1, "concurrent reads share one in-flight fetch");
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, { ok: true, n: 1 });
    assert.deepEqual(r2, { ok: true, n: 1 });

    const r3 = await fetchCachedSettingsJson("/api/plugins?cwd=/w");
    assert.equal(fetches, 1, "cached hit serves without network fetch");
    assert.deepEqual(r3, { ok: true, n: 1 });
    assert.deepEqual(readCachedSettingsJson("/api/plugins?cwd=/w"), { ok: true, n: 1 });

    invalidateSettingsPrefetch("/api/plugins");
    assert.equal(readCachedSettingsJson("/api/plugins?cwd=/w"), null);
  } finally {
    globalThis.fetch = prevFetch;
    resetSettingsTabPrefetchForTests();
  }
});
