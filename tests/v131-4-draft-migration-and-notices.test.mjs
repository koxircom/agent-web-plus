import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  clearDraft,
  getDraft,
  migrateIdentifiedDraft,
  recoverIdentifiedDraft,
  rekeyDraft,
  setDraft,
} = await jiti.import("../lib/draft-store.ts");
const { NoticeShelf } = await jiti.import("../components/NoticeShelf.tsx");
const {
  ACTION_NOTICE_VISIBLE_MS,
  MAX_NOTICES,
  NOTICE_VISIBLE_MS,
  WARNING_NOTICE_VISIBLE_MS,
  noticeReducer,
} = await jiti.import("../hooks/use-agent-session/session-types-and-utils.ts");
const client = await jiti.import("../lib/agent-client.ts");
const outbox = await jiti.import("../lib/prompt-submissions.ts");
const { pendingSessionInfo } = await jiti.import("../lib/session-catalog-client.ts");

function installFakeIndexedDb(initialRecords = new Map()) {
  const previousIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const store = new Map(initialRecords);

  const runAsync = (fn) => queueMicrotask(fn);

  const fakeIdb = {
    open() {
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      const db = {
        createObjectStore() {},
        close() {},
        transaction() {
          let aborted = false;
          const pendingWrites = [];
          const tx = {
            oncomplete: null,
            onabort: null,
            onerror: null,
            abort() {
              aborted = true;
              pendingWrites.length = 0;
              runAsync(() => tx.onabort?.());
            },
            objectStore() {
              let inflight = 0;
              const maybeFinish = () => {
                if (inflight !== 0 || aborted) return;
                for (const [k, v] of pendingWrites) store.set(k, structuredClone(v));
                pendingWrites.length = 0;
                tx.oncomplete?.();
              };
              return {
                get(key) {
                  inflight++;
                  const getReq = { result: undefined, onsuccess: null, onerror: null };
                  runAsync(() => {
                    getReq.result = store.has(key) ? structuredClone(store.get(key)) : undefined;
                    getReq.onsuccess?.();
                    inflight--;
                    maybeFinish();
                  });
                  return getReq;
                },
                put(row) {
                  pendingWrites.push([row.key, row]);
                },
              };
            },
          };
          return tx;
        },
      };
      req.result = db;
      runAsync(() => req.onsuccess?.());
      return req;
    },
  };

  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIdb });
  return {
    store,
    restore() {
      if (previousIdb) Object.defineProperty(globalThis, "indexedDB", previousIdb);
      else delete globalThis.indexedDB;
    },
  };
}

function withStorage(disabledCache = false) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const map = new Map();
  if (disabledCache) map.set("pi-enh-plugin-composer-draft-cache", "false");
  const storage = {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.get(String(k)) ?? null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "http://127.0.0.1:30141" },
      sessionStorage: storage,
      addEventListener() {},
      removeEventListener() {},
    },
  });
  return () => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else delete globalThis.localStorage;
  };
}

test("migrateIdentifiedDraft reconciles reused initial key with stale IDB record and rekeyed owner", async () => {
  const restoreStorage = withStorage(false);
  const initialKey = "new:initial:/workspace/v1314-reuse:/workspace/v1314-reuse";
  const targetSid = "session-v1314-reused-1";
  const fake = installFakeIndexedDb(new Map([
    [initialKey, { key: initialKey, revision: 4, draft: { value: "stale leftover", images: [] }, operations: [] }],
  ]));
  try {
    setDraft(initialKey, { value: "", images: [] });
    rekeyDraft(`parked-new:/workspace/v1314-reuse`, initialKey);
    const moved = await migrateIdentifiedDraft(initialKey, targetSid);
    assert.deepEqual(moved, { value: "", images: [] });
    assert.equal(fake.store.get(targetSid)?.revision, 2);
    assert.equal(fake.store.get(initialKey)?.revision, 6);
  } finally {
    clearDraft(initialKey);
    clearDraft(targetSid);
    fake.restore();
    restoreStorage();
  }
});

