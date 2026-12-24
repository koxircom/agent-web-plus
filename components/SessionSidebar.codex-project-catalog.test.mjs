import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { SessionSidebar } = await jiti.import("./SessionSidebar.tsx");
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");

const managedCwd = "/home/koxir/.codex/worktrees/managed-worktree-1590";
const managed = {
  id: "codex:managed-session",
  path: "/synthetic/managed.jsonl",
  cwd: managedCwd,
  projectRoot: managedCwd,
  projectKey: "path-derived-key-must-not-win",
  codexWorkspaceKey: "synology|work",
  name: "MANAGED_SESSION_SENTINEL",
  created: "2026-11-25T00:00:00.000Z",
  modified: "2026-11-25T00:01:00.000Z",
  messageCount: 2,
  firstMessage: "synthetic managed session",
};
const otherRegisteredWork = {
  ...managed,
  id: "codex:root-session",
  path: "/synthetic/root.jsonl",
  cwd: "/home/koxir/Work",
  projectRoot: "/home/koxir/Work",
  projectKey: "different-path-key",
  name: "REGISTERED_WORK_ROOT_SENTINEL",
  codexWorkspaceKey: "synology|work",
};
const unregistered = {
  ...managed,
  id: "codex:unregistered-session",
  path: "/synthetic/unregistered.jsonl",
  cwd: "/home/koxir/Work/unknown-child",
  projectRoot: "/home/koxir/Work/unknown-child",
  name: "UNREGISTERED_SESSION_SENTINEL",
  codexWorkspaceKey: "unregistered|project",
};
const bootstrap = {
  renderedAt: Date.parse("2026-11-25T00:02:00.000Z"),
  sessions: [managed, otherRegisteredWork, unregistered],
  sessionListVersion: 1,
  runningSessionIds: [],
  completionNotificationSuppressedSessionIds: [],
};

test("Codex project selection resolves a managed cwd by exact workspace key and preserves that cwd", () => {
  const html = renderToString(React.createElement(
    I18nProvider,
    null,
    React.createElement(SessionSidebar, {
      bootstrap,
      executionEngine: "codex",
      connectionId: "synology",
      codexProjects: [
        { key: "synology|work", name: "Work", cwd: "/home/koxir/Work", root: "/home/koxir/Work" },
        { key: "synology|odoo", name: "Odoo", cwd: "/home/koxir/odoo", root: "/home/koxir/odoo" },
      ],
      codexProjectCatalogGeneration: 4,
      codexProjectCatalogStatus: "ready",
      selectedSessionId: managed.id,
      selectedCwd: managed.cwd,
      initialSessionId: managed.id,
      onSelectSession() {},
      onNewSession() {},
    }),
  ));

  assert.ok(html.includes('data-pi-enh-current-project="synology|work"'));
  assert.ok(html.includes('data-current-cwd="' + managedCwd + '"'), "the native picker keeps the session's actual cwd");
  assert.ok(html.includes(">Work</span>"), "the selector shows the gateway-provided project name");
  assert.ok(html.includes("MANAGED_SESSION_SENTINEL"));
  assert.ok(html.includes("REGISTERED_WORK_ROOT_SENTINEL"));
  assert.ok(!html.includes("UNREGISTERED_SESSION_SENTINEL"), "unknown workspace keys do not get guessed into this project");
});

test("Codex project loading and failure states never render session-derived project roots", () => {
  for (const status of ["loading", "failed"]) {
    const html = renderToString(React.createElement(
      I18nProvider,
      null,
      React.createElement(SessionSidebar, {
        bootstrap,
        executionEngine: "codex",
        connectionId: "synology",
        codexProjects: [],
        codexProjectCatalogGeneration: 5,
        codexProjectCatalogStatus: status,
        selectedSessionId: managed.id,
        selectedCwd: managed.cwd,
        initialSessionId: managed.id,
        onSelectSession() {},
        onNewSession() {},
      }),
    ));

    assert.ok(html.includes('data-pi-enh-current-project=""'), status + " catalog cannot assign an unknown project identity");
    assert.ok(!html.includes("MANAGED_SESSION_SENTINEL"), status + " catalog cannot display a history row as a registered project");
    assert.ok(!html.includes("UNREGISTERED_SESSION_SENTINEL"));
  }
});

test("an authorized legacy Codex session without a workspace key remains visible without becoming a project", () => {
  const legacy = {
    ...managed,
    id: "codex:legacy-session",
    name: "AUTHORIZED_LEGACY_SESSION_SENTINEL",
    codexWorkspaceKey: undefined,
  };
  const html = renderToString(React.createElement(
    I18nProvider,
    null,
    React.createElement(SessionSidebar, {
      bootstrap: { ...bootstrap, sessions: [legacy] },
      executionEngine: "codex",
      connectionId: "synology",
      codexProjects: [{ key: "synology|work", name: "Work", cwd: "/home/koxir/Work", root: "/home/koxir/Work" }],
      codexProjectCatalogGeneration: 6,
      codexProjectCatalogStatus: "ready",
      selectedSessionId: legacy.id,
      selectedCwd: legacy.cwd,
      onSelectSession() {},
      onNewSession() {},
    }),
  ));

  assert.ok(html.includes("AUTHORIZED_LEGACY_SESSION_SENTINEL"), "the selected authorized session remains visible");
  assert.ok(html.includes('data-pi-enh-current-project=""'), "a missing key is not inferred from the cwd");
});

test("Codex activity uses registered keys and bypasses cwd-derived decoration fallbacks without changing Pi", () => {
  const source = readFileSync(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
  assert.match(source, /getProjectActivity\(allSessions, runningSessionIds, unreadSessionIds, isCodexEngine[\s\S]*allowedProjectKeys: new Set\(codexProjectsByKey\.keys\(\)\)/);
  assert.match(source, /const currentProjectStatus = isCodexEngine \? null : getEnhancementProjectActivity\(selectedProject\?\.key \?\? null\)/);
  assert.match(source, /const otherProjectStatus = isCodexEngine \? null : getEnhancementProjectActivity\(selectedProject\?\.key \?\? null, true\)/);
});
