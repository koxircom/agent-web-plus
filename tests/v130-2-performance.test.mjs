import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const projectRoot = process.cwd();
const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
  interopDefault: true,
  moduleCache: false,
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

test("web-users stat-cache serves clean clones and invalidates immediately after mutations and file switches", async (t) => {
  const dirA = mkdtempSync(path.join(tmpdir(), "pi-v1302-wu-a-"));
  const dirB = mkdtempSync(path.join(tmpdir(), "pi-v1302-wu-b-"));
  const fileA = path.join(dirA, "web-users.json");
  const fileB = path.join(dirB, "web-users.json");
  const prevFile = process.env.PI_WEB_USERS_FILE;
  const prevPw = process.env.PI_WEB_PASSWORD;

  const mod = await jiti.import("../lib/web-users.ts");
  t.after(() => {
    mod.clearWebUsersStoreCache();
    if (prevFile === undefined) delete process.env.PI_WEB_USERS_FILE;
    else process.env.PI_WEB_USERS_FILE = prevFile;
    if (prevPw === undefined) delete process.env.PI_WEB_PASSWORD;
    else process.env.PI_WEB_PASSWORD = prevPw;
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  });

  process.env.PI_WEB_PASSWORD = "master-secret-password";
  process.env.PI_WEB_USERS_FILE = fileA;
  mod.clearWebUsersStoreCache();

  const alice = mod.createWebUser({
    username: "perf_alice",
    displayName: "Perf Alice",
    password: "alice-password-1",
    role: "member",
    allowedRoots: [dirA],
  });
  assert.equal(mod.listSanitizedWebUsers().length, 1);
  // Warm cache hit
  assert.equal(mod.listSanitizedWebUsers()[0].displayName, "Perf Alice");

  mod.updateWebUser(alice.id, { displayName: "Perf Alice Updated" });
  assert.equal(mod.listSanitizedWebUsers()[0].displayName, "Perf Alice Updated");

  // Switching PI_WEB_USERS_FILE isolates stores
  process.env.PI_WEB_USERS_FILE = fileB;
  assert.equal(mod.listSanitizedWebUsers().length, 0);

  process.env.PI_WEB_USERS_FILE = fileA;
  mod.deleteWebUser(alice.id);
  assert.equal(mod.listSanitizedWebUsers().length, 0);
});

test("GET /api/web-users?scope=self returns slim capability payload while default GET returns full catalog", async (t) => {
  const base = mkdtempSync(path.join(tmpdir(), "pi-v1302-route-"));
  const usersFile = path.join(base, "web-users.json");
  const prevFile = process.env.PI_WEB_USERS_FILE;
  const prevPw = process.env.PI_WEB_PASSWORD;
  const prevAgent = process.env.PI_CODING_AGENT_DIR;

  process.env.PI_WEB_USERS_FILE = usersFile;
  process.env.PI_WEB_PASSWORD = "admin-test-password";
  process.env.PI_CODING_AGENT_DIR = base;

  const { clearWebUsersStoreCache } = await jiti.import("../lib/web-users.ts");
  const usersRoute = await jiti.import("../app/api/web-users/route.ts");
  const authRoute = await jiti.import("../app/api/web-auth/route.ts");
  const { recordAuthSuccess } = await jiti.import("../lib/auth-throttle.ts");

  t.after(() => {
    clearWebUsersStoreCache();
    recordAuthSuccess();
    if (prevFile === undefined) delete process.env.PI_WEB_USERS_FILE;
    else process.env.PI_WEB_USERS_FILE = prevFile;
    if (prevPw === undefined) delete process.env.PI_WEB_PASSWORD;
    else process.env.PI_WEB_PASSWORD = prevPw;
    if (prevAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgent;
    rmSync(base, { recursive: true, force: true });
  });

  const loginRes = await authRoute.POST(
    nextReq("http://localhost/api/web-auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "admin-test-password" }),
    }),
  );
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);

  const selfRes = await usersRoute.GET(
    nextReq("http://localhost/api/web-users?scope=self", { headers: { Cookie: cookie } }),
  );
  assert.equal(selfRes.status, 200);
  const selfBody = await selfRes.json();
  assert.equal(selfBody.authEnabled, true);
  assert.equal(selfBody.canManage, true);
  assert.equal(selfBody.currentUser?.username, "pi");
  assert.equal("users" in selfBody, false);
  assert.equal("groups" in selfBody, false);
  assert.equal("catalogSkills" in selfBody, false);

  const fullRes = await usersRoute.GET(
    nextReq("http://localhost/api/web-users", { headers: { Cookie: cookie } }),
  );
  assert.equal(fullRes.status, 200);
  const fullBody = await fullRes.json();
  assert.equal(fullBody.canManage, true);
  assert.ok(Array.isArray(fullBody.users));
  assert.ok(Array.isArray(fullBody.groups));
  assert.ok(Array.isArray(fullBody.catalogSkills));
});

