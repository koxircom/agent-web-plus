import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const sidebar = fs.readFileSync(path.join(root, "components/SessionSidebar.tsx"), "utf8");
const sidebarProps = fs.readFileSync(path.join(root, "components/session-sidebar/SessionSidebarPrimitives.tsx"), "utf8");
const appShellSidebar = fs.readFileSync(path.join(root, "components/app-shell/AppShellSidebar.tsx"), "utf8");
const engineHook = fs.readFileSync(path.join(root, "components/app-shell/useAppShellExecutionEngine.ts"), "utf8");

test("Windows-hosted Pi sessions keep their drive-letter cwd instead of looping null <-> D:\\...", () => {
  assert.ok(sidebarProps.includes("serverPlatform?: string | null;"), "SessionSidebar must accept serverPlatform");
  assert.ok(appShellSidebar.includes("serverPlatform={bootstrap?.shellBoot?.openInExplorer?.platform ?? null}"), "AppShellSidebar must pass server platform");
  assert.ok(sidebar.includes('if (executionEngine !== "pi" || serverPlatform === "win32") return;'), "Windows server must bypass cwd clearing guard");
  assert.ok(sidebar.includes("isWindowsDrivePath(selectedCwd)"), "guard must use shared cwd-os detection");
  assert.equal(sidebar.includes('/^[A-Za-z]:[\\/]/.test(selectedCwd.trim())'), false, "guard must not use an unconditional Windows regex");
});

test("execution engine cwd persistence allows Windows drive paths when server platform is win32", () => {
  assert.ok(engineHook.includes('const windowsDrivePathsAllowed = bootstrap?.shellBoot?.openInExplorer?.platform === "win32";'));
  assert.ok(engineHook.includes("windowsDrivePathsAllowed || !isWindowsDrivePath(activeCwd)"));
  assert.ok(engineHook.includes("windowsDrivePathsAllowed || !isWindowsDrivePath(candidate)"));
  assert.ok(engineHook.includes("windowsDrivePathsAllowed || !isWindowsDrivePath(currentCwd)"));
});
