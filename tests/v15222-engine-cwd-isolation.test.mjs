import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const {
  isWindowsDrivePath,
  isRemoteAcpSettings,
  isCwdCompatibleWithLocalServer,
  isCwdCompatibleWithEngine,
} = await jiti.import("../lib/cwd-os.ts");

test("cwd-os detects Windows drive paths and remote ACP profiles accurately", () => {
  assert.equal(isWindowsDrivePath("D:\\antigravity"), true);
  assert.equal(isWindowsDrivePath("C:/Users/KOXIR"), true);
  assert.equal(isWindowsDrivePath("/workspace/work"), false);
  assert.equal(isRemoteAcpSettings({ binaryPath: "/root/.pi/agent/bin/agy-win-ssh" }), true);
  assert.equal(isRemoteAcpSettings({ binaryPath: "/root/.pi/agent/bin/agy", remote: true }), true);
  assert.equal(isRemoteAcpSettings({ binaryPath: "/root/.pi/agent/bin/agy", remote: false }), false);
  assert.equal(isCwdCompatibleWithLocalServer("D:\\antigravity", "linux"), false);
  assert.equal(isCwdCompatibleWithLocalServer("/workspace/work", "linux"), true);
  assert.equal(isCwdCompatibleWithEngine("D:\\antigravity", "pi", { platform: "linux" }), false);
  assert.equal(isCwdCompatibleWithEngine("D:\\antigravity", "acp", { remoteAcp: true, platform: "linux" }), true);
  assert.equal(isCwdCompatibleWithEngine("D:\\antigravity", "acp", { remoteAcp: false, platform: "linux" }), false);
  assert.equal(isCwdCompatibleWithEngine("D:\\antigravity", "pi", { platform: "win32" }), true);
  assert.equal(isCwdCompatibleWithEngine("D:\\antigravity", "acp", { remoteAcp: false, platform: "win32" }), true);
});

test("useAppShellExecutionEngine isolates Pi and ACP cwds and clears stale props cleanly", () => {
  const ue = fs.readFileSync(new URL("../components/app-shell/useAppShellExecutionEngine.ts", import.meta.url), "utf8");
  const ssp = fs.readFileSync(new URL("../components/session-sidebar/useSessionSidebarProjects.ts", import.meta.url), "utf8");
  assert.ok(ue.includes("lastAcpCwdRef"), "Must track ACP cwd separately from Pi");
  assert.ok(ue.includes("lastAcpCwdByProfileRef"), "Must track ACP cwd per profile");
  assert.ok(ue.includes("!isWindowsDrivePath(candidate)"), "Must reject Windows paths when restoring Pi cwd");
  assert.ok(ue.includes("detail?.profileChanged === true"), "Must react to ACP profile switches");
  assert.ok(ssp.includes("selectedCwdProp === null && lastSyncedCwdPropRef.current !== null"), "Must clear sidebar selectedCwd when prop becomes null");
});

test("API routes guard against Linux resolving Windows drive paths into /app/D:\\...", () => {
  for (const rel of [
    "../app/api/cwd/validate/route.ts",
    "../app/api/agent/new/route.ts",
    "../app/api/models/route.ts",
    "../app/api/models/enabled/route.ts",
    "../app/api/worktrees/route.ts",
  ]) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.ok(src.includes("@/lib/cwd-os"), `${rel} must use @/lib/cwd-os`);
  }
});