test("admin-skills-catalog caches repeated scans and invalidates on dir change or explicit clear", async (t) => {
  const fakeHome = mkdtempSync(path.join(tmpdir(), "pi-v1302-skills-"));
  const skillsDir = path.join(fakeHome, ".agents", "skills");
  mkdirSync(path.join(skillsDir, "alpha-skill"), { recursive: true });
  writeFileSync(
    path.join(skillsDir, "alpha-skill", "SKILL.md"),
    "---\nname: alpha-skill\ndescription: First cached skill\n---\nBody\n",
  );

  const { clearAdminSkillsCatalogCache, discoverAdminSkillsCatalog } = await jiti.import(
    "../lib/admin-skills-catalog.ts",
  );
  t.after(() => {
    clearAdminSkillsCatalogCache();
    rmSync(fakeHome, { recursive: true, force: true });
  });

  clearAdminSkillsCatalogCache();
  const first = discoverAdminSkillsCatalog({ homeDir: fakeHome });
  assert.deepEqual(first, [{ name: "alpha-skill", description: "First cached skill" }]);

  // Mutating returned object does not corrupt cached entry
  first[0].description = "mutated";
  const second = discoverAdminSkillsCatalog({ homeDir: fakeHome });
  assert.equal(second[0].description, "First cached skill");

  // Adding a new skill directory updates dir signature and invalidates cache
  mkdirSync(path.join(skillsDir, "beta-skill"), { recursive: true });
  writeFileSync(
    path.join(skillsDir, "beta-skill", "SKILL.md"),
    "---\nname: beta-skill\ndescription: Newly added skill\n---\n",
  );
  const third = discoverAdminSkillsCatalog({ homeDir: fakeHome });
  assert.equal(third.length, 2);
  assert.equal(third[1].name, "beta-skill");
});

test("skills-service coalesces concurrent calls and supports explicit invalidation", async (t) => {
  const base = mkdtempSync(path.join(tmpdir(), "pi-v1302-svc-"));
  const cwd = path.join(base, "proj");
  mkdirSync(cwd, { recursive: true });
  const prevAgent = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = base;

  const { invalidateSkillsCache, loadSkillsWithInstallInfo } = await jiti.import("../lib/skills-service.ts");
  t.after(() => {
    invalidateSkillsCache();
    if (prevAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgent;
    rmSync(base, { recursive: true, force: true });
  });

  invalidateSkillsCache();
  const [a, b] = await Promise.all([loadSkillsWithInstallInfo(cwd), loadSkillsWithInstallInfo(cwd)]);
  assert.equal(a, b);
  const c = await loadSkillsWithInstallInfo(cwd);
  assert.equal(c, a);

  invalidateSkillsCache();
  const d = await loadSkillsWithInstallInfo(cwd);
  assert.notEqual(d, a);
});

test("listSessionSummaries caches summary scans and resets cleanly on invalidateSessionListCache", async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), "pi-v1302-sess-"));
  const prevAgent = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  const reader = await jiti.import("../lib/session-reader.ts");
  t.after(() => {
    reader.invalidateSessionListCache();
    if (prevAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgent;
    rmSync(agentDir, { recursive: true, force: true });
  });

  reader.invalidateSessionListCache();
  const [s1, s2] = await Promise.all([reader.listSessionSummaries(), reader.listSessionSummaries()]);
  assert.strictEqual(s1, s2, "concurrent summary reads must coalesce to same cached array");
  const s3 = await reader.listSessionSummaries();
  assert.strictEqual(s3, s1, "repeat summary read within TTL must return cached array");

  reader.invalidateSessionListCache();
  const s4 = await reader.listSessionSummaries();
  assert.notStrictEqual(s4, s1, "invalidateSessionListCache must force fresh summary scan");
});

