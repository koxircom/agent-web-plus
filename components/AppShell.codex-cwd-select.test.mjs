import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

function callbackBody(name, nextName) {
  const start = source.indexOf(`const ${name} = useCallback`);
  const end = source.indexOf(`\n  const ${nextName}`, start);
  assert.notEqual(start, -1, `${name} callback not found`);
  assert.notEqual(end, -1, `${nextName} callback not found after ${name}`);
  return source.slice(start, end);
}

test("selecting a Codex worktree session survives subsequent sidebar handleCwdChange hydration", () => {
  const callbacks = [
    callbackBody("handleCwdChange", "handleSelectSession"),
    callbackBody("handleSelectSession", "handleNewSession"),
  ].join("\n");
  const context = vm.createContext({
    crypto: globalThis.crypto,
    URLSearchParams,
    window: { location: { pathname: "/", search: "" } },
    replaceSessionUrl() {},
    newSessionUrl: (c, e) => `/?engine=${e}&cwd=${encodeURIComponent(c)}`,
    resolveExecutionEngine: (_p, cur, sid) => (sid?.startsWith("codex:") ? "codex" : cur),
    connectionQuery: (id) => (id ? `&connectionId=${encodeURIComponent(id)}` : ""),
    selectedSessionIdRef: { current: null },
    selectedCodexConnectionIdRef: { current: "cc_1" },
    executionEngineRef: { current: "codex" },
    codexProjectsRef: { current: ["/home/koxir/Work"] },
    isMobile: false,
    useCallback: (cb) => cb,
    activeNewSessionDraftKeyRef: { current: null },
    activeProjectKeyRef: { current: "synology|work" },
    suppressCwdBumpRef: { current: false },
    branchLeafChangeFnRef: { current: null },
    activeCwd: "/home/koxir/Work",
    activeFileTabId: null,
    newSessionCwd: "/home/koxir/Work",
    newSessionDraftId: "initial",
    selectedSession: null,
    sessionKey: 0,
    rekeyDraft() {},
    parkedNewSessionDraftKey: (c) => `parked:${c}`,
    workspaceKeyOf: (s) => s.projectKey ?? s.projectRoot ?? s.cwd,
    invalidateWorkspaceRestore() {},
    advanceNavigationIntent() {},
    restoreWorkspaceContext() {},
  });
  for (const [setter] of callbacks.matchAll(/\bset[A-Z]\w*(?=\()/g)) {
    const state = setter[3].toLowerCase() + setter.slice(4);
    context[setter] = (value) => {
      context[state] = typeof value === "function" ? value(context[state]) : value;
    };
  }
  vm.runInContext(
    stripTypeScriptTypes(`${callbacks}\nglobalThis.navigate = { handleCwdChange, handleSelectSession };`),
    context,
  );
  const codexWorktreeSession = {
    id: "codex:cc_1:01a21031-4830-76f1-b5e6-39c74844f2ff",
    cwd: "/home/koxir/.codex/worktrees/awp-wal-peer-vfs/managed-worktree-1590",
    projectRoot: "/home/koxir/.codex/worktrees/awp-wal-peer-vfs/managed-worktree-1590",
    projectKey: "codex:/home/koxir/.codex/worktrees/awp-wal-peer-vfs/managed-worktree-1590",
    codexWorkspaceKey: "synology|work",
  };
  context.navigate.handleSelectSession(codexWorktreeSession);
  assert.equal(context.selectedSession?.id, codexWorktreeSession.id);
  context.navigate.handleCwdChange(codexWorktreeSession.cwd, "/home/koxir/Work", "synology|work");
  assert.equal(
    context.selectedSession?.id,
    codexWorktreeSession.id,
    "handleCwdChange for selected session cwd must preserve selectedSession",
  );
  // Different cwd within same codexWorkspaceKey also preserves open Codex session
  context.navigate.handleCwdChange("/home/koxir/Work", "/home/koxir/Work", "synology|work");
  assert.equal(
    context.selectedSession?.id,
    codexWorktreeSession.id,
    "handleCwdChange within same codexWorkspaceKey must preserve selectedSession",
  );
});
