import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const originalPassword = process.env.PI_WEB_PASSWORD;
const prevUsersFile = process.env.PI_WEB_USERS_FILE;
const prevSessionOwnersFile = process.env.PI_WEB_SESSION_OWNERS_FILE;
const prevTermOwnersFile = process.env.PI_WEB_TERMINAL_OWNERS_FILE;
const tempDir = mkdtempSync(path.join(tmpdir(), "pi-web-proxy-rbac-"));
const memberWorkDir = path.join(tempDir, "member-work");
mkdirSync(memberWorkDir, { recursive: true });
process.env.PI_WEB_USERS_FILE = path.join(tempDir, "web-users.json");
process.env.PI_WEB_SESSION_OWNERS_FILE = path.join(tempDir, "web-session-owners.json");
process.env.PI_WEB_TERMINAL_OWNERS_FILE = path.join(tempDir, "web-terminal-owners.json");
const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { proxy } = await jiti.import("../proxy.ts");
const { createWebSessionToken } = await jiti.import("./web-auth.ts");
const {
  createWebSessionTokenForUser,
  createWebUser,
  deleteWebUser,
  resolveSessionUserFromCookieStore,
} = await jiti.import("./web-users.ts");
const { recordSessionOwner, recordTerminalOwner } = await jiti.import("./web-session-owners.ts");
const { getAuthRetryAfterMs, recordAuthFailure, recordAuthSuccess } = await import("./auth-throttle.ts");

before(() => { process.env.PI_WEB_PASSWORD = "secret"; });
beforeEach(() => { recordAuthSuccess(); });
after(() => {
  recordAuthSuccess();
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
  if (prevUsersFile === undefined) delete process.env.PI_WEB_USERS_FILE;
  else process.env.PI_WEB_USERS_FILE = prevUsersFile;
  if (prevSessionOwnersFile === undefined) delete process.env.PI_WEB_SESSION_OWNERS_FILE;
  else process.env.PI_WEB_SESSION_OWNERS_FILE = prevSessionOwnersFile;
  if (prevTermOwnersFile === undefined) delete process.env.PI_WEB_TERMINAL_OWNERS_FILE;
  else process.env.PI_WEB_TERMINAL_OWNERS_FILE = prevTermOwnersFile;
  rmSync(tempDir, { recursive: true, force: true });
});

function request(path, headers = {}) {
  return new NextRequest(`http://localhost${path}`, {
    headers: { Host: "localhost", ...headers },
  });
}

test("redirects page navigation to the login page and preserves its query", () => {
  const response = proxy(request("/?session=abc"));
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("location"), "http://localhost/login?next=%2F%3Fsession%3Dabc");
});

