import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { createJiti } from "jiti";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = mkdtempSync(join(tmpdir(), "codex-git-route-errors-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousDiagnosticsDir = process.env.PI_WEB_DIAGNOSTICS_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.PI_WEB_DIAGNOSTICS_DIR = join(agentDir, "diagnostics");

const originalFetch = globalThis.fetch;
let failProjects = false;
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.pathname === "/api/login") {
    return Response.json({}, { headers: { "Set-Cookie": "fixture=1; Path=/" } });
  }
  if (url.pathname === "/api/auth") {
    return Response.json({ authenticated: true, csrf: "fixture" });
  }
  if (url.pathname === "/api/projects") {
    if (failProjects) return Response.json({ error: "fixture bridge failure" }, { status: 502 });
    return Response.json({ projects: [{ key: "fixture", name: "fixture", cwd: "/home/wsl" }] });
  }
  throw new Error(`Unexpected fixture request: ${url.pathname}`);
};

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
  interopDefault: true,
});
const settings = await jiti.import("../execution-engine-settings.ts");
await settings.saveExecutionEngineSettings({ codex: { enabled: true, url: "http://fixture.invalid" } });
const { codexWorkspaceErrorStatus, resolveCodexWorkspaceTarget, codexGitDiff } = await jiti.import("./codex-files.ts");
const { CodexBridgeError } = await jiti.import("./codex-bridge-client.ts");

test.after(() => {
  globalThis.fetch = originalFetch;
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousDiagnosticsDir === undefined) delete process.env.PI_WEB_DIAGNOSTICS_DIR;
  else process.env.PI_WEB_DIAGNOSTICS_DIR = previousDiagnosticsDir;
  rmSync(agentDir, { recursive: true, force: true });
});

async function captureError(action) {
  try {
    await action();
  } catch (error) {
    return error;
  }
  assert.fail("Expected the action to throw");
}

async function workspaceFailures() {
  const notConfigured = await captureError(() => resolveCodexWorkspaceTarget("/outside/project"));
  const outsideCurrentDirectory = await captureError(() => codexGitDiff(
    "/home/wsl/project",
    "/home/wsl/other/file.ts",
  ));
  failProjects = true;
  const bridgeFailure = await captureError(() => resolveCodexWorkspaceTarget("/home/wsl/project"));
  failProjects = false;
  return { notConfigured, outsideCurrentDirectory, bridgeFailure };
}

function loadRoute(routePath, thrownError) {
  const source = fs.readFileSync(new URL(routePath, import.meta.url), "utf8");
  const handlerSource = source.slice(source.indexOf("export async function GET"))
    .replace("export async function GET", "async function GET");
  return vm.runInNewContext(stripTypeScriptTypes(`${handlerSource}\nGET`), {
    NextResponse: { json: (body, options = {}) => ({ body, status: options.status ?? 200 }) },
    Error,
    RangeError,
    codexWorkspaceErrorStatus,
    resolveCodexWorkspaceConnectionId: () => undefined,
    shouldUseCodexWorkspace: async () => true,
    codexGitStatus: async () => { throw thrownError; },
    codexGitDiff: async () => { throw thrownError; },
    getAllowedFileRoots: async () => [],
    isFilePathAllowed: () => false,
    isExistingFilePathAllowed: () => false,
    isWindowsAbsolutePath: () => false,
    getGitStatus: async () => ({}),
    getGitFileDiff: async () => ({}),
  });
}

async function requestRoute(routePath, thrownError) {
  const params = new URLSearchParams({ cwd: "/home/wsl/project", path: "/home/wsl/project/file.ts" });
  const handler = loadRoute(routePath, thrownError);
  return handler({ nextUrl: new URL(`http://localhost/api/git/test?${params.toString()}`) });
}

test("only recognized Codex workspace and bridge errors expose their validated HTTP status", async () => {
  const { notConfigured, outsideCurrentDirectory, bridgeFailure } = await workspaceFailures();

  assert.equal(codexWorkspaceErrorStatus(notConfigured), 404);
  assert.equal(codexWorkspaceErrorStatus(outsideCurrentDirectory), 403);
  assert.equal(codexWorkspaceErrorStatus(bridgeFailure), 502);
  assert.equal(codexWorkspaceErrorStatus(new CodexBridgeError("fixture", 600)), undefined);

  const spoofedStatus = Object.assign(new Error("fixture local error"), { status: 403 });
  assert.equal(codexWorkspaceErrorStatus(spoofedStatus), undefined);
  assert.equal(codexWorkspaceErrorStatus(new Error("fixture local error")), undefined);
  assert.equal(codexWorkspaceErrorStatus(new RangeError("fixture range error")), undefined);
});

test("Git status and diff routes preserve recognized Codex errors and existing local error statuses", async () => {
  const { notConfigured, outsideCurrentDirectory, bridgeFailure } = await workspaceFailures();
  const routes = [
    "../../app/api/git/status/route.ts",
    "../../app/api/git/diff/route.ts",
  ];

  for (const route of routes) {
    assert.equal((await requestRoute(route, notConfigured)).status, 404);
    assert.equal((await requestRoute(route, outsideCurrentDirectory)).status, 403);
    assert.equal((await requestRoute(route, bridgeFailure)).status, 502);

    const spoofedStatus = Object.assign(new Error("fixture local error"), { status: 403 });
    assert.equal((await requestRoute(route, spoofedStatus)).status, 500);
    assert.equal((await requestRoute(route, new RangeError("fixture range error"))).status, 400);
  }
});