test("migrateIdentifiedDraft and recoverIdentifiedDraft succeed when composer-draft-cache is disabled and with inline-text files", async () => {
  const restoreStorage = withStorage(true);
  const prevKey = "new:disabled-cache:/workspace/v1314-disabled";
  const nextSid = "session-v1314-disabled-cache";
  const fake = installFakeIndexedDb();
  try {
    const inlineFile = {
      id: "inline-1",
      name: "snippet.ts",
      size: 24,
      type: "text/plain",
      kind: "inline-text",
      textContent: "export const x = 1;",
      inlineLanguage: "typescript",
      previewUrl: "blob:http://localhost/inline-1",
      status: "ready",
    };
    setDraft(prevKey, { value: "keep text", images: [], files: [inlineFile] });
    const moved = await migrateIdentifiedDraft(prevKey, nextSid);
    assert.ok(moved, "migrateIdentifiedDraft must succeed when composer-draft-cache is disabled");
    assert.equal(moved.value, "keep text");
    assert.equal(moved.files?.[0]?.textContent, "export const x = 1;");

    const recovered = await recoverIdentifiedDraft(
      nextSid,
      { server: "http://127.0.0.1:30141", session: nextSid, request: "req-1", operation: "rejected-to-draft-v1" },
      { value: "restored message", images: [] },
    );
    assert.ok(recovered, "recoverIdentifiedDraft must succeed when composer-draft-cache is disabled");
    assert.match(recovered.value, /restored message/);
  } finally {
    clearDraft(prevKey);
    clearDraft(nextSid);
    fake.restore();
    restoreStorage();
  }
});

test("runSessionSend rollback on failed pre-dispatch migration emits single warning and clears agentRunning", async t => {
  const source = readFileSync(new URL("../hooks/useAgentSession.ts", import.meta.url), "utf8");
  const sendSource = readFileSync(new URL("../hooks/use-agent-session/runSessionSend.ts", import.meta.url), "utf8");
  const sendActionSource = sendSource
    .slice(sendSource.indexOf("export async function runSessionSendAction"))
    .replace("export async function runSessionSendAction", "async function runSessionSendAction");
  const helper = readFileSync(new URL("../lib/prompt-preparation.ts", import.meta.url), "utf8")
    .replace("export function", "function");
  const extract = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
  const code = stripTypeScriptTypes(
    helper + "\n" + sendActionSource + "\n" + extract("  const handleSend = useCallback", "  const executeBash = useCallback")
  ) + "\n({handleSend})";

  const oldWindow = globalThis.window;
  const oldFetch = globalThis.fetch;
  const oldIndexedDB = globalThis.indexedDB;
  const storage = new Map();
  let reconcileCalls = 0;
  let promptPosts = 0;
  globalThis.window = {
    sessionStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  };
  delete globalThis.indexedDB;
  globalThis.fetch = async (_url, opts = {}) => {
    if (opts.method === "POST" && JSON.parse(opts.body).type === "prompt") promptPosts++;
    return Response.json({ success: true });
  };

  t.after(() => {
    for (const row of outbox.getPendingPromptSubmissions()) {
      outbox.releasePromptSubmission(row.requestId, row.sessionId);
    }
    globalThis.window = oldWindow;
    globalThis.fetch = oldFetch;
    globalThis.indexedDB = oldIndexedDB;
  });

  const ref = (current) => ({ current });
  const state = { messages: [], notices: [], restored: [], running: false, phase: null, closed: 0 };
  const sid = "synthetic-migration-fail-sid";
  const scope = {
    crypto: webcrypto,
    AbortController,
    DOMException,
    Promise,
    useCallback: (f) => f,
    executionEngine: "pi",
    isNew: true,
    newSessionCwd: "/synthetic",
    newSessionDraftKey: "new:initial:/synthetic",
    newSessionModel: null,
    pendingSessionInfo,
    onSessionSubmissionChange() {},
    session: null,
    composerDraftKey: "new:initial:/synthetic",
    assistantRunIdentityRef: ref(null),
    dataRef: ref(null),
    activeLeafIdRef: ref(null),
    assistantRunIdentityFor: () => null,
    newSessionModelOverrideRef: ref(null),
    pendingNewSessionSettingsPromiseRef: ref(null),
    bindUserMessageIdentity() {},
    AgentCommandError: client.AgentCommandError,
    isPromptRejectedError: client.isPromptRejectedError,
    sessionHookMountedRef: ref(true),
    newSessionPromotedRef: ref(false),
    restoreDraftSubmission() {},
    agentRunningRef: ref(false),
    bashRunningRef: ref(false),
    sessionIdRef: ref(null),
    ensuringNewSessionRef: ref(null),
    promptRunIdRef: ref(0),
    rpcPromptPendingRef: ref(false),
    optimisticUserMessageRef: ref(null),
    entryIdsRef: ref([]),
    pendingScrollToUserRef: ref(false),
    preparationRef: ref(null),
    stopRequestedRef: ref(false),
    stopInFlightRef: ref(null),
    executeBashRef: ref(null),
    ensureNewSession: async () => { scope.sessionIdRef.current = sid; return sid; },
    maintainEventsConnected() {},
    sendAgentCommand: client.sendAgentCommand,
    getPendingPromptSubmissions: outbox.getPendingPromptSubmissions,
    confirmPromptRecoveryStored: outbox.confirmPromptRecoveryStored,
    releasePromptSubmission: outbox.releasePromptSubmission,
    restoreRejectedIdentity: async () => {
      state.notices.push({ type: "warning", message: "草稿恢复尚未确认；原始消息仍保留，请勿重复发送。" });
      return false;
    },
    opts: { chatInputRef: { current: { migrateDraft: async () => false } } },
    resolveComposerDraftKey: (k) => k,
    restoreSubmission: (...args) => { state.restored.push(args); },
    setMessages: (update) => { state.messages = update(state.messages); },
    setAgentRunning: (value) => { state.running = value; },
    setBashRunning() {},
    setPendingBash() {},
    setStopRequested() {},
    setAgentPhase: (p) => { state.phase = p; },
    setPromptAnchorActive() {},
    setPromptScrollRevision() {},
    setPendingModel() {},
    dispatch() {},
    bumpSessionEpoch() {},
    cancelEventStreamGrace() {},
    markOptimisticUserMessage() {},
    userMessageKey: () => "synthetic",
    promoteNewSession() {},
    waitForPromptSettlement() {},
    reconcileAgentState: () => { reconcileCalls++; },
    loadSession: async () => {},
    closeEvents() { state.closed++; },
    addNotice: (notice) => state.notices.push(notice),
    isPromptRejectedError: client.isPromptRejectedError,
    console,
  };

  const { handleSend } = vm.runInNewContext(code, scope);
  await handleSend("hello world");

  assert.equal(promptPosts, 0);
  assert.equal(reconcileCalls, 0, "must synchronously reset running state instead of waiting on reconcileAgentState");
  assert.equal(state.running, false);
  assert.equal(scope.agentRunningRef.current, false);
  assert.equal(state.phase, null);
  assert.equal(scope.preparationRef.current, null);
  assert.equal(state.restored.length, 1);
  assert.equal(state.restored[0][0], "hello world");
  assert.equal(state.restored[0][2], "new:initial:/synthetic");
  assert.equal(outbox.getPendingPromptSubmissions().length, 0, "local un-staged submission must be released");
  assert.equal(state.notices.length, 1, "must emit exactly ONE warning instead of triple-notice cascade");
  assert.equal(state.notices[0].type, "warning");
});

