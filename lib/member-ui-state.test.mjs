import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { createJiti } from "jiti";

const tempDir = mkdtempSync(path.join(tmpdir(), "pi-member-ui-state-"));
const origPassword = process.env.PI_WEB_PASSWORD;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;
const origUsersFile = process.env.PI_WEB_USERS_FILE;
const origUserStateDir = process.env.PI_WEB_USER_STATE_DIR;

process.env.PI_WEB_PASSWORD = "admin-secret-pw";
process.env.PI_CODING_AGENT_DIR = path.join(tempDir, "agent");
process.env.PI_WEB_USERS_FILE = path.join(tempDir, "web-users.json");
process.env.PI_WEB_USER_STATE_DIR = path.join(tempDir, "user-state");
mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
mkdirSync(path.join(tempDir, "work"), { recursive: true });

writeFileSync(
  path.join(process.env.PI_CODING_AGENT_DIR, "models.json"),
  JSON.stringify(
    {
      providers: {
        secretProvider: {
          baseUrl: "https://api.example.com",
          apiKey: "sk-super-secret-do-not-leak",
          models: [],
        },
      },
      pinnedSessions: [{ id: "admin-pin", name: "Admin Pin", pinnedAt: 1000 }],
      pinnedRevision: 10,
      archivedSessions: [{ id: "admin-arch", name: "Admin Arch", cwd: "/work", archivedAt: 1000 }],
      archivedRevision: 10,
    },
    null,
    2,
  ),
  "utf8",
);

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const {
  assertSafeMemberUsername,
  getMemberUiStatePath,
  mutateMemberArchivedSessionsAsync,
  readMemberUiState,
  updateMemberUiState,
} = await jiti.import("./member-ui-state.ts");
const { createWebUser, createWebSessionTokenForUser } = await jiti.import("./web-users.ts");
const { readModelsConfig } = await jiti.import("./models-config-store.ts");
const { GET: uiStateGet, PUT: uiStatePut } = await jiti.import("../app/api/user-ui-state/route.ts");
const { POST: archiveOpsPost } = await jiti.import("../app/api/archive-operations/route.ts");
const { GET: hiddenGet, POST: hiddenPost } = await jiti.import("../app/api/hidden-projects/route.ts");
const { GET: enhGet, HEAD: enhHead } = await jiti.import("../app/api/enhancement-state/route.ts");
const { POST: enhOpsPost } = await jiti.import("../app/api/enhancement-state/operations/route.ts");
const { createWebSessionToken } = await jiti.import("./web-auth.ts");

let aliceCookie = "";
let bobCookie = "";
let adminCookie = "";

before(() => {
  const alice = createWebUser({
    username: "alice",
    displayName: "Alice",
    password: "alice-password-1",
    role: "member",
    allowedRoots: [path.join(tempDir, "work")],
    defaultCwd: path.join(tempDir, "work"),
  });
  const bob = createWebUser({
    username: "bob",
    displayName: "Bob",
    password: "bob-password-1",
    role: "member",
    allowedRoots: [path.join(tempDir, "work")],
    defaultCwd: path.join(tempDir, "work"),
  });
  aliceCookie = `pi_web_session=${createWebSessionTokenForUser(alice)}`;
  bobCookie = `pi_web_session=${createWebSessionTokenForUser(bob)}`;
  adminCookie = `pi_web_session=${createWebSessionToken(process.env.PI_WEB_PASSWORD)}`;
});

