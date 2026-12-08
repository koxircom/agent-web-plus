import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const tempRoot = mkdtempSync(path.join(tmpdir(), "pi-web-users-route-"));
const usersFile = path.join(tempRoot, "web-users.json");
const ownersFile = path.join(tempRoot, "web-session-owners.json");
const aliceDir = path.join(tempRoot, "alice-dir");
const adminDir = path.join(tempRoot, "admin-dir");
mkdirSync(aliceDir, { recursive: true });
mkdirSync(adminDir, { recursive: true });

const prevUsersFile = process.env.PI_WEB_USERS_FILE;
const prevOwnersFile = process.env.PI_WEB_SESSION_OWNERS_FILE;
const prevEnvPw = process.env.PI_WEB_PASSWORD;
process.env.PI_WEB_USERS_FILE = usersFile;
process.env.PI_WEB_SESSION_OWNERS_FILE = ownersFile;
process.env.PI_WEB_PASSWORD = "env-master-secret";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const usersRoute = await jiti.import("./route.ts");
const authRoute = await jiti.import("../web-auth/route.ts");
const diffBundleRoute = await jiti.import("../git/diff-bundle/route.ts");
const { allowFileRoot, getAllowedFileRootsForRequest, isFilePathAllowed } = await jiti.import("@/lib/file-access.ts");
const { recordAuthSuccess } = await jiti.import("@/lib/auth-throttle.ts");

test.after(() => {
  recordAuthSuccess();
  if (prevUsersFile === undefined) delete process.env.PI_WEB_USERS_FILE;
  else process.env.PI_WEB_USERS_FILE = prevUsersFile;
  if (prevOwnersFile === undefined) delete process.env.PI_WEB_SESSION_OWNERS_FILE;
  else process.env.PI_WEB_SESSION_OWNERS_FILE = prevOwnersFile;
  if (prevEnvPw === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = prevEnvPw;
  rmSync(tempRoot, { recursive: true, force: true });
});

function nextReq(url, init = {}) {
  return new NextRequest(url, {
    ...init,
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      ...(init.headers || {}),
    },
  });
}

test("admin creates member account, member logs in via /api/web-auth, and member is denied admin APIs & outside roots", async () => {
  // 1. Admin logs in via legacy PI_WEB_PASSWORD
  const adminLogin = await authRoute.POST(nextReq("http://localhost/api/web-auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "env-master-secret" }),
  }));
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.headers.get("set-cookie")?.split(";")[0];
  assert.ok(adminCookie?.startsWith("pi_web_session=v1."));

  // 2. Admin creates a member account scoped to aliceDir
  const createRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({
      action: "create",
      username: "alice",
      displayName: "Alice",
      password: "alice-secret-password",
      role: "member",
      allowedRoots: [aliceDir],
      defaultCwd: aliceDir,
    }),
  }));
  assert.equal(createRes.status, 200);
  const createdJson = await createRes.json();
  assert.equal(createdJson.user.username, "alice");
  assert.equal("passwordHash" in createdJson.user, false);

  // 3. GET /api/web-auth now advertises multiUserEnabled: true
  const statusRes = await authRoute.GET(nextReq("http://localhost/api/web-auth"));
  const statusJson = await statusRes.json();
  assert.equal(statusJson.multiUserEnabled, true);

  // 4. Member logs in and gets v2 cookie
  const aliceLogin = await authRoute.POST(nextReq("http://localhost/api/web-auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "alice-secret-password" }),
  }));
  assert.equal(aliceLogin.status, 200);
  const aliceCookie = aliceLogin.headers.get("set-cookie")?.split(";")[0];
  assert.ok(aliceCookie?.startsWith("pi_web_session=v2."));

  // 5. Member cannot manage users (403)
  const forbiddenManage = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: aliceCookie },
    body: JSON.stringify({ action: "create", username: "bob", password: "password123" }),
  }));
  assert.equal(forbiddenManage.status, 403);

  // 6. Member allowed roots and git diff-bundle route deny adminDir while allowing aliceDir
  allowFileRoot(aliceDir);
  allowFileRoot(adminDir);
  const aliceRoots = await getAllowedFileRootsForRequest(nextReq("http://localhost/api/files", { headers: { Cookie: aliceCookie } }));
  assert.equal(isFilePathAllowed(aliceDir, aliceRoots), true);
  assert.equal(isFilePathAllowed(adminDir, aliceRoots), false);

  const forbiddenBundle = await diffBundleRoute.GET(nextReq(
    `http://localhost/api/git/diff-bundle?cwd=${encodeURIComponent(adminDir)}`,
    { headers: { Cookie: aliceCookie } },
  ));
  assert.equal(forbiddenBundle.status, 403);

  // 7. Member self-service change_password rotates v2 cookie and invalidates old cookie
  const badChangeRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: aliceCookie },
    body: JSON.stringify({
      action: "change_password",
      currentPassword: "wrong-password",
      newPassword: "alice-new-password-456",
    }),
  }));
  assert.equal(badChangeRes.status, 400);

  const changeRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: aliceCookie },
    body: JSON.stringify({
      action: "change_password",
      currentPassword: "alice-secret-password",
      newPassword: "alice-new-password-456",
    }),
  }));
  assert.equal(changeRes.status, 200);
  const rotatedCookie = changeRes.headers.get("set-cookie")?.split(";")[0];
  assert.ok(rotatedCookie?.startsWith("pi_web_session=v2."));
  assert.notEqual(rotatedCookie, aliceCookie);

  // Old cookie must now be rejected (401 from /api/web-users GET)
  const oldCookieRes = await usersRoute.GET(nextReq("http://localhost/api/web-users", {
    headers: { Cookie: aliceCookie },
  }));
  assert.equal(oldCookieRes.status, 401);

  // Rotated cookie remains valid
  const newCookieRes = await usersRoute.GET(nextReq("http://localhost/api/web-users", {
    headers: { Cookie: rotatedCookie },
  }));
  assert.equal(newCookieRes.status, 200);

  // Member aliases change_self_password & update_self_rules also work cleanly
  const selfRuleRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: rotatedCookie },
    body: JSON.stringify({
      action: "update_self_rules",
      personalPromptRules: "Prefer concise diffs",
    }),
  }));
  assert.equal(selfRuleRes.status, 200);

  const aliasChangeRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: rotatedCookie },
    body: JSON.stringify({
      action: "change_self_password",
      currentPassword: "alice-new-password-456",
      newPassword: "alice-new-password-789",
    }),
  }));
  assert.equal(aliasChangeRes.status, 200);
  const aliasRotatedCookie = aliasChangeRes.headers.get("set-cookie")?.split(";")[0];
  assert.ok(aliasRotatedCookie?.startsWith("pi_web_session=v2."));
  assert.equal((await usersRoute.GET(nextReq("http://localhost/api/web-users", { headers: { Cookie: rotatedCookie } }))).status, 401);
  assert.equal((await usersRoute.GET(nextReq("http://localhost/api/web-users", { headers: { Cookie: aliasRotatedCookie } }))).status, 200);
});

