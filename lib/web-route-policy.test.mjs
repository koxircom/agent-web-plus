import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const {
  extractScopedSessionIdFromApiPath,
  extractScopedTerminalIdFromApiPath,
  isMemberAllowedApiRoute,
} = await jiti.import("./web-route-policy.ts");

test("blocks admin-only endpoints and global mutations for member role", () => {
  const deniedCases = [
    ["GET", "/api/models-config"],
    ["POST", "/api/models-config/discover"],
    ["GET", "/api/http-proxy"],
    ["POST", "/api/tools/safety-policy"],
    ["POST", "/api/app-update"],
    ["POST", "/api/pi-update"],
    ["POST", "/api/codex-update"],
    ["GET", "/api/auth/providers"],
    ["GET", "/api/agent/debug"],
    ["GET", "/api/diagnostics/connections"],
    ["GET", "/api/mcp"],
    ["POST", "/api/skills/install"],
    ["GET", "/api/plugins"],
    ["GET", "/api/learning"],
    ["PUT", "/api/learning"],
    ["GET", "/api/swarm"],
    ["POST", "/api/swarm/plan"],
    ["GET", "/api/swarm/swarm-1"],
    ["PUT", "/api/models/enabled"],
    ["POST", "/api/models/refresh"],
    ["PUT", "/api/execution-engines"],
    ["POST", "/api/execution-engines/check"],
    ["POST", "/api/project-trust"],
    ["PUT", "/api/ui-settings/browser-title"],
    ["PUT", "/api/queue-modes"],
    ["PUT", "/api/notices"],
    ["POST", "/api/subagents/settings"],
    ["GET", "/api/portals/probe"],
  ];

  for (const [method, pathname] of deniedCases) {
    assert.equal(
      isMemberAllowedApiRoute(pathname, method),
      false,
      `Expected ${method} ${pathname} to be denied for member`,
    );
  }
});

test("allows workspace, scoped session, terminal, and self-service member endpoints", () => {
  const allowedCases = [
    ["GET", "/api/web-auth"],
    ["DELETE", "/api/web-auth"],
    ["GET", "/api/web-users"],
    ["POST", "/api/web-users"],
    ["GET", "/api/models"],
    ["GET", "/api/sessions"],
    ["GET", "/api/sessions/sess-1/context"],
    ["POST", "/api/agent/new"],
    ["GET", "/api/agent/running"],
    ["GET", "/api/agent/sess-1/events"],
    ["GET", "/api/events/multiplex"],
    ["GET", "/api/files/home"],
    ["GET", "/api/file-index"],
    ["POST", "/api/terminal"],
    ["POST", "/api/terminal/t-1"],
    ["GET", "/api/git/status"],
    ["POST", "/api/default-cwd"],
    ["GET", "/api/ui-settings/browser-title"],
    ["GET", "/api/user-ui-state"],
    ["PUT", "/api/user-ui-state"],
    ["HEAD", "/api/enhancement-state"],
    ["GET", "/api/enhancement-state"],
    ["POST", "/api/enhancement-state/operations"],
    ["POST", "/api/archive-operations"],
    ["GET", "/api/share"],
    ["POST", "/api/share"],
    ["GET", "/api/share/token-123"],
    ["DELETE", "/api/share/token-123"],
    ["POST", "/api/sessions/sess-1/handoff"],
    ["POST", "/api/portals/probe"],
  ];

  for (const [method, pathname] of allowedCases) {
    assert.equal(
      isMemberAllowedApiRoute(pathname, method),
      true,
      `Expected ${method} ${pathname} to be allowed for member`,
    );
  }
});

test("extracts scoped session and terminal ids accurately while skipping static collection routes", () => {
  assert.equal(extractScopedSessionIdFromApiPath("/api/sessions/sess-123/context"), "sess-123");
  assert.equal(extractScopedSessionIdFromApiPath("/api/sessions/search"), null);
  assert.equal(extractScopedSessionIdFromApiPath("/api/sessions/batch-delete"), null);
  assert.equal(extractScopedSessionIdFromApiPath("/api/agent/sess-456/events"), "sess-456");
  assert.equal(extractScopedSessionIdFromApiPath("/api/agent/new"), null);
  assert.equal(extractScopedSessionIdFromApiPath("/api/agent/running"), null);
  assert.equal(extractScopedSessionIdFromApiPath("/api/agent/debug"), null);
  assert.equal(extractScopedTerminalIdFromApiPath("/api/terminal/term-1/events"), "term-1");
  assert.equal(extractScopedTerminalIdFromApiPath("/api/terminal"), null);
});