test("global-settings-file handles 6 concurrent reads without lock-backoff stalls and reflects updates", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-v1302-gs-"));
  const settingsPath = path.join(dir, "settings.json");
  writeFileSync(settingsPath, JSON.stringify({ defaultTools: ["read", "bash"], theme: "dark" }, null, 2));

  const {
    clearGlobalSettingsReadCache,
    readGlobalSettings,
    updateGlobalSettings,
  } = await jiti.import("../lib/global-settings-file.ts");

  t.after(() => {
    clearGlobalSettingsReadCache();
    rmSync(dir, { recursive: true, force: true });
  });

  clearGlobalSettingsReadCache();
  const t0 = performance.now();
  const results = await Promise.all(
    Array.from({ length: 6 }, () => readGlobalSettings(settingsPath, (s) => s.theme)),
  );
  const elapsedMs = performance.now() - t0;
  assert.deepEqual(results, Array(6).fill("dark"));
  assert.ok(elapsedMs < 500, `Expected <500ms for 6 concurrent reads, took ${elapsedMs.toFixed(1)}ms`);

  await updateGlobalSettings(settingsPath, (s) => {
    s.theme = "light";
  });
  const updatedTheme = await readGlobalSettings(settingsPath, (s) => s.theme);
  assert.equal(updatedTheme, "light");
});

test("getCachedModelRuntimeWithExtensions coalesces concurrent loads and invalidates on models.json edit", async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), "pi-v1302-rt-"));
  const prevAgent = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  writeFileSync(path.join(agentDir, "settings.json"), "{}\n");

  const {
    getCachedModelRuntimeWithExtensions,
    invalidateModelRuntimeCache,
  } = await jiti.import("../lib/model-runtime.ts");

  t.after(() => {
    invalidateModelRuntimeCache();
    if (prevAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgent;
    rmSync(agentDir, { recursive: true, force: true });
  });

  invalidateModelRuntimeCache();
  const [r1, r2] = await Promise.all([
    getCachedModelRuntimeWithExtensions(),
    getCachedModelRuntimeWithExtensions(),
  ]);
  assert.strictEqual(r1, r2);
  const r3 = await getCachedModelRuntimeWithExtensions();
  assert.strictEqual(r3, r1);

  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: {} }));
  const r4 = await getCachedModelRuntimeWithExtensions();
  assert.notStrictEqual(r4, r1);
});