test("accepts a signed session for pages", () => {
  const token = createWebSessionToken("secret");
  const response = proxy(request("/", { Cookie: `pi_web_session=${token}` }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-middleware-next"), "1");
});

test("keeps Basic Auth compatibility for APIs but not pages", () => {
  const authorization = `Basic ${Buffer.from("pi:secret").toString("base64")}`;
  assert.equal(proxy(request("/api/sessions", { Authorization: authorization })).status, 200);
  assert.equal(proxy(request("/", { Authorization: authorization })).status, 307);
  assert.equal(proxy(request("/api/sessions")).status, 401);
});

test("leaves the login endpoint reachable without a session", () => {
  assert.equal(proxy(request("/login")).status, 200);
  assert.equal(proxy(request("/api/web-auth")).status, 200);
});

function basic(password) {
  return `Basic ${Buffer.from(`pi:${password}`).toString("base64")}`;
}

test("a wrong Basic password blocks further attempts, even with the right password", () => {
  assert.equal(proxy(request("/api/sessions", { Authorization: basic("guess") })).status, 401);
  assert.ok(getAuthRetryAfterMs() > 0);

  for (const path of ["/api/sessions", "/api/web-auth"]) {
    const response = proxy(request(path, { Authorization: basic("secret") }));
    assert.equal(response.status, 429, path);
    assert.equal(response.headers.get("retry-after"), "1");
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("GET /api/web-auth cannot be used to check Basic passwords without the throttle", () => {
  assert.equal(proxy(request("/api/web-auth", { Authorization: basic("guess") })).status, 200);
  assert.ok(getAuthRetryAfterMs() > 0);
  assert.equal(proxy(request("/api/web-auth", { Authorization: basic("guess-2") })).status, 429);
});

test("a signed session keeps working while Basic attempts are blocked", () => {
  proxy(request("/api/sessions", { Authorization: basic("guess") }));
  const token = createWebSessionToken("secret");
  const response = proxy(request("/api/sessions", {
    Authorization: basic("guess"),
    Cookie: `pi_web_session=${token}`,
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-middleware-next"), "1");
});

test("only Basic credentials count as password attempts", () => {
  assert.equal(proxy(request("/api/sessions", { Authorization: "Bearer token" })).status, 401);
  assert.equal(getAuthRetryAfterMs(), 0);
});

test("a Basic success does not reset earlier failures", () => {
  recordAuthFailure(Date.now() - 2_000);
  assert.equal(getAuthRetryAfterMs(), 0);
  assert.equal(proxy(request("/api/sessions", { Authorization: basic("secret") })).status, 200);

  assert.equal(proxy(request("/api/sessions", { Authorization: basic("guess") })).status, 401);
  // The second failure in a row doubles the block instead of starting over.
  assert.ok(getAuthRetryAfterMs() > 1_000);
});
test("allows unauthenticated GET /api/health while rejecting POST /api/health and throttling Basic guesses", () => {
  const getRes = proxy(request("/api/health"));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("x-middleware-next"), "1");

  const postRes = proxy(new NextRequest("http://localhost/api/health", {
    method: "POST",
    headers: { Host: "localhost" },
  }));
  assert.equal(postRes.status, 401);

  assert.equal(proxy(request("/api/health", { Authorization: basic("guess") })).status, 200);
  assert.ok(getAuthRetryAfterMs() > 0);
  assert.equal(proxy(request("/api/health", { Authorization: basic("guess-2") })).status, 429);
});
test("allows unauthenticated POST /api/notifications/feishu/callback while rejecting GET", () => {
  const postRes = proxy(new NextRequest("http://localhost/api/notifications/feishu/callback", {
    method: "POST",
    headers: { Host: "localhost", Origin: "http://localhost" },
  }));
  assert.equal(postRes.status, 200);
  assert.equal(postRes.headers.get("x-middleware-next"), "1");

  const getRes = proxy(request("/api/notifications/feishu/callback"));
  assert.equal(getRes.status, 401);
});

test("enforces member RBAC and session/terminal ownership synchronously in proxy", () => {
  const member = createWebUser({
    username: "carol",
    displayName: "Carol",
    password: "carol-password-123",
    role: "member",
    allowedRoots: [memberWorkDir],
    defaultCwd: memberWorkDir,
  });
  try {
    const memberToken = createWebSessionTokenForUser(member, "secret");
    const cookieHeader = { Cookie: `pi_web_session=${memberToken}` };

    recordSessionOwner("sess-admin-owned", "pi");
    recordSessionOwner("sess-carol-owned", "carol");
    recordTerminalOwner("term-admin-owned", "pi");
    recordTerminalOwner("term-carol-owned", "carol");

    // Admin routes return 403 synchronously for member
    assert.equal(proxy(request("/api/models-config", cookieHeader)).status, 403);
    assert.equal(proxy(request("/api/http-proxy", cookieHeader)).status, 403);
    assert.equal(proxy(request("/api/agent/debug", cookieHeader)).status, 403);
    assert.equal(proxy(request("/api/swarm", cookieHeader)).status, 403);
    assert.equal(proxy(request("/api/learning", cookieHeader)).status, 403);
    assert.equal(
      proxy(new NextRequest("http://localhost/api/models/enabled", {
        method: "PUT",
        headers: { Host: "localhost", Origin: "http://localhost", ...cookieHeader },
      })).status,
      403,
    );

    // Foreign session & terminal routes return 403 synchronously for member
    assert.equal(proxy(request("/api/sessions/sess-admin-owned/context", cookieHeader)).status, 403);
    assert.equal(proxy(request("/api/agent/sess-admin-owned/events", cookieHeader)).status, 403);
    assert.equal(proxy(request("/api/terminal/term-admin-owned/events", cookieHeader)).status, 403);

    // Member's own session/terminal and allowed endpoints pass proxy cleanly
    assert.equal(proxy(request("/api/sessions/sess-carol-owned/context", cookieHeader)).status, 200);
    assert.equal(proxy(request("/api/terminal/term-carol-owned/events", cookieHeader)).status, 200);
    assert.equal(proxy(request("/api/models", cookieHeader)).status, 200);
  } finally {
    deleteWebUser(member.id, "secret");
  }
});

test("isolates cross-port cookies on 10.0.0.2 without re-stamping", () => {
  const token = createWebSessionToken("secret");
  const res = proxy(new NextRequest("http://10.0.0.2:30141/api/sessions", {
    headers: {
      Host: "10.0.0.2:30141",
      Cookie: `pi_web_session=bogus_from_30140; pi_web_session_30141=${token}`,
    },
  }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-middleware-next"), "1");
  assert.equal(res.headers.has("set-cookie"), false);
});

test("auto-migrates valid legacy pi_web_session cookie to port/scheme-scoped cookie", () => {
  const token = createWebSessionToken("secret");
  const httpRes = proxy(new NextRequest("http://10.0.0.2:30141/", {
    headers: {
      Host: "10.0.0.2:30141",
      Cookie: `pi_web_session=${token}`,
    },
  }));
  assert.equal(httpRes.status, 200);
  const httpCookie = httpRes.headers.get("set-cookie");
  assert.match(httpCookie, new RegExp(`^pi_web_session_30141=${token.replace(/\./g, "\\.")}`));
  assert.match(httpCookie, /HttpOnly/i);
  assert.match(httpCookie, /SameSite=Lax/i);
  assert.doesNotMatch(httpCookie, /;\s*Secure\b/i);

  const httpsRes = proxy(new NextRequest("http://10.0.0.2:30141/", {
    headers: {
      Host: "10.0.0.2:30441",
      "x-forwarded-proto": "https",
      Cookie: `pi_web_session=${token}`,
    },
  }));
  assert.equal(httpsRes.status, 200);
  const httpsCookie = httpsRes.headers.get("set-cookie");
  assert.match(httpsCookie, /^pi_web_session_s30441=/);
  assert.match(httpsCookie, /;\s*Secure\b/i);

  // Never stamp migrated cookie on /api/web-auth
  const authEndpointRes = proxy(new NextRequest("http://10.0.0.2:30141/api/web-auth", {
    headers: {
      Host: "10.0.0.2:30141",
      Cookie: `pi_web_session=${token}`,
    },
  }));
  assert.equal(authEndpointRes.status, 200);
  assert.equal(authEndpointRes.headers.has("set-cookie"), false);
});

test("suppresses WWW-Authenticate Basic challenge for browser API/SSE requests and preserves it for CLI", () => {
  const cors401 = proxy(request("/api/sessions", { "Sec-Fetch-Mode": "cors" }));
  assert.equal(cors401.status, 401);
  assert.equal(cors401.headers.has("www-authenticate"), false);

  const sse401 = proxy(request("/api/events/multiplex", { Accept: "text/event-stream" }));
  assert.equal(sse401.status, 401);
  assert.equal(sse401.headers.has("www-authenticate"), false);

  const browser401 = proxy(request("/api/sessions", {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0",
  }));
  assert.equal(browser401.status, 401);
  assert.equal(browser401.headers.has("www-authenticate"), false);

  const cli401 = proxy(request("/api/sessions", { "User-Agent": "curl/8.5.0" }));
  assert.equal(cli401.status, 401);
  assert.equal(cli401.headers.get("www-authenticate"), 'Basic realm="Agent Web Plus", charset="UTF-8"');
});

test("resolveSessionUserFromCookieStore resolves port, secure-variant, and legacy cookies for SSR", () => {
  const token = createWebSessionToken("secret");
  const storeFrom = (entries) => ({
    get(name) {
      return name in entries ? { value: entries[name] } : undefined;
    },
  });

  const userHttpPort = resolveSessionUserFromCookieStore(
    storeFrom({ pi_web_session_30141: token, pi_web_session: "invalid" }),
    new Headers({ host: "10.0.0.2:30141" }),
    "secret",
  );
  assert.equal(userHttpPort?.username, "pi");

  const userSecureDirect = resolveSessionUserFromCookieStore(
    storeFrom({ pi_web_session_s30441: token }),
    new Headers({ host: "10.0.0.2:30441" }),
    "secret",
  );
  assert.equal(userSecureDirect?.username, "pi");

  const userLegacy = resolveSessionUserFromCookieStore(
    storeFrom({ pi_web_session: token }),
    new Headers({ host: "10.0.0.2:30141" }),
    "secret",
  );
  assert.equal(userLegacy?.username, "pi");
});

test("sets no-store cache-control on page HTML responses and allows unauthenticated read-only share routes", () => {
  const token = createWebSessionToken("secret");
  const home = proxy(request("/", { Cookie: `pi_web_session=${token}` }));
  assert.equal(home.status, 200);
  assert.equal(home.headers.get("cache-control"), "private, no-cache, no-store, max-age=0, must-revalidate");

  const publicSharePage = proxy(request("/share/tok-abc-123"));
  assert.equal(publicSharePage.status, 200);
  assert.equal(publicSharePage.headers.get("x-middleware-next"), "1");
  assert.equal(publicSharePage.headers.get("cache-control"), "private, no-cache, no-store, max-age=0, must-revalidate");

  const publicShareApi = proxy(request("/api/share/tok-abc-123"));
  assert.equal(publicShareApi.status, 200);
  assert.equal(publicShareApi.headers.get("x-middleware-next"), "1");

  // Mutating / collection share routes still require authentication
  assert.equal(proxy(request("/api/share")).status, 401);
  assert.equal(
    proxy(new NextRequest("http://localhost/api/share", { method: "POST", headers: { Host: "localhost" } })).status,
    401,
  );
  assert.equal(
    proxy(new NextRequest("http://localhost/api/share/tok-abc-123", { method: "DELETE", headers: { Host: "localhost" } })).status,
    401,
  );
});
