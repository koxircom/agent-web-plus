import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const {
  canUseWebFeature,
  getCachedWebUserCapabilities,
  resetWebUserCapabilitiesCache,
  resolveWebUserCapabilities,
} = await jiti.import("./web-user-client.ts");

test("resolves member and admin capabilities and fails open on unmocked network errors", async () => {
  resetWebUserCapabilitiesCache();

  const memberCaps = await resolveWebUserCapabilities({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          authEnabled: true,
          canManage: false,
          currentUser: { id: "u1", username: "alice", displayName: "Alice", role: "member" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  });
  assert.equal(memberCaps.loaded, true);
  assert.equal(memberCaps.authEnabled, true);
  assert.equal(memberCaps.canManage, false);
  assert.equal(memberCaps.role, "member");
  assert.equal(memberCaps.currentUser?.username, "alice");

  const adminCaps = await resolveWebUserCapabilities({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          authEnabled: true,
          canManage: true,
          currentUser: { id: "admin", username: "admin", displayName: "Admin", role: "admin" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  });
  assert.equal(adminCaps.loaded, true);
  assert.equal(adminCaps.canManage, true);
  assert.equal(adminCaps.role, "admin");

  const unauthCaps = await resolveWebUserCapabilities({
    fetchImpl: async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
  });
  assert.equal(unauthCaps.authEnabled, true);
  assert.equal(unauthCaps.canManage, false);
  assert.equal(unauthCaps.role, "member");

  const fallbackCaps = await resolveWebUserCapabilities({
    fetchImpl: async () => {
      throw new Error("network unavailable");
    },
  });
  assert.equal(fallbackCaps.loaded, true);
  assert.equal(fallbackCaps.canManage, true);
});

test("deduplicates concurrent browser capability fetches cleanly", async () => {
  const prevWindow = globalThis.window;
  let fetchCount = 0;
  try {
    globalThis.window = {
      fetch: async () => {
        fetchCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            authEnabled: true,
            canManage: false,
            currentUser: { id: "u2", username: "bob", displayName: "Bob", role: "member" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    };
    resetWebUserCapabilitiesCache();
    const [a, b, c] = await Promise.all([
      resolveWebUserCapabilities(),
      resolveWebUserCapabilities(),
      resolveWebUserCapabilities(),
    ]);
    assert.equal(fetchCount, 1);
    assert.equal(a.canManage, false);
    assert.equal(b.currentUser?.username, "bob");
    assert.equal(c.role, "member");
    assert.equal(getCachedWebUserCapabilities().canManage, false);
  } finally {
    resetWebUserCapabilitiesCache();
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test("resolves effective feature permissions for restricted members vs defaults vs admins", async () => {
  resetWebUserCapabilitiesCache();

  const restrictedCaps = await resolveWebUserCapabilities({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          authEnabled: true,
          canManage: false,
          currentUser: {
            id: "sales-1",
            username: "haiqin",
            displayName: "海琴",
            role: "member",
            effectivePermissions: {
              permissions: {
                allowTerminal: false,
                allowFileWrite: false,
                allowGit: false,
                allowSkillsView: true,
                allowPersonalMemory: true,
                allowWriteTools: false,
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  });
  assert.equal(restrictedCaps.permissions.allowGit, false);
  assert.equal(restrictedCaps.permissions.allowTerminal, false);
  assert.equal(restrictedCaps.permissions.allowSkillsView, true);
  assert.equal(canUseWebFeature(restrictedCaps, "allowGit"), false);
  assert.equal(canUseWebFeature(restrictedCaps, "allowTerminal"), false);
  assert.equal(canUseWebFeature(restrictedCaps, "allowSkillsView"), true);

  const legacyMemberCaps = await resolveWebUserCapabilities({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          authEnabled: true,
          canManage: false,
          currentUser: { id: "plain-1", username: "bob", displayName: "Bob", role: "member" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  });
  assert.equal(legacyMemberCaps.permissions.allowGit, true);
  assert.equal(legacyMemberCaps.permissions.allowTerminal, true);
  assert.equal(canUseWebFeature(legacyMemberCaps, "allowGit"), true);

  const adminCaps = await resolveWebUserCapabilities({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          authEnabled: true,
          canManage: true,
          currentUser: {
            id: "admin",
            username: "admin",
            displayName: "Admin",
            role: "admin",
            effectivePermissions: { permissions: { allowGit: false } },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  });
  assert.equal(adminCaps.permissions.allowGit, true);
  assert.equal(canUseWebFeature(adminCaps, "allowGit"), true);
});
