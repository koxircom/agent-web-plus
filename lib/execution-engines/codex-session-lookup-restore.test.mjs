import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(join(tmpdir(), "pi-codex-lookup-restore-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
const jiti = createJiti(import.meta.url, { alias: { "server-only": "next/dist/compiled/server-only/empty.js" } });
const settings = await jiti.import("../execution-engine-settings.ts");
const registryApi = await jiti.import("../codex-connection-registry.ts");
const engine = await jiti.import("./codex-engine.ts");
const connectionKey = Symbol.for("pi-web.codex-bridge-connection");
const connectionsKey = Symbol.for("pi-web.codex-bridge-connections");
const previousConnection = globalThis[connectionKey];
const previousConnections = globalThis[connectionsKey];
const previousFetch = globalThis.fetch;

await settings.saveExecutionEngineSettings({
  defaultEngine: "codex",
  codex: { enabled: true, url: "http://legacy.example", username: "legacy", password: "fixture" },
}, { agentDir });
let registry = await settings.migrateLegacyCodexSettings(0, { agentDir });
registry = await registryApi.createCodexConnection({ name: "Alpha", url: "http://alpha.example", username: "alpha", password: "fixture" }, registry.revision, { agentDir });
registry = await registryApi.createCodexConnection({ name: "Beta", url: "http://beta.example", username: "beta", password: "fixture" }, registry.revision, { agentDir });
const beta = registry.connections.find(item => item.name === "Beta").id;
const thread = "11111111-1111-4111-8111-111111111111";
const sessionId = `codex:${beta}:${thread}`;

after(async () => {
  globalThis.fetch = previousFetch;
  if (previousConnection === undefined) delete globalThis[connectionKey]; else globalThis[connectionKey] = previousConnection;
  if (previousConnections === undefined) delete globalThis[connectionsKey]; else globalThis[connectionsKey] = previousConnections;
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

function resetBridge() {
  delete globalThis[connectionKey];
  const connections = globalThis[connectionsKey];
  if (connections instanceof Map) connections.clear();
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: { getSetCookie: () => ["sid=fixture"] }, json: async () => body };
}

function installFetch(metadata, onMetadata) {
  resetBridge();
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ origin: url.origin, path: url.pathname + url.search });
    if (url.pathname === "/api/login") return response({});
    if (url.pathname === "/api/auth") return response({ authenticated: true, csrf: "fixture" });
    if (url.pathname === `/api/sessions/${thread}` && url.searchParams.get("metadata") === "1") {
      return onMetadata ? onMetadata(url, init) : response(typeof metadata === "function" ? metadata(url) : metadata);
    }
    assert.fail(`Unexpected fixture request: ${url.pathname}`);
  };
  return calls;
}

function lookupRequest(query, signal) {
  return new Request(`http://localhost/api/sessions/${encodeURIComponent(sessionId)}?${query}`, { signal });
}

const validMeta = {
  id: thread, title: "Scoped restore", cwd: "/beta/work", status: "idle", connected: false, sequence: 1,
  recency: 1_798_000_000_000,
};

test("plain Codex lookup keeps the exists/sessionId contract", async () => {
  const calls = installFetch(validMeta);
  const result = await engine.readCodexSession(sessionId, lookupRequest("lookup=1"));
  assert.deepEqual(result, { exists: true, sessionId });
  assert.deepEqual(calls.filter(call => call.path.includes("metadata=1")).map(call => call.origin), ["http://beta.example"]);
  assert.equal(calls.some(call => /history|timeline/.test(call.path)), false);
});

test("restore lookup projects metadata from the immutable connection encoded in the session ID", async () => {
  const calls = installFetch(validMeta);
  const result = await engine.readCodexSession(sessionId, lookupRequest("lookup=1&restore=1"));
  assert.deepEqual(Object.keys(result).sort(), ["exists", "info", "sessionId"]);
  assert.equal(result.exists, true);
  assert.equal(result.sessionId, sessionId);
  assert.equal(result.info.id, sessionId);
  assert.equal(result.info.path, sessionId);
  assert.equal(result.info.cwd, "/beta/work");
  assert.equal(result.info.name, "Scoped restore");
  assert.equal(result.info.projectRoot, "/beta/work");
  assert.equal(result.info.projectKey, "codex:/beta/work");
  assert.equal(result.info.modified, new Date(validMeta.recency).toISOString());
  assert.deepEqual(calls.filter(call => call.path.includes("metadata=1")).map(call => call.origin), ["http://beta.example"]);
  assert.equal(calls.some(call => /history|timeline/.test(call.path)), false);
});

