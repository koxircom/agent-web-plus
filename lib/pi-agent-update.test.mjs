import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  PI_AGENT_UPDATE_STORAGE_KEY,
  parseSemVer,
  isNewerSemVer,
  getPiAgentUpdateState,
  checkPiAgentUpdate,
} = await jiti.import("./pi-agent-update.ts");
const { primeWebUserCapabilitiesSilent, resetWebUserCapabilitiesCache } = await jiti.import("./web-user-client.ts");

test("parseSemVer and isNewerSemVer compare versions cleanly", () => {
  assert.deepEqual(parseSemVer("v1.41.0"), [1, 41, 0]);
  assert.equal(parseSemVer("invalid"), null);
  assert.equal(isNewerSemVer("1.42.0", "1.41.0"), true);
  assert.equal(isNewerSemVer("1.41.0", "1.41.0"), false);
  assert.equal(isNewerSemVer("1.40.9", "1.41.0"), false);
});

test("getPiAgentUpdateState restores matching cache and ignores stale version after kernel upgrade", () => {
  const win1 = { __PI_OFFICIAL_AGENT_VERSION__: "1.0.0" };
  const validStorage = {
    getItem: () =>
      JSON.stringify({
        currentVersion: "1.0.0",
        latestVersion: "1.1.0",
        updateAvailable: true,
        releaseUrl: "https://example.invalid/release",
        checkedAt: Date.now(),
      }),
  };
  const s1 = getPiAgentUpdateState(win1, validStorage, "k", 60000);
  assert.equal(s1.latestVersion, "1.1.0");
  assert.equal(s1.updateAvailable, true);
  assert.equal(getPiAgentUpdateState(win1, validStorage, "k", 60000), s1);

  const win2 = { __PI_OFFICIAL_AGENT_VERSION__: "1.0.0" };
  const staleStorage = {
    getItem: () =>
      JSON.stringify({
        currentVersion: "0.9.0",
        latestVersion: "1.0.0",
        updateAvailable: true,
        checkedAt: Date.now(),
      }),
  };
  const s2 = getPiAgentUpdateState(win2, staleStorage, "k", 60000);
  assert.equal(s2.currentVersion, "1.0.0");
  assert.equal(s2.updateAvailable, false);
  assert.equal(s2.latestVersion, null);
});

test("checkPiAgentUpdate fetches upstream on force and skips admin probe for restricted members", async () => {
  const prevWin = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const storageMap = new Map();
  const events = [];
  const requestedUrls = [];

  globalThis.localStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    clear: () => storageMap.clear(),
    key: (i) => Array.from(storageMap.keys())[i] ?? null,
    get length() {
      return storageMap.size;
    },
  };
  globalThis.window = {
    __PI_OFFICIAL_AGENT_VERSION__: "0.87.1",
    dispatchEvent: (ev) => events.push(ev.type),
  };

  try {
    resetWebUserCapabilitiesCache();
    primeWebUserCapabilitiesSilent({
      authEnabled: true,
      canManage: true,
      currentUser: { id: "u1", username: "admin", displayName: "Admin", role: "admin" },
    });
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      if (String(url).includes("/api/pi-update")) {
        return { ok: true, json: async () => ({ latestVersion: "0.88.0" }) };
      }
      if (String(url).includes("registry.npmjs.org")) {
        return { ok: true, json: async () => ({ version: "0.89.0" }) };
      }
      return { ok: false, json: async () => ({}) };
    };

    const state = await checkPiAgentUpdate(true);
    assert.equal(state.latestVersion, "0.89.0");
    assert.equal(state.updateAvailable, true);
    assert.ok(storageMap.has(PI_AGENT_UPDATE_STORAGE_KEY));
    assert.ok(events.includes("pi-agent-update-state-change"));
    assert.ok(requestedUrls.some((u) => u.includes("registry.npmjs.org")));

    // Restricted member skips /api/pi-update and upstream
    requestedUrls.length = 0;
    storageMap.clear();
    delete globalThis.window.__PI_AGENT_UPDATE_STATE__;
    resetWebUserCapabilitiesCache();
    primeWebUserCapabilitiesSilent({
      authEnabled: true,
      canManage: false,
      currentUser: { id: "m1", username: "member", displayName: "Member", role: "member" },
    });
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      return { ok: true, json: async () => ({ latestVersion: "9.9.9" }) };
    };
    const memberState = await checkPiAgentUpdate(true);
    assert.equal(memberState.latestVersion, null);
    assert.equal(requestedUrls.some((u) => u.includes("/api/pi-update")), false);
  } finally {
    resetWebUserCapabilitiesCache();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
  }
});
