import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { transform } from "esbuild";
import { encodeCodexSessionId } from "../lib/codex-connection-session-id.ts";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const syntax = ts.createSourceFile("AppShell.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let selectedCallback;
const visit = node => {
  if (ts.isVariableDeclaration(node) && node.name.getText(syntax) === "handleSelectSession") selectedCallback = node.getText(syntax);
  ts.forEachChild(node, visit);
};
visit(syntax);
assert.ok(selectedCallback, "handleSelectSession callback not found");

const executable = (await transform(
  `const ${selectedCallback}; globalThis.handleSelectSession = handleSelectSession;`,
  { loader: "tsx", target: "es2022" },
)).code;

function makeHarness(session, search) {
  const context = vm.createContext({
    URLSearchParams,
    encodeURIComponent,
    window: { location: { search } },
    useCallback: callback => callback,
    executionEngineRef: { current: session.id.startsWith("codex:") ? "codex" : "pi" },
    selectedSessionIdRef: { current: session.id },
    selectedSession: session,
    newSessionCwd: null,
    activeCwd: session.cwd,
    activeFileTabId: null,
    activeProjectKeyRef: { current: session.projectKey ?? session.cwd },
    activeNewSessionDraftKeyRef: { current: null },
    isMobile: false,
    replacedUrls: [],
    sessionKeyChanges: 0,
    sessionRefreshKey: 0,
    selectedSessionChanges: 0,
    setExecutionEngine() {},
    advanceNavigationIntent() {},
    invalidateWorkspaceRestore() {},
    setSearchTarget() {},
    rekeyDraft() {},
    parkedNewSessionDraftKey: cwd => `parked-new:${cwd}`,
    workspaceKeyOf: value => value.projectKey ?? value.cwd,
    setFileTabs() {},
    setActiveFileTabId() {},
    setRightPanelOpen() {},
    setActiveTopPanel() {},
    setNewSessionCwd() {},
    setSelectedSession() { context.selectedSessionChanges++; },
    setSessionKey() { context.sessionKeyChanges++; },
    setSessionRefreshKey(value) { context.sessionRefreshKey = typeof value === "function" ? value(context.sessionRefreshKey) : value; },
    setBranchTree() {},
    setBranchActiveLeafId() {},
    setBranchSwitchLocked() {},
    branchLeafChangeFnRef: { current: null },
    replaceSessionUrl(url) {
      context.replacedUrls.push(url);
      context.window.location.search = new URL(url, "http://localhost").search;
    },
    resolveExecutionEngine: (_requested, fallback, id) => id?.startsWith("codex:") ? "codex" : fallback,
  });
  vm.runInContext(executable, context);
  return context;
}

function selectCurrentSession(session, search) {
  const context = makeHarness(session, search);
  context.handleSelectSession(session);
  return context;
}

test("reselecting the resident session repairs a cwd-only URL without remounting chat", () => {
  const session = { id: "pi-test-session", cwd: "/workspace/work", projectKey: "/workspace/work" };
  const context = selectCurrentSession(session, "?engine=pi&cwd=%2Fworkspace%2Fwork");

  assert.deepEqual(context.replacedUrls, ["?session=pi-test-session"]);
  assert.equal(context.sessionRefreshKey, 1);
  assert.equal(context.sessionKeyChanges, 0);
  assert.equal(context.selectedSessionChanges, 0);
});

test("reselection preserves a Codex session's encoded connection identity per tab", () => {
  const sessionId = encodeCodexSessionId(
    "cc_554c3a7f-bc83-4b1b-ae62-48ea7f18ef83",
    "01a2107b-3b55-7c12-a600-02253277d8cd",
  );
  const session = { id: sessionId, cwd: "/home/koxir/Work", projectKey: "/home/koxir/Work" };
  const context = selectCurrentSession(session, "?engine=codex&cwd=%2Fhome%2Fkoxir%2FWork");

  assert.deepEqual(context.replacedUrls, [`?session=${encodeURIComponent(sessionId)}`]);
  assert.equal(new URLSearchParams(context.window.location.search).get("session"), sessionId);
  assert.equal(context.sessionRefreshKey, 1);
  assert.equal(context.sessionKeyChanges, 0);
  assert.equal(context.selectedSessionChanges, 0);
});

test("Pi and Codex reselects only replace the URL in their own tab context", () => {
  const pi = { id: "pi-tab-session", cwd: "/workspace/work", projectKey: "/workspace/work" };
  const codexId = encodeCodexSessionId(
    "cc_554c3a7f-bc83-4b1b-ae62-48ea7f18ef83",
    "01a2107b-3b55-7c12-a600-02253277d8cd",
  );
  const codex = { id: codexId, cwd: "/home/koxir/Work", projectKey: "/home/koxir/Work" };
  const piTab = selectCurrentSession(pi, "?engine=pi&cwd=%2Fworkspace%2Fwork");
  const codexTab = selectCurrentSession(codex, "?engine=codex&cwd=%2Fhome%2Fkoxir%2FWork");

  assert.deepEqual(piTab.replacedUrls, ["?session=pi-tab-session"]);
  assert.deepEqual(codexTab.replacedUrls, [`?session=${encodeURIComponent(codexId)}`]);
  assert.equal(new URLSearchParams(piTab.window.location.search).get("session"), pi.id);
  assert.equal(new URLSearchParams(codexTab.window.location.search).get("session"), codexId);
  assert.equal(piTab.sessionKeyChanges + codexTab.sessionKeyChanges, 0);
});