test("shared-models-config-fetch coalesces concurrent GETs and invalidates on PUT", async (t) => {
  const {
    fetchSharedModelsConfig,
    setSharedModelsConfigCacheEnabledForTests,
  } = await jiti.import("../lib/shared-models-config-fetch.ts");

  t.after(() => {
    setSharedModelsConfigCacheEnabledForTests(null);
  });

  setSharedModelsConfigCacheEnabledForTests(true);
  let calls = 0;
  let version = 1;
  const mockFetch = async (_url, init) => {
    calls += 1;
    if ((init?.method || "GET") === "PUT") {
      version += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    await new Promise((r) => setTimeout(r, 15));
    return new Response(JSON.stringify({ providers: {}, version }), { status: 200 });
  };

  const [a, b, c] = await Promise.all([
    fetchSharedModelsConfig("/api/models-config", { cache: "no-store" }, mockFetch),
    fetchSharedModelsConfig("/api/models-config", { cache: "no-store" }, mockFetch),
    fetchSharedModelsConfig("/api/models-config", { cache: "no-store" }, mockFetch),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.json.version, 1);
  assert.equal(b.json.version, 1);
  assert.equal(c.json.version, 1);

  await fetchSharedModelsConfig("/api/models-config", { method: "PUT", body: "{}" }, mockFetch);
  const afterPut = await fetchSharedModelsConfig("/api/models-config", { cache: "no-store" }, mockFetch);
  assert.equal(calls, 3);
  assert.equal(afterPut.json.version, 2);
});

test("UI wiring contracts for bootstrap fast-path, chunk preload, and boot quietness hold", async () => {
  const [appShellSrc, sidebarWrapperSrc, badgeSrc, bootstrapSrc, modalSrc, webClientSrc] =
    await Promise.all([
      readFile(path.join(projectRoot, "components/AppShell.tsx"), "utf8"),
      readFile(path.join(projectRoot, "components/app-shell/AppShellSidebar.tsx"), "utf8"),
      readFile(path.join(projectRoot, "components/WebUserFooterBadge.tsx"), "utf8"),
      readFile(path.join(projectRoot, "components/NativeClientBootstrap.tsx"), "utf8"),
      readFile(path.join(projectRoot, "components/AccountPermissionsModal.tsx"), "utf8"),
      readFile(path.join(projectRoot, "lib/web-user-client.ts"), "utf8"),
    ]);

  assert.match(appShellSrc, /useAppShellExecutionEngine\(\{\s*bootstrap,/);
  assert.match(appShellSrc, /const sidebarCtx = useMemo\(\(\) => \(\{\s*bootstrap,/);
  assert.match(appShellSrc, /<AppShellSidebar\s+ctx=\{sidebarCtx\}/);
  assert.match(sidebarWrapperSrc, /bootstrap=\{catalogEngine === "pi" && !catalogConnectionId \? bootstrap : undefined\}/);
  assert.match(badgeSrc, /preloadAccountPermissionsModal/);
  assert.doesNotMatch(bootstrapSrc, /__PI_ENH_PRELOAD_MODELS_CACHE__\?\.\(\)|bootNativeEnhancementsRuntime/);
  assert.match(webClientSrc, /\/api\/web-users\?scope=self/);
  assert.match(modalSrc, /primeWebUserCapabilitiesFromResponse/);
});

test("modal-open-controllers isolate account/settings state and coalesce Account Modal prefetches", async (t) => {
  const {
    getAccountModalOpen,
    setAccountModalOpen,
    subscribeAccountModalOpen,
    getSettingsSection,
    setSettingsSection,
    subscribeSettingsSection,
    prefetchAccountModalPayload,
    prefetchAccountModels,
    resetModalOpenControllersForTests,
  } = await jiti.import("../lib/modal-open-controllers.ts");
  const {
    primeWebUserCapabilitiesFromResponse,
    resetWebUserCapabilitiesCache,
  } = await jiti.import("../lib/web-user-client.ts");

  const prevWindow = globalThis.window;
  t.after(() => {
    resetModalOpenControllersForTests();
    resetWebUserCapabilitiesCache();
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  resetModalOpenControllersForTests();
  let accountEvents = 0;
  let settingsEvents = 0;
  const unsubAcc = subscribeAccountModalOpen(() => { accountEvents += 1; });
  const unsubSet = subscribeSettingsSection(() => { settingsEvents += 1; });

  setAccountModalOpen(true);
  assert.equal(getAccountModalOpen(), true);
  assert.equal(accountEvents, 1);
  assert.equal(settingsEvents, 0);

  setSettingsSection("general");
  assert.equal(getSettingsSection(), "general");
  assert.equal(settingsEvents, 1);
  assert.equal(accountEvents, 1);

  unsubAcc();
  unsubSet();
  setAccountModalOpen(false);
  assert.equal(accountEvents, 1);

  let usersCalls = 0;
  let activeUserId = "u1";
  const mockUsersFetch = async () => {
    usersCalls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return new Response(
      JSON.stringify({
        authEnabled: true,
        hasEnvPassword: true,
        multiUserEnabled: true,
        canManage: true,
        currentUser: { id: activeUserId, username: activeUserId, displayName: activeUserId, role: "admin" },
        users: [],
        groups: [],
        knowledgeScopes: [],
        groupPresets: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const [p1, p2] = await Promise.all([
    prefetchAccountModalPayload({ fetchImpl: mockUsersFetch }),
    prefetchAccountModalPayload({ fetchImpl: mockUsersFetch }),
  ]);
  assert.equal(usersCalls, 1);
  assert.equal(p1?.currentUser?.id, "u1");
  assert.equal(p2?.currentUser?.id, "u1");

  // Within fresh-skip window (5s), repeat prefetch hits memory with 0 network calls
  const p3 = await prefetchAccountModalPayload({ fetchImpl: mockUsersFetch });
  assert.equal(usersCalls, 1);
  assert.equal(p3?.currentUser?.id, "u1");

  // User identity switch invalidates cached payload immediately
  globalThis.window = {};
  primeWebUserCapabilitiesFromResponse({
    authEnabled: true,
    canManage: true,
    currentUser: { id: "u2", username: "u2", displayName: "U2", role: "admin" },
  });
  activeUserId = "u2";
  const p4 = await prefetchAccountModalPayload({ fetchImpl: mockUsersFetch });
  assert.equal(usersCalls, 2);
  assert.equal(p4?.currentUser?.id, "u2");

  // Force refresh bypasses fresh-skip window
  const p5 = await prefetchAccountModalPayload({ force: true, fetchImpl: mockUsersFetch });
  assert.equal(usersCalls, 3);
  assert.equal(p5?.currentUser?.id, "u2");

  let modelCalls = 0;
  const mockModelsFetch = async () => {
    modelCalls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return new Response(
      JSON.stringify({ modelList: [{ id: "m1", name: "Model One", provider: "demo" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  const [m1, m2] = await Promise.all([
    prefetchAccountModels("/workspace/work", { fetchImpl: mockModelsFetch }),
    prefetchAccountModels("/workspace/work", { fetchImpl: mockModelsFetch }),
  ]);
  assert.equal(modelCalls, 1);
  assert.equal(m1?.[0]?.key, "demo/m1");
  assert.equal(m2?.[0]?.key, "demo/m1");
});

test("primeWebUserCapabilitiesSilent never mutates server globals and primes browser cache without fetch", async (t) => {
  const {
    getCachedWebUserCapabilities,
    primeWebUserCapabilitiesSilent,
    resetWebUserCapabilitiesCache,
    resolveWebUserCapabilities,
  } = await jiti.import("../lib/web-user-client.ts");

  const prevWindow = globalThis.window;
  t.after(() => {
    resetWebUserCapabilitiesCache();
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  // Server context (no window): silent prime must return normalized caps without mutating module global
  delete globalThis.window;
  resetWebUserCapabilitiesCache();
  const ssrCaps = primeWebUserCapabilitiesSilent({
    authEnabled: true,
    canManage: false,
    currentUser: { id: "u-mem", username: "member1", displayName: "Member 1", role: "member" },
  });
  assert.equal(ssrCaps.loaded, true);
  assert.equal(ssrCaps.canManage, false);
  assert.equal(getCachedWebUserCapabilities().loaded, false);

  // Browser context: silent prime populates cache cleanly so resolveWebUserCapabilities avoids network
  globalThis.window = {};
  primeWebUserCapabilitiesSilent({
    authEnabled: true,
    canManage: true,
    currentUser: { id: "admin", username: "pi", displayName: "Admin", role: "admin" },
  });
  assert.equal(getCachedWebUserCapabilities().loaded, true);
  let networkHit = false;
  const resolved = await resolveWebUserCapabilities({
    fetchImpl: async () => {
      networkHit = true;
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(networkHit, false);
  assert.equal(resolved.currentUser?.username, "pi");
});

test("v1.30.3 SSR webUserBoot boundary, enhancement-state storm guard, and isolated modal hosts hold", async () => {
  const [pageSrc, sidebarSrc, modalsSrc, appShellSrc, badgeSrc] = await Promise.all([
    readFile(path.join(projectRoot, "app/page.tsx"), "utf8"),
    readFile(path.join(projectRoot, "components/SessionSidebar.tsx"), "utf8"),
    readFile(path.join(projectRoot, "components/app-shell/AppShellModals.tsx"), "utf8"),
    readFile(path.join(projectRoot, "components/AppShell.tsx"), "utf8"),
    readFile(path.join(projectRoot, "components/WebUserFooterBadge.tsx"), "utf8"),
  ]);

  const unauthIdx = pageSrc.indexOf("if (authEnabled && !webUser)");
  const webUserBootIdx = pageSrc.indexOf("const webUserBoot: WebUserBootSnapshot");
  assert.ok(unauthIdx > 0 && webUserBootIdx > unauthIdx, "webUserBoot must only be built after unauthenticated guard");
  assert.match(pageSrc, /<AppShell bootstrap=\{bootstrap\} initialWebUser=\{webUserBoot\} \/>/);

  assert.match(sidebarSrc, /pi-enh-durable-state-mutated/);
  assert.match(sidebarSrc, /rerenderRafRef\.current = requestAnimationFrame/);
  assert.match(modalsSrc, /useSyncExternalStore/);
  assert.match(modalsSrc, /getResolvedAccountPermissionsModal/);
  assert.match(modalsSrc, /getResolvedSettingsPanel/);
  assert.doesNotMatch(appShellSrc, /useState<[^>]*>\(\s*null\s*\);\s*\/\/ settingsSection/);
  assert.match(badgeSrc, /prefetchAccountModalPayload/);
});
