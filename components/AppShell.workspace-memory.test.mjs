import { resolveExecutionEngine } from "../lib/execution-engine-context.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { newSessionUrl } from "../lib/session-navigation.ts";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const chatAreaSource = await readFile(new URL("./app-shell/AppShellChatWindowArea.tsx", import.meta.url), "utf8");
const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("..", import.meta.url)) } });
const draftStore = await jiti.import("../lib/draft-store.ts");
const { buildNewSessionDraftKey, engineOfNewSessionDraftKey, parkedNewSessionDraftKey } = await jiti.import("./app-shell/app-shell-helpers.ts");

function callbackBody(name, nextName, src = source) {
  const start = src.indexOf(`const ${name} = useCallback`);
  const end = src.indexOf(`\n  const ${nextName}`, start);
  assert.notEqual(start, -1, `${name} callback not found`);
  assert.notEqual(end, -1, `${nextName} callback not found after ${name}`);
  return src.slice(start, end);
}

test("explicit context changes invalidate a pending workspace restore", () => {
  const callbacks = [
    ["handleCwdChange", "handleSelectSession"],
    ["handleSelectSession", "handleNewSession"],
    ["handleNewSession", "hydrateSelectedSession"],
    ["handleSessionCreated", "handleAgentEnd"],
    ["handleSessionForked", "handleInitialRestoreDone"],
    ["handleSessionDeleted", "handleOpenFile"],
  ];

  for (const [name, nextName] of callbacks) {
    assert.match(callbackBody(name, nextName), /invalidateWorkspaceRestore\(\);/);
  }
});

test("all active-session transitions share one persistence effect", () => {
  assert.match(source, /setLastOpenSession\(projectKey, selectedSession\.id\)/);
  assert.match(source, /setTabOpenSession\(selectedSession\.id\)/);
  assert.match(source, /setTabOpenNewSession\(newSessionCwd, undefined, executionEngine\)/);
  assert.match(source, /if \(newSessionCwd && executionEngineReady\)/);
});

test("keeps chat scroll positions in page memory by session id", () => {
  assert.match(source, /useRef\(sessionScrollPositions\)/);
  assert.match(source, /positions\.set\(sessionId, position\)/);
  assert.match(chatAreaSource, /initialScrollPosition=\{selectedSession \? sessionScrollPositionsRef\.current\.get\(selectedSession\.id\) \?\? null : null\}/);
  assert.match(chatAreaSource, /onScrollPositionChange=\{handleSessionScrollPositionChange\}/);
  assert.doesNotMatch(source, /localStorage[^\n]*sessionScroll/i);
});

