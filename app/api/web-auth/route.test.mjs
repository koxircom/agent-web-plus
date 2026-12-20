import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const originalPassword = process.env.PI_WEB_PASSWORD;
const originalUsersFile = process.env.PI_WEB_USERS_FILE;
const tempRoot = mkdtempSync(path.join(tmpdir(), "awp-web-auth-route-"));
process.env.PI_WEB_USERS_FILE = path.join(tempRoot, "web-users.json");

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, POST, DELETE } = await jiti.import("./route.ts");
const { recordAuthSuccess } = await import("../../../lib/auth-throttle.ts");

before(() => { process.env.PI_WEB_PASSWORD = "correct horse battery staple"; });
beforeEach(() => { recordAuthSuccess(); });
after(() => {
  recordAuthSuccess();
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
  if (originalUsersFile === undefined) delete process.env.PI_WEB_USERS_FILE;
  else process.env.PI_WEB_USERS_FILE = originalUsersFile;
  rmSync(tempRoot, { recursive: true, force: true });
});

function request(method, body, headers = {}) {
  return new NextRequest("http://localhost/api/web-auth", {
    method,
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("logs in with one password and reports the signed session", async () => {
  let response = await POST(request("POST", { password: "wrong" }));
  assert.equal(response.status, 401);
  assert.equal(response.headers.has("set-cookie"), false);
  assert.equal(response.headers.get("retry-after"), "1");

  recordAuthSuccess();
  response = await POST(request("POST", { password: "correct horse battery staple" }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /^pi_web_session=v1\./);
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.match(cookie, /Path=\//i);

  const cookiePair = cookie.split(";", 1)[0];
  response = await GET(request("GET", undefined, { Cookie: cookiePair }));
  const statusPayload = await response.json();
  assert.equal(statusPayload.enabled, true);
  assert.equal(statusPayload.authenticated, true);
  assert.equal(statusPayload.multiUserEnabled, false);
  assert.equal(statusPayload.user?.username, "pi");
  assert.equal(statusPayload.user?.role, "admin");
});

test("blocks further attempts after a failure, even with the right password", async () => {
  let response = await POST(request("POST", { password: "wrong" }));
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Invalid password", retryAfterMs: 1000 });

  response = await POST(request("POST", { password: "correct horse battery staple" }));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "1");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.has("set-cookie"), false);
  const body = await response.json();
  assert.equal(body.error, "Too many failed attempts");
  assert.ok(body.retryAfterMs > 0 && body.retryAfterMs <= 1000);
});

test("logout clears the session cookie", async () => {
  const response = await DELETE(request("DELETE"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), /pi_web_session=;/);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/i);
});

test("rejects cross-origin login attempts", async () => {
  const response = await POST(request(
    "POST",
    { password: "correct horse battery staple" },
    { Origin: "https://attacker.example", "Sec-Fetch-Site": "cross-site" },
  ));
  assert.equal(response.status, 403);
});

test("issues distinct port- and scheme-scoped cookies across 30140, 30141, and 30441", async () => {
  const login30140 = await POST(new NextRequest("http://10.0.0.2:30140/api/web-auth", {
    method: "POST",
    headers: {
      Host: "10.0.0.2:30140",
      Origin: "http://10.0.0.2:30140",
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password: "correct horse battery staple" }),
  }));
  assert.equal(login30140.status, 200);
  const c30140 = login30140.headers.get("set-cookie");
  assert.match(c30140, /^pi_web_session_30140=v1\./);
  assert.doesNotMatch(c30140, /;\s*Secure\b/i);

  const login30141 = await POST(new NextRequest("http://10.0.0.2:30141/api/web-auth", {
    method: "POST",
    headers: {
      Host: "10.0.0.2:30141",
      Origin: "http://10.0.0.2:30141",
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password: "correct horse battery staple" }),
  }));
  assert.equal(login30141.status, 200);
  const c30141 = login30141.headers.get("set-cookie");
  assert.match(c30141, /^pi_web_session_30141=v1\./);

  const login30441 = await POST(new NextRequest("http://10.0.0.2:30141/api/web-auth", {
    method: "POST",
    headers: {
      Host: "10.0.0.2:30441",
      Origin: "https://10.0.0.2:30441",
      "x-forwarded-proto": "https",
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password: "correct horse battery staple" }),
  }));
  assert.equal(login30441.status, 200);
  const c30441 = login30441.headers.get("set-cookie");
  assert.match(c30441, /^pi_web_session_s30441=v1\./);
  assert.match(c30441, /;\s*Secure\b/i);
});

test("logout on 30140 clears pi_web_session_30140 and only clears legacy cookie if valid for this instance", async () => {
  const foreignRes = await DELETE(new NextRequest("http://10.0.0.2:30140/api/web-auth", {
    method: "DELETE",
    headers: {
      Host: "10.0.0.2:30140",
      Origin: "http://10.0.0.2:30140",
      "Sec-Fetch-Site": "same-origin",
      Cookie: "pi_web_session_30140=some; pi_web_session=foreign_invalid_from_30141",
    },
  }));
  assert.equal(foreignRes.status, 200);
  const foreignSetCookies = foreignRes.headers.getSetCookie();
  assert.equal(foreignSetCookies.some((c) => c.startsWith("pi_web_session_30140=;")), true);
  assert.equal(foreignSetCookies.some((c) => c.startsWith("pi_web_session=;")), false);

  // Now test with a valid legacy cookie for this instance
  const validLogin = await POST(request("POST", { password: "correct horse battery staple" }));
  const validLegacyPair = validLogin.headers.get("set-cookie").split(";", 1)[0];
  const ownLegacyRes = await DELETE(new NextRequest("http://10.0.0.2:30140/api/web-auth", {
    method: "DELETE",
    headers: {
      Host: "10.0.0.2:30140",
      Origin: "http://10.0.0.2:30140",
      "Sec-Fetch-Site": "same-origin",
      Cookie: validLegacyPair,
    },
  }));
  assert.equal(ownLegacyRes.status, 200);
  const ownSetCookies = ownLegacyRes.headers.getSetCookie();
  assert.equal(ownSetCookies.some((c) => c.startsWith("pi_web_session_30140=;")), true);
  assert.equal(ownSetCookies.some((c) => c.startsWith("pi_web_session=;")), true);
});