after(() => {
  if (origPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = origPassword;
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = origAgentDir;
  if (origUsersFile === undefined) delete process.env.PI_WEB_USERS_FILE;
  else process.env.PI_WEB_USERS_FILE = origUsersFile;
  if (origUserStateDir === undefined) delete process.env.PI_WEB_USER_STATE_DIR;
  else process.env.PI_WEB_USER_STATE_DIR = origUserStateDir;
  rmSync(tempDir, { recursive: true, force: true });
});

function apiRequest(pathname, method, cookie, body) {
  return new Request(`http://localhost${pathname}`, {
    method,
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      Cookie: cookie,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

test("rejects unsafe or path-traversal member usernames", () => {
  assert.equal(assertSafeMemberUsername("Alice_1"), "alice_1");
  for (const bad of ["", "../admin", "a/b", "a\\b", ".hidden", "user name"]) {
    assert.throws(() => assertSafeMemberUsername(bad), TypeError);
  }
});

test("isolates pins, watermarks, shortcuts, archives, hidden-projects, and enhancement-state between members and admin", async () => {
  // 1. Admin GET /api/user-ui-state never leaks providers/secrets
  const adminGetRes = await uiStateGet(apiRequest("/api/user-ui-state", "GET", adminCookie));
  assert.equal(adminGetRes.status, 200);
  const adminJson = await adminGetRes.json();
  assert.equal(adminJson.scope, "global");
  assert.equal("providers" in adminJson, false);
  assert.equal(adminJson.pinnedSessions[0].id, "admin-pin");

  // 2. Alice starts empty and never sees admin-pin or admin-arch
  const aliceInitialRes = await uiStateGet(apiRequest("/api/user-ui-state", "GET", aliceCookie));
  assert.equal(aliceInitialRes.status, 200);
  const aliceInitial = await aliceInitialRes.json();
  assert.equal(aliceInitial.scope, "member");
  assert.equal(aliceInitial.username, "alice");
  assert.equal("providers" in aliceInitial, false);
  assert.deepEqual(aliceInitial.pinnedSessions, []);
  assert.deepEqual(aliceInitial.archivedSessions, []);

  // 3. Rejects unknown/secret keys in PUT /api/user-ui-state
  const badPutRes = await uiStatePut(
    apiRequest("/api/user-ui-state", "PUT", aliceCookie, { providers: { hack: {} } }),
  );
  assert.equal(badPutRes.status, 400);

  // 4. Alice pins a session, Bob has separate pins, admin models.json untouched
  const alicePutRes = await uiStatePut(
    apiRequest("/api/user-ui-state", "PUT", aliceCookie, {
      pinnedSessions: [{ id: "alice-sess-1", name: "Alice S1", pinnedAt: 2000 }],
      pinnedRevision: 100,
      sessionReadWatermarks: { "alice-sess-1": 2000 },
      sessionReadWatermarksRevision: 101,
    }),
  );
  assert.equal(alicePutRes.status, 200);
  assert.equal((await uiStateGet(apiRequest("/api/user-ui-state", "GET", bobCookie))).status, 200);
  const bobState = await (await uiStateGet(apiRequest("/api/user-ui-state", "GET", bobCookie))).json();
  assert.deepEqual(bobState.pinnedSessions, []);
  assert.equal(readModelsConfig().pinnedSessions[0].id, "admin-pin");

  // 5. Alice archive operations mutate ONLY alice's ui-state.json
  const aliceArchRes = await archiveOpsPost(
    apiRequest("/api/archive-operations", "POST", aliceCookie, {
      operations: [
        {
          id: "alice-arch-1",
          expected: null,
          desired: { id: "alice-arch-1", name: "Alice Arch", cwd: "/work", archivedAt: 3000 },
        },
      ],
    }),
  );
  assert.equal(aliceArchRes.status, 200);
  assert.equal(readMemberUiState("alice").archivedSessions.length, 1);
  assert.equal(readMemberUiState("bob").archivedSessions.length, 0);
  assert.equal(readModelsConfig().archivedSessions[0].id, "admin-arch");
  const diskAlice = JSON.parse(readFileSync(getMemberUiStatePath("alice"), "utf8"));
  assert.equal("providers" in diskAlice, false);

  // 6. Member hidden-projects isolated
  const hpItem = { engine: "pi", connectionId: null, key: "/work/a", root: "/work/a" };
  const aliceHpPost = await hiddenPost(apiRequest("/api/hidden-projects", "POST", aliceCookie, { project: hpItem, hidden: true }));
  assert.equal(aliceHpPost.status, 200);
  const bobHpGet = await (await hiddenGet(apiRequest("/api/hidden-projects", "GET", bobCookie))).json();
  assert.deepEqual(bobHpGet.projects, []);

  // 7. Member enhancement-state: fresh GET returns 200 (zero 409 noise), HEAD absent -> POST creates -> isolated
  const freshHead = await enhHead(apiRequest("/api/enhancement-state", "HEAD", aliceCookie));
  assert.equal(freshHead.status, 200);
  assert.equal(freshHead.headers.get("x-pi-enhancement-state"), "absent");

  const freshGet = await enhGet(apiRequest("/api/enhancement-state", "GET", aliceCookie));
  assert.equal(freshGet.status, 200);
  const freshJson = await freshGet.json();
  assert.equal(freshJson.ok, true);

  const postEnh = await enhOpsPost(
    apiRequest("/api/enhancement-state/operations", "POST", aliceCookie, {
      operations: [
        {
          opId: "op-alice-1",
          type: "session_color_set",
          timestamp: Date.now(),
          sessionId: "alice-sess-1",
          color: "blue",
        },
      ],
    }),
  );
  assert.equal(postEnh.status, 200);
  const aliceEnhAfter = await (await enhGet(apiRequest("/api/enhancement-state", "GET", aliceCookie))).json();
  const bobEnhAfter = await (await enhGet(apiRequest("/api/enhancement-state", "GET", bobCookie))).json();
  assert.equal(aliceEnhAfter.state.sessionColors["alice-sess-1"], "blue");
  assert.deepEqual(bobEnhAfter.state.sessionColors, {});

  // 8. Member updateMemberUiState helper refuses bad keys directly
  await assert.rejects(() => updateMemberUiState("alice", { providers: {} }), TypeError);
  await assert.equal((await mutateMemberArchivedSessionsAsync("alice", [{ id: "alice-arch-1", expected: null, desired: { id: "alice-arch-1", name: "X", cwd: "/work", archivedAt: 1 } }])).ok, false);
});
