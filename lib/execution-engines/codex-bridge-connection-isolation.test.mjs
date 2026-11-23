import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const dir = await mkdtemp(join(tmpdir(), "codex-bridge-isolation-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = dir;

const legacyKey = Symbol.for("pi-web.codex-bridge-connection");
const stateMapKey = Symbol.for("pi-web.codex-bridge-connections");
const previousLegacyState = globalThis[legacyKey];
const previousStateMap = globalThis[stateMapKey];
delete globalThis[legacyKey];
delete globalThis[stateMapKey];

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
});
const settings = await jiti.import("../execution-engine-settings.ts");
const registryApi = await jiti.import("../codex-connection-registry.ts");
const bridge = await jiti.import("./codex-bridge-client.ts");

await settings.saveExecutionEngineSettings({
  defaultEngine: "codex",
  codex: {
    enabled: true,
    url: "http://legacy.example",
    username: "legacy-user",
    password: "synthetic-legacy-password",
  },
}, { agentDir: dir });
const migrated = await settings.migrateLegacyCodexSettings(0, { agentDir: dir });
const alpha = await registryApi.createCodexConnection({
  name: "Alpha",
  url: "http://shared.example",
  username: "shared-user",
  password: "synthetic-shared-password",
}, migrated.revision, { agentDir: dir });
const beta = await registryApi.createCodexConnection({
  name: "Beta",
  url: "http://shared.example",
  username: "shared-user",
  password: "synthetic-shared-password",
}, alpha.revision, { agentDir: dir });
const alphaId = alpha.connections.find(item => item.name === "Alpha").id;
const betaId = beta.connections.find(item => item.name === "Beta").id;

after(async () => {
  if (previousLegacyState === undefined) delete globalThis[legacyKey];
  else globalThis[legacyKey] = previousLegacyState;
  if (previousStateMap === undefined) delete globalThis[stateMapKey];
  else globalThis[stateMapKey] = previousStateMap;
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(dir, { recursive: true, force: true });
});

function resetBridgeState() {
  delete globalThis[legacyKey];
  const cache = globalThis[stateMapKey];
  if (cache instanceof Map) cache.clear();
}

function response(body, status = 200, cookies = []) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { getSetCookie: () => cookies },
    json: async () => body,
  };
}

function requestFor(id) {
  return bridge.codexBridgeRequest(
    "/api/sessions/fixture/action",
    { action: "inspect" },
    { connectionId: id },
  );
}

async function waitUntil(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
  assert.equal(predicate(), true, "timed out waiting for independent login flight");
}

function installImmediateFetch() {
  const logins = [];
  const actions = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    if (url.pathname === "/api/login") {
      const credentials = JSON.parse(init.body);
      logins.push({ url: url.origin, ...credentials });
      const cookie = "sid=login-" + logins.length;
      return response({}, 200, [cookie]);
    }
    if (url.pathname === "/api/auth") {
      const cookie = headers.get("cookie") ?? "";
      return response({ authenticated: true, csrf: "csrf-" + cookie.replace("sid=", "") });
    }
    actions.push({
      url: url.origin,
      cookie: headers.get("cookie"),
      csrf: headers.get("x-csrf-token"),
      method: init.method,
    });
    return response({ ok: true });
  };
  return { logins, actions };
}