test("legacy pi admin can change password via /api/web-users, rotating v1 to v2 cookie and revoking env password", async () => {
  recordAuthSuccess();
  const initialLogin = await authRoute.POST(nextReq("http://localhost/api/web-auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "env-master-secret" }),
  }));
  assert.equal(initialLogin.status, 200);
  const v1Cookie = initialLogin.headers.get("set-cookie")?.split(";")[0];
  assert.ok(v1Cookie?.startsWith("pi_web_session=v1."));

  const changeRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: v1Cookie },
    body: JSON.stringify({
      action: "change_password",
      currentPassword: "env-master-secret",
      newPassword: "rotated-master-secret-2",
    }),
  }));
  assert.equal(changeRes.status, 200);
  const changeJson = await changeRes.json();
  assert.equal(changeJson.ok, true);
  assert.equal(changeJson.user?.username, "pi");
  assert.equal(changeJson.user?.isLegacyAdmin, true);

  const rotatedV2Cookie = changeRes.headers.get("set-cookie")?.split(";")[0];
  assert.ok(rotatedV2Cookie?.startsWith("pi_web_session=v2."));

  // Old v1 cookie is immediately rejected
  assert.equal((await usersRoute.GET(nextReq("http://localhost/api/web-users", { headers: { Cookie: v1Cookie } }))).status, 401);

  // Rotated v2 cookie stays authenticated and GET reports hasLegacyPasswordOverride: true
  const selfRes = await usersRoute.GET(nextReq("http://localhost/api/web-users?scope=self", {
    headers: { Cookie: rotatedV2Cookie },
  }));
  assert.equal(selfRes.status, 200);
  const selfJson = await selfRes.json();
  assert.equal(selfJson.hasLegacyPasswordOverride, true);
  assert.equal(selfJson.currentUser?.username, "pi");

  // Old env password fails login, new password succeeds
  recordAuthSuccess();
  const oldLoginRes = await authRoute.POST(nextReq("http://localhost/api/web-auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "env-master-secret" }),
  }));
  assert.equal(oldLoginRes.status, 401);

  recordAuthSuccess();
  const newLoginRes = await authRoute.POST(nextReq("http://localhost/api/web-auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "rotated-master-secret-2" }),
  }));
  assert.equal(newLoginRes.status, 200);
  assert.ok(newLoginRes.headers.get("set-cookie")?.startsWith("pi_web_session=v2."));
});
