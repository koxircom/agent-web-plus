import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("SessionSidebar suppresses catalogStale banner when cached rows exist and auto-recovers in background", () => {
  const src = readFileSync(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("catalogRetryNeededRef.current = true;"));
  assert.ok(src.includes("if (hasLoadedRows) {"));
  assert.ok(src.includes("setError(null);"));
  assert.ok(src.includes('window.addEventListener("online", onOnline)'));
  assert.ok(src.includes("catalogRetryNeededRef.current || data.sessionListVersion !== sessionListVersionRef.current"));
  assert.equal(src.includes("SidebarNewAcpButton"), false);
});

test("ExecutionEngineSettings integrates Pi Agent, Codex, and Antigravity cleanly", () => {
  const settingsSrc = readFileSync(new URL("./ExecutionEngineSettings.tsx", import.meta.url), "utf8");
  assert.ok(settingsSrc.includes('data-pi-element="execution-engine-hero-card"'));
  assert.ok(settingsSrc.includes('id: "acp"'));
  assert.ok(settingsSrc.includes("<AcpExecutionEngineSection embedded"));
  assert.equal(settingsSrc.includes('role="tablist"'), false);
  assert.ok(settingsSrc.includes('listenForStackedDialogEscape(document'));
  assert.ok(settingsSrc.includes('activeConfigEngine === "codex"'));
  assert.ok(settingsSrc.includes('activeConfigEngine === "acp"'));
  assert.ok(settingsSrc.includes('activeConfigEngine === "pi"'));
});

test("ChatWindow delays transient offline banner and retries in background, and noisy foreground diagnostics stay silent", () => {
  const hookSrc = readFileSync(new URL("../hooks/useAgentSession.ts", import.meta.url), "utf8");
  assert.ok(hookSrc.includes('advice?.summary && advice.severity === "blocker"'));

  const chatSrc = readFileSync(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
  assert.ok(chatSrc.includes("sessionRetryAttemptRef"));
  assert.ok(chatSrc.includes("sustainedOfflineError"));
  assert.ok(chatSrc.includes('window.addEventListener("online", triggerImmediate)'));

  const extSrc = readFileSync(new URL("../hooks/use-agent-session/useExtensionUiController.ts", import.meta.url), "utf8");
  assert.equal(extSrc.includes("请求已结束/已刷新"), false);
});

test("useAppShellExecutionEngine aligns initialCwdEngineRef with ?engine=acp on fast boot and preserves local workspaces in Antigravity", () => {
  const engineHook = readFileSync(new URL("./app-shell/useAppShellExecutionEngine.ts", import.meta.url), "utf8");
  const projectsHook = readFileSync(new URL("./session-sidebar/useSessionSidebarProjects.ts", import.meta.url), "utf8");
  assert.match(engineHook, /const initialRequestedEngine = navigationEngine\(initialNavigation\);/);
  assert.match(engineHook, /initialCwdEngineRef\.current = bootEng;/);
  assert.match(projectsHook, /isAcpEngine = false/);
  assert.match(projectsHook, /localWorkspaceProjects = \[\]/);
});

test("AppShellSidebar and SessionSidebar reject mismatched-engine or empty SSR bootstrap so sessions are never hidden as empty", () => {
  const appSidebarSrc = readFileSync(new URL("./app-shell/AppShellSidebar.tsx", import.meta.url), "utf8");
  assert.ok(appSidebarSrc.includes('(bootstrap.executionEngineBoot?.defaultEngine ?? "pi") === catalogEngine'));
  assert.ok(appSidebarSrc.includes("bootstrap.sessions.length > 0"));

  const sidebarSrc = readFileSync(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
  assert.ok(sidebarSrc.includes("const catalogBootstrap = bootstrap && bootstrapEngine === executionEngine ? bootstrap : undefined;"));
  assert.ok(sidebarSrc.includes("const hasUsableBootstrap = Boolean(catalogBootstrap && catalogBootstrap.sessions.length > 0);"));
});
