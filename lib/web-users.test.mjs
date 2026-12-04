import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const tempRoot = mkdtempSync(path.join(tmpdir(), "pi-web-users-test-"));
const usersFile = path.join(tempRoot, "web-users.json");
const ownersFile = path.join(tempRoot, "web-session-owners.json");
const aliceDir = path.join(tempRoot, "alice-work");
const adminOnlyDir = path.join(tempRoot, "admin-secret");
mkdirSync(aliceDir, { recursive: true });
mkdirSync(adminOnlyDir, { recursive: true });

process.env.PI_WEB_USERS_FILE = usersFile;
const prevEnvPassword = process.env.PI_WEB_PASSWORD;
delete process.env.PI_WEB_PASSWORD;
process.env.PI_WEB_SESSION_OWNERS_FILE = ownersFile;
const termOwnersFile = path.join(tempRoot, "web-terminal-owners.json");
process.env.PI_WEB_TERMINAL_OWNERS_FILE = termOwnersFile;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const {
  changeOwnWebUserPassword,
  computePasswordVersion,
  createWebSessionTokenForUser,
  createWebUser,
  deleteWebUser,
  filterAllowedRootsForUser,
  isAnyAuthEnabled,
  isCwdAllowedForUser,
  isMultiUserConfigured,
  listSanitizedWebUsers,
  resolveRequestWebUser,
  updateWebUser,
  verifyAnyBasicAuthorization,
  verifyUserCredentials,
  verifyWebSessionTokenForUser,
} = await jiti.import("./web-users.ts");
const {
  deleteTerminalOwner,
  filterSessionsForUser,
  getSessionOwner,
  getTerminalOwner,
  isSessionVisibleToUser,
  isTerminalVisibleToUser,
  recordSessionOwner,
  recordTerminalOwner,
} = await jiti.import("./web-session-owners.ts");