test("switching projects keeps the new-session composer instead of restoring a session", () => {
  const body = callbackBody("handleCwdChange", "handleSelectSession");
  assert.match(body, /if \(currentProject !== newProject\) \{/);
  assert.doesNotMatch(body, /restoreWorkspaceContext\(/);
});

test("dead restoreWorkspaceContext helper is removed from execution engine hook", async () => {
  const engSource = await readFile(new URL("./app-shell/useAppShellExecutionEngine.ts", import.meta.url), "utf8");
  assert.doesNotMatch(engSource, /const restoreWorkspaceContext\b/);
  assert.doesNotMatch(engSource, /getLastOpenSession/);
});

test("New restores the draft after session navigation and project switches", async (t) => {
  const callbacks = [
    callbackBody("handleCwdChange", "handleSelectSession"),
    callbackBody("handleSelectSession", "handleNewSession"),
    callbackBody("handleNewSession", "hydrateSelectedSession"),
  ].join("\n");
  const parkedKeyHelper = "";
  const hookSource = await readFile(new URL("../hooks/useAgentSession.ts", import.meta.url), "utf8");
  const cleanupStart = hookSource.indexOf("    return () => {", hookSource.indexOf("  // Load session on mount"));
  const cleanupEnd = hookSource.indexOf("    // eslint-disable-next-line", cleanupStart);

  for (const rememberedCwd of ["/draft-project", "/draft-project-worktree"]) {
    await t.test(`remembered session cwd: ${rememberedCwd}`, async () => {
      const cwd = "/draft-project";
      const session = { id: "remembered", cwd: rememberedCwd, projectKey: cwd };
      const response = Promise.withResolvers();
      const context = vm.createContext({
        ...draftStore,
        buildNewSessionDraftKey,
        engineOfNewSessionDraftKey,
        parkedNewSessionDraftKey,
        crypto: globalThis.crypto,
        queueMicrotask,
        URLSearchParams,
        window: { location: { pathname: "/", search: "" } },
        replaceSessionUrl() {},
        focusComposerNextFrame() {},
        newSessionUrl,
        resolveExecutionEngine,
        selectedSessionIdRef: { current: null },
        executionEngineRef: { current: "pi" },
        selectedCodexConnectionId: null,
        selectedCodexConnectionIdRef: { current: null },
        connectionQuery: () => "",
        codexSessionConnectionId: () => null,
        initialSessionId: null,
        fetch: () => response.promise,
        getLastOpenSession: (key) => key === cwd ? session.id : null,
        clearLastOpen() {},
        workspaceKeyOf: (value) => value.projectKey ?? value.cwd,
        useCallback: (callback) => callback,
        useEffect() {},
        useLayoutEffect() {},
        useGlobalKeyboardShortcuts() {},
        activeNewSessionDraftKeyRef: { current: buildNewSessionDraftKey("initial", "pi") },
        activeProjectKeyRef: { current: cwd },
        workspaceRestoreTokenRef: { current: 0 },
        navigationIntentRef: { current: 0 },
        suppressCwdBumpRef: { current: null },
        rpcPromptPendingRef: { current: false },
        branchLeafChangeFnRef: { current: null },
        liveFollowFrameRef: { current: null },
        historyRecoveryTimerRef: { current: null },
        historyRecoveryPendingDirtySidRef: { current: null },
        bashRecoveryIdRef: { current: 0 },
        isSessionMemoryCacheEnabled: () => false,
        cancelEventStreamGrace() {},
        closeEvents() {},
        isMobile: false,
        isMobileRef: { current: false },
        activeCwd: cwd,
        activeFileTabId: null,
        newSessionCwd: cwd,
        newSessionDraftId: "initial",
        selectedSession: null,
        sessionCatalog: [],
        sessionKey: 0,
      });
      context.noteSessionNavigation = () => {};
      context.setKeptFileTabIds = () => {};
      context.invalidateWorkspaceRestore = () => context.workspaceRestoreTokenRef.current++;
      context.advanceNavigationIntent = () => ++context.navigationIntentRef.current;
      for (const [setter] of callbacks.matchAll(/\bset[A-Z]\w*(?=\()/g)) {
        const state = setter[3].toLowerCase() + setter.slice(4);
        context[setter] = (value) => {
          context[state] = typeof value === "function" ? value(context[state]) : value;
        };
      }
      vm.runInContext(stripTypeScriptTypes(`${parkedKeyHelper}\n${callbacks}
        globalThis.navigate = { handleCwdChange, handleSelectSession, handleNewSession };
      `), context);
      // Run the actual hook cleanup with the outgoing mount's captured draft key.
      const makeCleanup = vm.runInContext(stripTypeScriptTypes(`((isNew, newSessionDraftKey) => {
        const sessionHookMountedRef = { current: true };
        const newSessionPromotedRef = { current: false };
        const sessionIdRef = { current: null };
        const dataRef = { current: null };
        const messagesRef = { current: [] };
        const entryIdsRef = { current: [] };
        const activeLeafIdRef = { current: null };
        const historyCursorRef = { current: null };
        const hasEarlierMessagesRef = { current: false };
        const getSessionViewSnapshot = () => null;
        const setSessionViewSnapshot = () => false;
        const deleteSessionViewSnapshot = () => {};
        const saveResidentView = () => {};
        const mountRead = { abort() {} };
        ${hookSource.slice(cleanupStart, cleanupEnd)}
      })`), context);
      let mountedKey = context.sessionKey;
      let cleanup = makeCleanup(true, context.activeNewSessionDraftKeyRef.current);
      async function commit() {
        if (mountedKey !== context.sessionKey) {
          cleanup();
          mountedKey = context.sessionKey;
          const activeCwd = context.newSessionCwd ?? context.activeCwd;
          const key = context.selectedSession ? null : buildNewSessionDraftKey(context.newSessionDraftId, context.executionEngineRef.current);
          context.activeNewSessionDraftKeyRef.current = key;
          cleanup = makeCleanup(!context.selectedSession, key);
        }
        await new Promise((resolve) => setImmediate(resolve));
      }

      const draft = { value: "unsent project draft", images: [{ data: "aGVsbG8=", mimeType: "image/png" }] };
      draftStore.setDraft(context.activeNewSessionDraftKeyRef.current, draft);
      context.navigate.handleSelectSession({ ...session, cwd });
      await commit();
      context.navigate.handleNewSession("direct-return", cwd);
      await commit();
      assert.deepEqual(draftStore.getDraft(context.activeNewSessionDraftKeyRef.current), draft);
      context.navigate.handleSelectSession({ ...session, cwd });
      await commit();
      context.navigate.handleCwdChange("/other-project", "/other-project", "/other-project");
      await commit();
      context.navigate.handleCwdChange(cwd, cwd, cwd);
      await commit();
      assert.deepEqual(draftStore.getDraft(context.activeNewSessionDraftKeyRef.current), draft);
      // Switching projects must stay on the fresh composer, never auto-open the
      // remembered session of the target project.
      assert.equal(context.selectedSession, null);
      assert.equal(context.newSessionCwd, cwd);
      response.resolve({ ok: true, json: async () => ({ sessions: [session] }) });
      await new Promise((resolve) => setImmediate(resolve));
      await commit();
      assert.equal(context.selectedSession, null);
      assert.equal(context.newSessionCwd, cwd);
      context.navigate.handleNewSession("after-project-switch", cwd);
      await commit();
      assert.deepEqual(draftStore.getDraft(context.activeNewSessionDraftKeyRef.current), draft);
      draftStore.clearDraft(context.activeNewSessionDraftKeyRef.current);
    });
  }
});