test("same credentials still get per-ID cookies and CSRF; legacy calls keep the old slot", async () => {
  const originalFetch = globalThis.fetch;
  resetBridgeState();
  const fixture = installImmediateFetch();
  try {
    await requestFor(alphaId);
    await requestFor(betaId);
    await requestFor(alphaId);

    assert.equal(fixture.logins.length, 2);
    assert.deepEqual(fixture.actions.map(item => item.cookie), [
      "sid=login-1",
      "sid=login-2",
      "sid=login-1",
    ]);
    assert.deepEqual(fixture.actions.map(item => item.csrf), [
      "csrf-login-1",
      "csrf-login-2",
      "csrf-login-1",
    ]);
    assert.equal(globalThis[stateMapKey].size, 2);

    await bridge.codexBridgeRequest("/api/projects");
    assert.equal(fixture.logins.length, 3);
    assert.equal(globalThis[legacyKey].cookie, "sid=login-3");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("different IDs run independent login flights while the same ID coalesces", { timeout: 5000 }, async () => {
  const originalFetch = globalThis.fetch;
  resetBridgeState();
  let notifyLogins;
  const loginsStarted = new Promise(resolve => { notifyLogins = resolve; });
  const releases = new Map();
  let loginCount = 0;
  const actions = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    if (url.pathname === "/api/login") {
      const user = JSON.parse(init.body).username;
      loginCount++;
      const ordinal = loginCount;
      return new Promise(resolve => {
        releases.set(user + ":" + ordinal, () => resolve(response({}, 200, ["sid=" + user + "-" + ordinal])));
        notifyLogins();
      });
    }
    if (url.pathname === "/api/auth") {
      const cookie = headers.get("cookie") ?? "";
      return response({ authenticated: true, csrf: "csrf-" + cookie.replace("sid=", "") });
    }
    actions.push({ cookie: headers.get("cookie"), csrf: headers.get("x-csrf-token") });
    return response({ ok: true });
  };

  try {
    const pendingAlpha = requestFor(alphaId);
    const pendingBeta = requestFor(betaId);
    await loginsStarted;
    await waitUntil(() => releases.size === 2);
    assert.equal(loginCount, 2, "different connection IDs must not share a login flight");
    for (const release of releases.values()) release();
    await Promise.all([pendingAlpha, pendingBeta]);
    assert.equal(actions.length, 2);

    resetBridgeState();
    loginCount = 0;
    releases.clear();
    const pendingOne = requestFor(alphaId);
    const pendingTwo = requestFor(alphaId);
    await loginsStarted;
    await waitUntil(() => releases.size === 1);
    assert.equal(loginCount, 1, "the same ID and credential revision should share a flight");
    for (const release of releases.values()) release();
    await Promise.all([pendingOne, pendingTwo]);
    assert.equal(actions.length, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("changing credentials under the same ID replaces auth state and fences an in-flight old login", { timeout: 5000 }, async () => {
  const originalFetch = globalThis.fetch;
  resetBridgeState();
  const releases = new Map();
  const loginBodies = [];
  const actions = [];
  let notifyLogin;
  let blockLogins = false;
  const loginStarted = new Promise(resolve => { notifyLogin = resolve; });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    if (url.pathname === "/api/login") {
      const credentials = JSON.parse(init.body);
      loginBodies.push(credentials);
      if (!blockLogins) return response({}, 200, ["sid=" + credentials.username]);
      return new Promise(resolve => {
        releases.set(credentials.username, () => resolve(response({}, 200, ["sid=" + credentials.username])));
        notifyLogin();
      });
    }
    if (url.pathname === "/api/auth") {
      const cookie = headers.get("cookie") ?? "";
      return response({ authenticated: true, csrf: "csrf-" + cookie.replace("sid=", "") });
    }
    actions.push({ cookie: headers.get("cookie"), csrf: headers.get("x-csrf-token") });
    return response({ ok: true });
  };

  try {
    const firstIdentity = await bridge.codexBridgeConnectionIdentity(alphaId);
    await bridge.codexBridgeRequest("/api/sessions/fixture/action", { action: "inspect" }, {
      connectionId: alphaId,
      connectionIdentity: firstIdentity,
    });
    const firstCookie = actions.at(-1).cookie;
    const firstCsrf = actions.at(-1).csrf;

    const current = await registryApi.readCodexConnectionRegistry({ agentDir: dir });
    const alphaNow = current.connections.find(item => item.id === alphaId);
    const updated = await registryApi.updateCodexConnectionCredentials(
      alphaId,
      { username: "alpha-updated", password: "synthetic-alpha-updated-password" },
      current.revision,
      { agentDir: dir },
    );
    const nextIdentity = await bridge.codexBridgeConnectionIdentity(alphaId);
    assert.notEqual(nextIdentity, firstIdentity);
    await bridge.codexBridgeRequest("/api/sessions/fixture/action", { action: "inspect" }, {
      connectionId: alphaId,
      connectionIdentity: nextIdentity,
    });
    assert.equal(loginBodies.length, 2);
    assert.deepEqual(loginBodies[1], { username: "alpha-updated", password: "synthetic-alpha-updated-password" });
    assert.notEqual(actions.at(-1).cookie, firstCookie);
    assert.notEqual(actions.at(-1).csrf, firstCsrf);

    // A new credential snapshot replaces the map entry. The old login may finish,
    // but its detached state cannot issue the actual request or overwrite the new cache.
    resetBridgeState();
    releases.clear();
    loginBodies.length = 0;
    actions.length = 0;
    const oldRegistry = await registryApi.readCodexConnectionRegistry({ agentDir: dir });
    const staleUsername = oldRegistry.connections.find(item => item.id === alphaId).username;
    blockLogins = true;
    const staleRequest = requestFor(alphaId);
    await loginStarted;
    await waitUntil(() => releases.has(staleUsername));

    const latest = await registryApi.updateCodexConnectionCredentials(
      alphaId,
      { username: "alpha-latest", password: "synthetic-alpha-latest-password" },
      updated.revision,
      { agentDir: dir },
    );
    // No second bridge request is made after the update. Releasing the old
    // login must still trigger a fresh registry check before its business call.
    releases.get(staleUsername)();
    await assert.rejects(staleRequest, error => error.status === 409 && error.code === "codex_session_refresh");
    assert.deepEqual(actions, []);
    assert.equal(loginBodies.length, 1);
    assert.notEqual(
      globalThis[stateMapKey].get(dir + "::" + alphaId).signature,
      await bridge.codexBridgeConnectionIdentity(alphaId),
    );
    assert.equal(latest.revision > updated.revision, true);
    assert.equal(alphaNow.id, alphaId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("credential change while a newer login runs cannot send the older request", { timeout: 5000 }, async () => {
  const originalFetch = globalThis.fetch;
  resetBridgeState();
  const releases = new Map();
  const actions = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    if (url.pathname === "/api/login") {
      const credentials = JSON.parse(init.body);
      return new Promise(resolve => releases.set(credentials.username, () => resolve(response({}, 200, ["sid=" + credentials.username]))));
    }
    if (url.pathname === "/api/auth") return response({ authenticated: true, csrf: "csrf-" + (headers.get("cookie") ?? "").replace("sid=", "") });
    actions.push(headers.get("cookie"));
    return response({ ok: true });
  };
  try {
    const before = await registryApi.readCodexConnectionRegistry({ agentDir: dir });
    const oldName = before.connections.find(item => item.id === alphaId).username;
    const staleRequest = requestFor(alphaId);
    await waitUntil(() => releases.has(oldName));
    await registryApi.updateCodexConnectionCredentials(alphaId, { username: "alpha-concurrent", password: "synthetic-password" }, before.revision, { agentDir: dir });
    const currentRequest = requestFor(alphaId);
    await waitUntil(() => releases.has("alpha-concurrent"));
    releases.get("alpha-concurrent")();
    await currentRequest;
    releases.get(oldName)();
    await assert.rejects(staleRequest, error => error.status === 409 && error.code === "codex_session_refresh");
    assert.deepEqual(actions, ["sid=alpha-concurrent"]);
  } finally { globalThis.fetch = originalFetch; }
});