test("noticeReducer deduplicates active messages, escalates severity, and caps at MAX_NOTICES", () => {
  assert.equal(MAX_NOTICES, 3);
  assert.equal(NOTICE_VISIBLE_MS, 5000);
  assert.equal(WARNING_NOTICE_VISIBLE_MS, 8000);
  assert.equal(ACTION_NOTICE_VISIBLE_MS, 15000);

  let state = { visible: [], pending: [] };
  state = noticeReducer(state, { type: "add", notice: { id: "1", type: "warning", message: "会话草稿迁移尚未确认" } });
  state = noticeReducer(state, { type: "add", notice: { id: "2", type: "error", message: "会话草稿迁移尚未确认", recovery: "session" } });
  state = noticeReducer(state, { type: "add", notice: { id: "3", type: "warning", message: "  会话草稿迁移尚未确认  " } });

  assert.equal(state.visible.length, 1);
  assert.equal(state.pending.length, 0);
  assert.equal(state.visible[0].type, "error");
  assert.equal(state.visible[0].recovery, "session");
  assert.equal(state.visible[0].count, 3);

  state = noticeReducer(state, { type: "add", notice: { id: "4", type: "info", message: "B" } });
  state = noticeReducer(state, { type: "add", notice: { id: "5", type: "info", message: "C" } });
  state = noticeReducer(state, { type: "add", notice: { id: "6", type: "info", message: "D" } });
  assert.equal(state.visible.length, 3);
  assert.equal(state.visible[0].exiting, true);
  assert.equal(state.pending.length, 1);
});

test("NoticeShelf renders compact cards with dedup count, collapsed recovery on errors, and no uncollapsed problem-copy wall on warnings", () => {
  const warningHtml = renderToStaticMarkup(
    React.createElement(NoticeShelf, {
      floating: true,
      onDismiss() {},
      notices: [{ id: "w1", type: "warning", message: "新建会话初始化未完成，内容已退回输入框，请重试发送。", count: 2 }],
    }),
  );
  assert.match(warningHtml, /data-pi-notice-copy="true"/);
  assert.match(warningHtml, /data-pi-notice-count="2"/);
  assert.doesNotMatch(warningHtml, /查看处理方式/);
  assert.doesNotMatch(warningHtml, /复制问题信息/);

  const errorHtml = renderToStaticMarkup(
    React.createElement(NoticeShelf, {
      floating: true,
      onDismiss() {},
      onRefresh() {},
      notices: [{ id: "e1", type: "error", message: "连接失败", recovery: "session" }],
    }),
  );
  assert.match(errorHtml, /刷新会话状态/);
  assert.match(errorHtml, /<details><summary[^>]*>查看处理方式<\/summary>/);
});