test("restore lookup fails closed for missing or mismatched metadata identity and cwd", async () => {
  for (const metadata of [
    { ...validMeta, id: "22222222-2222-4222-8222-222222222222" },
    { ...validMeta, cwd: "" },
    { ...validMeta, cwd: "relative/work" },
    { id: thread, cwd: "/beta/work" },
    null,
  ]) {
    installFetch(metadata);
    await assert.rejects(
      engine.readCodexSession(sessionId, lookupRequest("lookup=1&restore=1")),
      error => error?.code === "codex_malformed_response" && error.status === 502,
    );
  }
});

test("restore lookup rejects metadata if the bound connection identity changes in flight", async () => {
  let release;
  let metadataStarted;
  const started = new Promise(resolve => { metadataStarted = resolve; });
  const pendingMetadata = new Promise(resolve => { release = resolve; });
  installFetch(validMeta, async (_url, init) => {
    metadataStarted();
    await pendingMetadata;
    return response(validMeta);
  });
  const pending = engine.readCodexSession(sessionId, lookupRequest("lookup=1&restore=1"));
  await started;
  const current = await registryApi.readCodexConnectionRegistry({ agentDir });
  registry = await registryApi.updateCodexConnectionCredentials(beta, { password: "changed-fixture" }, current.revision, { agentDir });
  release();
  await assert.rejects(pending, error => error?.code === "codex_session_refresh" && error.status === 409);
});

test("restore lookup forwards request cancellation to the scoped metadata read", async () => {
  let metadataStarted;
  const started = new Promise(resolve => { metadataStarted = resolve; });
  installFetch(undefined, (_url, init) => new Promise((_resolve, reject) => {
    metadataStarted(init.signal);
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  }));
  const controller = new AbortController();
  const pending = engine.readCodexSession(sessionId, lookupRequest("lookup=1&restore=1", controller.signal));
  const signal = await started;
  assert.equal(signal.aborted, false);
  controller.abort();
  await assert.rejects(pending, error => error?.name === "AbortError");
});

test("membership verifies immutable source, target ID, and recognized status", async () => {
  for (const status of ["active", "archived", "missing", "unknown"]) {
    resetBridge();const calls=[];
    globalThis.fetch = async input => {
      const url = new URL(String(input)); calls.push(url.origin + url.pathname);
      if (url.pathname === "/api/login") return response({});
      if (url.pathname === "/api/auth") return response({ authenticated: true, csrf: "fixture" });
      if (url.pathname === `/api/sessions/${thread}/membership`) return response({ id: thread, membership: status });
      assert.fail(`Unexpected path ${url.pathname}`);
    };
    assert.deepEqual(await engine.codexSessionMembership(sessionId), {sessionId, membership: status});
    assert(calls.includes(`http://beta.example/api/sessions/${thread}/membership`));
  }
  for (const body of [{id:'wrong',membership:'active'}, {id:thread,membership:'yes'}, null]) {
    resetBridge(); globalThis.fetch=async input=>{const u=new URL(String(input));if(u.pathname==='/api/login')return response({});if(u.pathname==='/api/auth')return response({authenticated:true,csrf:'fixture'});return response(body)};
    await assert.rejects(engine.codexSessionMembership(sessionId), error => error?.code==='codex_malformed_response');
  }
});

test("membership rejects a changed connection identity while the authority response is in flight", async () => {
  let release, started;
  const begin = new Promise(resolve => { started = resolve; });
  const delay = new Promise(resolve => { release = resolve; });
  resetBridge();
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/login") return response({});
    if (url.pathname === "/api/auth") return response({ authenticated: true, csrf: "fixture" });
    if (url.pathname === `/api/sessions/${thread}/membership`) {
      started();
      await delay;
      return response({ id: thread, membership: "active" });
    }
    assert.fail("unexpected endpoint");
  };
  const pending = engine.codexSessionMembership(sessionId);
  await begin;
  const current = await registryApi.readCodexConnectionRegistry({ agentDir });
  registry = await registryApi.updateCodexConnectionCredentials(beta, { password: "changed-again-fixture" }, current.revision, { agentDir });
  release();
  await assert.rejects(pending, error => error?.code === "codex_session_refresh");
});