test.after(() => {
  if (prevEnvPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = prevEnvPassword;
  delete process.env.PI_WEB_USERS_FILE;
  delete process.env.PI_WEB_SESSION_OWNERS_FILE;
  delete process.env.PI_WEB_TERMINAL_OWNERS_FILE;
  rmSync(tempRoot, { recursive: true, force: true });
});

test("multi-user starts disabled until enabled accounts exist and remains compatible with legacy env password", () => {
  assert.equal(isMultiUserConfigured(), false);
  assert.equal(isAnyAuthEnabled(undefined), false);
  assert.equal(isAnyAuthEnabled("env-secret"), true);

  const legacy = verifyUserCredentials("", "env-secret", "env-secret");
  assert.ok(legacy);
  assert.equal(legacy.role, "admin");
  assert.equal(legacy.username, "pi");
  assert.equal(legacy.isLegacyAdmin, true);
});

test("creates admin and member users, hashes passwords with scrypt, issues v2 tokens, and restricts member roots", () => {
  const admin = createWebUser({
    username: "koxir",
    displayName: "Koxir",
    password: "admin-pass-123",
    role: "admin",
  });
  assert.equal(admin.role, "admin");
  assert.equal("passwordHash" in admin, false);

  const alice = createWebUser({
    username: "alice",
    displayName: "Alice",
    password: "alice-pass-123",
    role: "member",
    allowedRoots: [aliceDir],
    defaultCwd: aliceDir,
  });
  assert.equal(alice.role, "member");
  assert.equal(isMultiUserConfigured(), true);
  assert.equal(isAnyAuthEnabled(undefined), true);

  const listed = listSanitizedWebUsers();
  assert.equal(listed.length, 2);

  // Credentials verification
  assert.equal(verifyUserCredentials("alice", "wrong", undefined), null);
  const resolvedAlice = verifyUserCredentials("Alice", "alice-pass-123", undefined);
  assert.ok(resolvedAlice);
  assert.equal(resolvedAlice.username, "alice");

  // Token signing & verification + tamper rejection
  const token = createWebSessionTokenForUser(resolvedAlice, "env-secret");
  assert.ok(token.startsWith("v2."));
  const verified = verifyWebSessionTokenForUser(token, "env-secret");
  assert.equal(verified?.username, "alice");
  assert.equal(verified?.role, "member");
  assert.equal(verifyWebSessionTokenForUser(`${token.slice(0, -1)}${token.endsWith("f") ? "0" : "f"}`, "env-secret"), null);

  // Basic auth for member
  const basicAlice = `Basic ${Buffer.from("alice:alice-pass-123", "utf8").toString("base64")}`;
  assert.equal(verifyAnyBasicAuthorization(basicAlice, "env-secret")?.username, "alice");

  // Request resolution via cookie & root whitelist enforcement
  const req = new Request("http://localhost/api/files", {
    headers: { Cookie: `pi_web_session=${token}` },
  });
  const reqUser = resolveRequestWebUser(req, "env-secret");
  assert.equal(reqUser?.username, "alice");

  const globalRoots = new Set([aliceDir.replace(/\\/g, "/"), adminOnlyDir.replace(/\\/g, "/")]);
  const filteredAlice = filterAllowedRootsForUser(globalRoots, reqUser);
  assert.equal(filteredAlice.has(aliceDir.replace(/\\/g, "/")), true);
  assert.equal(filteredAlice.has(adminOnlyDir.replace(/\\/g, "/")), false);
  assert.equal(isCwdAllowedForUser(aliceDir, reqUser), true);
  assert.equal(isCwdAllowedForUser(adminOnlyDir, reqUser), false);
  assert.equal(isCwdAllowedForUser(`${aliceDir}/../admin-secret`, reqUser), false);

  // Admin stays unrestricted
  const filteredAdmin = filterAllowedRootsForUser(globalRoots, admin);
  assert.equal(filteredAdmin.size, 2);
  assert.equal(isCwdAllowedForUser(adminOnlyDir, admin), true);
});

test("isolates sessions by owner or member allowedRoots and enforces last-admin protection", () => {
  const users = listSanitizedWebUsers();
  const koxir = users.find((u) => u.username === "koxir");
  const alice = users.find((u) => u.username === "alice");
  assert.ok(koxir && alice);

  recordSessionOwner("sess-admin", "koxir");
  recordSessionOwner("sess-alice", "alice");
  assert.equal(getSessionOwner("sess-alice"), "alice");

  const sessions = [
    { id: "sess-admin", cwd: adminOnlyDir },
    { id: "sess-alice", cwd: aliceDir },
    { id: "sess-legacy-alice-dir", cwd: aliceDir },
    { id: "sess-legacy-other-dir", cwd: adminOnlyDir },
  ];
  const aliceVisible = filterSessionsForUser(sessions, alice).map((s) => s.id);
  assert.deepEqual(aliceVisible, ["sess-alice", "sess-legacy-alice-dir"]);
  assert.equal(isSessionVisibleToUser({ id: "sess-admin", cwd: aliceDir }, alice), false);
  assert.equal(filterSessionsForUser(sessions, koxir).length, 4);

  // Last admin cannot be deleted or disabled when no env password is set
  assert.throws(() => deleteWebUser(koxir.id, undefined), /最后一个/);
  assert.throws(() => updateWebUser(koxir.id, { disabled: true }, undefined), /至少需保留/);

  // Disabling alice immediately invalidates her token
  const aliceToken = createWebSessionTokenForUser(alice, undefined);
  updateWebUser(alice.id, { disabled: true }, undefined);
  assert.equal(verifyWebSessionTokenForUser(aliceToken, undefined), null);
  deleteWebUser(alice.id, undefined);
});

test("revokes existing v2 cookies on password reset or self-service change and persists terminal ownership", () => {
  const bob = createWebUser({
    username: "bob",
    displayName: "Bob",
    password: "bob-initial-password",
    role: "member",
    allowedRoots: [aliceDir],
    defaultCwd: aliceDir,
  });
  const tokenBefore = createWebSessionTokenForUser(bob, undefined);
  assert.equal(verifyWebSessionTokenForUser(tokenBefore, undefined)?.username, "bob");

  assert.throws(() => changeOwnWebUserPassword(bob.id, "wrong-password", "bob-next-password"), /当前密码不正确/);

  changeOwnWebUserPassword(bob.id, "bob-initial-password", "bob-next-password");
  assert.equal(verifyWebSessionTokenForUser(tokenBefore, undefined), null);
  assert.equal(verifyUserCredentials("bob", "bob-next-password", undefined)?.username, "bob");

  const tokenAfter = createWebSessionTokenForUser(bob, undefined);
  assert.equal(verifyWebSessionTokenForUser(tokenAfter, undefined)?.username, "bob");

  // Admin password reset also rotates passwordHash -> invalidates tokenAfter
  updateWebUser(bob.id, { password: "bob-admin-reset-password" }, undefined);
  assert.equal(verifyWebSessionTokenForUser(tokenAfter, undefined), null);
  assert.equal(computePasswordVersion("a") !== computePasswordVersion("b"), true);

  // Terminal ownership persistence & visibility
  recordTerminalOwner("term-bob", "bob");
  recordTerminalOwner("term-admin", "koxir");
  assert.equal(getTerminalOwner("term-bob"), "bob");
  assert.equal(isTerminalVisibleToUser("term-bob", bob, adminOnlyDir), true);
  assert.equal(isTerminalVisibleToUser("term-admin", bob, aliceDir), false);
  deleteTerminalOwner("term-bob");
  assert.equal(getTerminalOwner("term-bob"), null);

  deleteWebUser(bob.id, undefined);
});
