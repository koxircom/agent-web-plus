import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(join(tmpdir(), "pi-codex-status-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
const jiti = createJiti(import.meta.url, { alias: { "server-only": "next/dist/compiled/server-only/empty.js" } });
const { CodexStatusRevision, readCodexCatalogCache, rememberCodexCatalogCache, invalidateCodexCatalogCache, listCodexSessions, codexRunningStatus, sortCodexSearchRows, loadRecentCodexSearchRows, searchCodexSessions } = await jiti.import(process.env.PI_CODEX_ENGINE_TEST_MODULE || "./codex-engine.ts");
const { saveExecutionEngineSettings, codexConnectionIdentity } = await jiti.import("../execution-engine-settings.ts");
const { codexBridgeRequest } = await jiti.import("./codex-bridge-client.ts");

after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

test("Codex search orders valid recency first and keeps unknown timestamps last", () => {
  const rows = [
    { id: "unknown" },
    { id: "newest", recency: 2_000_000 },
    { id: "same-time", recency: 2_000_000 },
    { id: "updated-at", updatedAt: 1_000 },
    { id: "older", recency: 500_000 },
  ];
  assert.deepEqual(sortCodexSearchRows(rows).map(row => row.id), ["newest", "same-time", "updated-at", "older", "unknown"]);
});

test("Codex search catalog obeys its deadline and preserves partial pages on failure", async () => {
  let calls = 0;
  const expired = await loadRecentCodexSearchRows("identity", new AbortController().signal, Date.now() - 1, async () => {
    calls++;
    return { sessions: [] };
  });
  assert.deepEqual(expired, { rows: [], truncated: true });
  assert.equal(calls, 0);

  const rows = Array.from({ length: 100 }, (_, index) => ({ id: `row-${index}`, title: "row", cwd: "/work", recency: 2_000_000 - index }));
  let offsets = [];
  const partial = await loadRecentCodexSearchRows("identity", new AbortController().signal, Date.now() + 5_000, async (offset) => {
    offsets.push(offset);
    if (offset === 0) return { sessions: rows };
    throw new Error("fixture page failure");
  });
  assert.deepEqual(offsets, [0, 100]);
  assert.equal(partial.rows.length, 100);
  assert.equal(partial.rows[0].id, "row-0");
  assert.equal(partial.truncated, true);

  const unknownTime = await loadRecentCodexSearchRows("identity", new AbortController().signal, Date.now() + 5_000, async () => ({
    sessions: [{ id: "unknown", title: "unknown", cwd: "/work" }],
  }));
  assert.equal(unknownTime.rows[0].id, "unknown");
  assert.equal(unknownTime.truncated, true);
});

test("Codex search deduplicates overlapping offset pages and marks the window partial", async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ id: `row-${index}`, title: "row", cwd: "/work", recency: 2_000_000 - index }));
  const moved = { ...firstPage[99], recency: 3_000_000 };
  const secondPage = [moved, ...Array.from({ length: 99 }, (_, index) => ({ id: `row-${100 + index}`, title: "row", cwd: "/work", recency: 1_999_900 - index }))];
  const result = await loadRecentCodexSearchRows("identity", new AbortController().signal, Date.now() + 5_000,
    async offset => ({ sessions: offset === 0 ? firstPage : offset === 100 ? secondPage : [] }));
  const ids = result.rows.map(row => row.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(result.rows.length, 199);
  assert.equal(result.rows.find(row => row.id === "row-99").recency, 3_000_000);
  assert.equal(result.truncated, true);
});

test("Codex search bypasses a same-identity cached catalog and includes the newly recent session", async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection"), catalogKey = Symbol.for("pi-web.codex-catalog");
  const previousConnection = globalThis[connectionKey], previousCatalog = globalThis[catalogKey];
  const id = "12345678-1234-1234-1234-123456789abc";
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: { enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only" } });
  const identity = await codexConnectionIdentity();
  globalThis[connectionKey] = undefined;
  globalThis[catalogKey] = { identity, version: 1, loadedAt: Date.now(), rows: [{ id: "22345678-1234-1234-1234-123456789abc", title: "stale", cwd: "/old", recency: 1 }] };
  const calls = [];
  const response = (body, status = 200) => ({ ok: status < 400, status, headers: { getSetCookie: () => ["sid=test"] }, json: async () => body });
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    if (url.pathname === "/api/login") return response({});
    if (url.pathname === "/api/auth") return response({ authenticated: true, csrf: "test" });
    if (url.pathname === "/api/sessions" && url.searchParams.get("offset") === "0") {
      return response({ sessions: [{ id, title: "needle newest", cwd: "/new", recency: 2_000_000 }], unavailableHosts: [] });
    }
    if (url.pathname === `/api/sessions/${id}/timeline`) {
      return response({ epoch: "e", sequence: 1, rows: [], meta: { id, title: "needle newest", cwd: "/new", status: "idle", historyComplete: true }, hasMore: false });
    }
    if (url.pathname === "/api/activity") assert.fail("search must not refresh activity metadata");
    throw new Error(`Unexpected fixture route: ${url.pathname}`);
  };
  try {
    const result = await searchCodexSessions("needle", new AbortController().signal);
    assert.deepEqual(result.results.map(item => item.session.id), [`codex:${id}`]);
    assert.equal(result.truncated, false);
    assert.ok(calls.includes("/api/sessions?offset=0"));
    assert.ok(!calls.some(path => path.includes("22345678-1234-1234-1234-123456789abc")));
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey]; else globalThis[connectionKey] = previousConnection;
    if (previousCatalog === undefined) delete globalThis[catalogKey]; else globalThis[catalogKey] = previousCatalog;
  }
});

test("Codex title matches survive a timed-out history lookup and mark partial results", async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection"), catalogKey = Symbol.for("pi-web.codex-catalog");
  const previousConnection = globalThis[connectionKey], previousCatalog = globalThis[catalogKey];
  const id = "52345678-1234-1234-1234-123456789abc";
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: { enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only" } });
  globalThis[connectionKey] = undefined;
  globalThis[catalogKey] = undefined;
  const response = (body, status = 200) => ({ ok: status < 400, status, headers: { getSetCookie: () => ["sid=test"] }, json: async () => body });
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/login") return response({});
    if (url.pathname === "/api/auth") return response({ authenticated: true, csrf: "test" });
    if (url.pathname === "/api/sessions" && url.searchParams.get("offset") === "0") {
      return response({ sessions: [{ id, title: "needle in title", cwd: "/needle/path", recency: 2_000_000 }] });
    }
    if (url.pathname === `/api/sessions/${id}/timeline`) throw new DOMException("Fixture history timeout", "TimeoutError");
    throw new Error(`Unexpected fixture route: ${url.pathname}`);
  };
  try {
    const result = await searchCodexSessions("needle", new AbortController().signal);
    assert.deepEqual(result.results.map(item => item.session.id), [`codex:${id}`]);
    assert.equal(result.results[0].match, "needle");
    assert.equal(result.results[0].entryId, undefined);
    assert.equal(result.truncated, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey]; else globalThis[connectionKey] = previousConnection;
    if (previousCatalog === undefined) delete globalThis[catalogKey]; else globalThis[catalogKey] = previousCatalog;
  }
});

test("Codex search abort stops fresh catalog paging and returns a partial response", async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection"), catalogKey = Symbol.for("pi-web.codex-catalog");
  const previousConnection = globalThis[connectionKey], previousCatalog = globalThis[catalogKey];
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: { enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only" } });
  globalThis[connectionKey] = undefined;
  globalThis[catalogKey] = undefined;
  let beginSessionFetch;
  const sessionFetchStarted = new Promise(resolve => { beginSessionFetch = resolve; });
  let sessionCalls = 0;
  const response = (body, status = 200) => ({ ok: status < 400, status, headers: { getSetCookie: () => ["sid=test"] }, json: async () => body });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/login") return response({});
    if (url.pathname === "/api/auth") return response({ authenticated: true, csrf: "test" });
    if (url.pathname === "/api/sessions") {
      sessionCalls++;
      beginSessionFetch();
      return new Promise((_, reject) => {
        const onAbort = () => reject(init.signal.reason ?? new DOMException("Aborted", "AbortError"));
        if (init.signal.aborted) onAbort(); else init.signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    throw new Error(`Unexpected fixture route: ${url.pathname}`);
  };
  try {
    const controller = new AbortController();
    const pending = searchCodexSessions("needle", controller.signal);
    await sessionFetchStarted;
    controller.abort(new DOMException("Superseded search", "AbortError"));
    const result = await pending;
    assert.deepEqual(result.results, []); assert.equal(result.truncated, true); assert.equal(result.coverage.resultCount, 0); assert(result.coverage.reasons.includes("history_or_source_incomplete"));
    assert.equal(sessionCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey]; else globalThis[connectionKey] = previousConnection;
    if (previousCatalog === undefined) delete globalThis[catalogKey]; else globalThis[catalogKey] = previousCatalog;
  }
});

test("Codex status revision is monotonic within an epoch and changes only with activity", () => {
  const revision = new CodexStatusRevision();
  const first = revision.update("identity-a", [{ id: "thread-a", status: "idle" }]);
  const unchanged = revision.update("identity-a", [{ id: "thread-a", status: "idle" }]);
  const changed = revision.update("identity-a", [{ id: "thread-a", status: "active" }]);

  assert.equal(unchanged.epoch, first.epoch);
  assert.equal(unchanged.revision, first.revision);
  assert.equal(changed.epoch, first.epoch);
  assert.equal(changed.revision, first.revision + 1);
});

test("Codex status starts a fresh epoch after process restart or identity change", () => {
  const firstProcess = new CodexStatusRevision();
  const previous = firstProcess.update("identity-a", [{ id: "thread-a", status: "idle" }]);
  const restartedProcess = new CodexStatusRevision();
  const restarted = restartedProcess.update("identity-a", [{ id: "thread-a", status: "idle" }]);
  const changedIdentity = firstProcess.update("identity-b", [{ id: "thread-a", status: "idle" }]);

  assert.notEqual(restarted.epoch, previous.epoch);
  assert.notEqual(changedIdentity.epoch, previous.epoch);
  assert.equal(restarted.revision, 1);
  assert.equal(changedIdentity.revision, 1);
});

test("explicit Codex session listings refresh the catalog and include newly added sessions", async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection");
  const previousConnection = globalThis[connectionKey];
  delete globalThis[connectionKey];
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: {
    enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only",
  } });
  const firstId = "12345678-1234-1234-1234-123456789abc";
  const secondId = "22345678-1234-1234-1234-123456789abc";
  let rows = [{ id: firstId, title: "first", cwd: "/project", recency: 1 }];
  const response = (body, status = 200) => ({ ok: status < 400, status,
    headers: { getSetCookie: () => ["sid=test"] }, json: async () => body });
  globalThis.fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/login") return response({});
    if (path === "/api/auth") return response({ authenticated: true, csrf: "test" });
    if (path === "/api/sessions") return response({ sessions: rows });
    if (path === "/api/activity") return response({ sessions: rows.map(row => ({ id: row.id, status: "idle" })) });
    throw new Error(`Unexpected Codex request: ${path}`);
  };

  try {
    const first = await listCodexSessions();
    rows = [...rows, { id: secondId, title: "second", cwd: "/project", recency: 2 }];
    const second = await listCodexSessions();

    assert.deepEqual(first.sessions.map(session => session.id), [`codex:${firstId}`]);
    assert.deepEqual(second.sessions.map(session => session.id), [`codex:${firstId}`, `codex:${secondId}`]);
    assert.notEqual(second.sessionListVersion, first.sessionListVersion);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey];
    else globalThis[connectionKey] = previousConnection;
  }
});

test("a cancelled catalog flight cannot overwrite a newer catalog result", async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection");
  const previousConnection = globalThis[connectionKey];
  delete globalThis[connectionKey];
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: {
    enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only",
  } });
  const oldId = "32345678-1234-1234-1234-123456789abc";
  const newId = "42345678-1234-1234-1234-123456789abc";
  let sessionsStarted;
  const started = new Promise(resolve => { sessionsStarted = resolve; });
  let releaseOld;
  let sessionReads = 0;
  let rows = [{ id: newId, title: "new", cwd: "/project", recency: 2 }];
  const response = (body, status = 200) => ({ ok: status < 400, status,
    headers: { getSetCookie: () => ["sid=test"] }, json: async () => body });
  globalThis.fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/login") return response({});
    if (path === "/api/auth") return response({ authenticated: true, csrf: "test" });
    if (path === "/api/sessions") {
      sessionReads++;
      if (sessionReads === 1) {
        sessionsStarted();
        return new Promise(resolve => { releaseOld = () => resolve(response({ sessions: [{ id: oldId, title: "old", cwd: "/project", recency: 1 }] })); });
      }
      return response({ sessions: rows });
    }
    if (path === "/api/activity") return response({ sessions: rows.map(row => ({ id: row.id, status: "idle" })) });
    throw new Error(`Unexpected Codex request: ${path}`);
  };

  try {
    const controller = new AbortController();
    const cancelledList = listCodexSessions(controller.signal);
    await started;
    controller.abort();
    await assert.rejects(cancelledList, error => error?.name === "AbortError");

    const latest = await listCodexSessions();
    releaseOld();
    // Let the cancelled fetch that intentionally ignores AbortSignal finish its
    // response parsing and identity check before reading the committed cache.
    await new Promise(resolve => setTimeout(resolve, 25));
    const status = await codexRunningStatus();

    assert.deepEqual(latest.sessions.map(session => session.id), [`codex:${newId}`]);
    assert.deepEqual(status.statusSnapshot.executions.map(execution => execution.sessionId), [`codex:${newId}`]);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey];
    else globalThis[connectionKey] = previousConnection;
  }
});

test("Codex bridge propagates read aborts and marks upstream 5xx errors retryable", async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection");
  const previousConnection = globalThis[connectionKey];
  delete globalThis[connectionKey];
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: {
    enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only",
  } });

  let notifyActivity;
  const activityRequested = new Promise(resolve => { notifyActivity = resolve; });
  let activityMode = "wait";
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/login") return { ok: true, status: 200, headers: { getSetCookie: () => ["sid=test"] }, json: async () => ({}) };
    if (path === "/api/auth") return { ok: true, status: 200, headers: {}, json: async () => ({ authenticated: true, csrf: "test" }) };
    if (path === "/api/activity" && activityMode === "wait") {
      notifyActivity();
      return new Promise((_resolve, reject) => {
        const signal = init.signal;
        const abort = () => reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
    }
    return { ok: false, status: 503, headers: {}, json: async () => ({ error: "temporary outage" }) };
  };

  try {
    const controller = new AbortController();
    const pending = codexBridgeRequest("/api/activity", { hosts: { local: [] } }, { signal: controller.signal });
    await activityRequested;
    controller.abort();
    await assert.rejects(pending, error => error?.name === "AbortError");

    activityMode = "failure";
    await assert.rejects(
      codexBridgeRequest("/api/activity", { hosts: { local: [] } }),
      error => error.status === 503 && error.retryable === true,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey];
    else globalThis[connectionKey] = previousConnection;
  }
});

test("a cancelled read cannot abort the shared Codex authentication flight", async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection");
  const previousConnection = globalThis[connectionKey];
  delete globalThis[connectionKey];
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: {
    enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only",
  } });
  let loginSignal;
  let releaseLogin;
  let notifyLogin;
  const loginStarted = new Promise(resolve => { notifyLogin = resolve; });
  let activityReads = 0;
  const response = (body, status = 200) => ({ ok: status < 400, status,
    headers: { getSetCookie: () => ["sid=test"] }, json: async () => body });
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/login") {
      loginSignal = init.signal;
      notifyLogin();
      return new Promise(resolve => { releaseLogin = () => resolve(response({})); });
    }
    if (path === "/api/auth") return response({ authenticated: true, csrf: "test" });
    if (path === "/api/activity") { activityReads++; return response({ sessions: [] }); }
    throw new Error(`Unexpected Codex request: ${path}`);
  };

  try {
    const controller = new AbortController();
    const cancelledRead = codexBridgeRequest("/api/activity", { hosts: { local: [] } }, { signal: controller.signal });
    const survivingRead = codexBridgeRequest("/api/activity", { hosts: { local: [] } });
    await loginStarted;
    controller.abort();
    await assert.rejects(cancelledRead, error => error?.name === "AbortError");
    assert.equal(loginSignal.aborted, false);

    releaseLogin();
    await survivingRead;
    assert.equal(activityReads, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey];
    else globalThis[connectionKey] = previousConnection;
  }
});

test("Codex login 5xx errors remain retryable startup failures", async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection");
  const previousConnection = globalThis[connectionKey];
  delete globalThis[connectionKey];
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: {
    enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only",
  } });
  globalThis.fetch = async () => ({ ok: false, status: 503,
    headers: { getSetCookie: () => [] }, json: async () => ({ error: "temporary authentication outage" }) });

  try {
    await assert.rejects(
      codexBridgeRequest("/api/activity", { hosts: { local: [] } }),
      error => error.status === 503 && error.retryable === true,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey];
    else globalThis[connectionKey] = previousConnection;
  }
});


test("actual status pipeline keeps increasing when the old content hash decreases", async () => {
  const { createHash } = await import("node:crypto");
  const originalFetch = globalThis.fetch;
  const id = "22222222-2222-4222-8222-222222222222";
  const fingerprint = status => Number.parseInt(createHash("sha256").update(JSON.stringify([{ id, status }])).digest("hex").slice(0,12),16);
  const states = ["active", "idle"].sort((a,b) => fingerprint(b)-fingerprint(a));
  assert(fingerprint(states[0]) > fingerprint(states[1]));
  let current = states[0];
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: { enabled: true, url: "http://127.0.0.1:19096", username: "test", password: "test-only" } });
  globalThis.fetch = async input => {
    const path = new URL(String(input)).pathname;
    const body = path === "/api/auth" ? { authenticated:true, csrf:"test" }
      : path === "/api/sessions" ? { sessions:[{id,cwd:"/project",title:"test",recency:1}] }
      : path === "/api/activity" ? { sessions:[{id,status:current}] } : {};
    return { ok:true,status:200,headers:{getSetCookie:()=>["sid=test"]},json:async()=>body };
  };
  try {
    await listCodexSessions();
    const first = await codexRunningStatus();
    current = states[1];
    const next = await codexRunningStatus(),unchanged = await codexRunningStatus();
    assert.equal(next.statusSnapshot.epoch,first.statusSnapshot.epoch);
    assert(next.statusSnapshot.revision > first.statusSnapshot.revision, "valid new status must not move revision backwards");
    assert.equal(unchanged.statusSnapshot.revision,next.statusSnapshot.revision);
    assert.equal(next.sessionListVersion,first.sessionListVersion);
  } finally { globalThis.fetch = originalFetch; }
});

async function withExpiredBridge(work) {
  const originalFetch=globalThis.fetch,key=Symbol.for('pi-web.codex-bridge-connection'),previous=globalThis[key];delete globalThis[key];
  await saveExecutionEngineSettings({defaultEngine:'codex',codex:{enabled:true,url:'http://127.0.0.1:19097',username:'fixture',password:'fixture-only'}});
  let logins=0,reads=0,writes=0,expire=false,holdLate=false,releaseLate,releaseFirst;
  const response=(value,status=200)=>({ok:status<400,status,headers:{getSetCookie:()=>['sid=fixture-'+logins]},json:async()=>value,body:{cancel:async()=>{}}});
  globalThis.fetch=async(input,options={})=>{
    const path=new URL(String(input)).pathname;
    if(path==='/api/login'){logins++;return response({})}
    if(path==='/api/auth')return response({authenticated:true,csrf:'generation-'+logins});
    if(options.method==='POST'){writes++;return response({error:'expired'},401)}
    reads++;
    if(holdLate&&logins===1){
      if(!releaseFirst)return new Promise(resolve=>{releaseFirst=()=>resolve(response({error:'expired'},401))});
      releaseFirst();return new Promise(resolve=>{releaseLate=()=>resolve(response({error:'late expired'},401))});
    }
    if(expire&&logins===1)return response({error:'expired'},401);
    return response({ok:true});
  };
  try{await codexBridgeRequest('/api/projects');await work({counts:()=>({logins,reads,writes}),expire:()=>{expire=true},hold:()=>{expire=true;holdLate=true},release:()=>releaseLate?.(),hasFirst:()=>Boolean(releaseFirst),hasLate:()=>Boolean(releaseLate),response})}
  finally{globalThis.fetch=originalFetch;if(previous===undefined)delete globalThis[key];else globalThis[key]=previous}
}

test('an expired bridge read reauthenticates once and returns its original read result',async()=>withExpiredBridge(async h=>{
 h.expire();assert.deepEqual(await(await codexBridgeRequest('/api/projects')).json(),{ok:true});assert.deepEqual(h.counts(),{logins:2,reads:3,writes:0});
}));
test('a late concurrent 401 shares renewed credentials without erasing the newer login',{timeout:2000},async()=>withExpiredBridge(async h=>{
 h.hold();const first=codexBridgeRequest('/api/projects');
 // Concurrent async settings reads may finish out of creation order. Fence the
 // first actual fetch before starting the intentionally late response.
 const firstDeadline=performance.now()+1000;while(!h.hasFirst()&&performance.now()<firstDeadline)await new Promise(r=>setTimeout(r,5));assert(h.hasFirst());
 const late=codexBridgeRequest('/api/projects');
 const deadline=performance.now()+1000;while(!h.hasLate()&&performance.now()<deadline)await new Promise(r=>setTimeout(r,5));assert(h.hasLate());
 await first;h.release();await late;assert.deepEqual(h.counts(),{logins:2,reads:5,writes:0});
 await codexBridgeRequest('/api/projects');assert.equal(h.counts().logins,2);
}));
test('a rejected write is sent once and only a later read renews credentials',async()=>withExpiredBridge(async h=>{
 await assert.rejects(codexBridgeRequest('/api/sessions/thread/send',{text:'fixture'}),e=>e.status===401);
 assert.deepEqual(h.counts(),{logins:1,reads:1,writes:1});await codexBridgeRequest('/api/projects');assert.equal(h.counts().logins,2);assert.equal(h.counts().writes,1);
}));
test('a persistent 401 read stops after one renewal',async()=>withExpiredBridge(async h=>{
 const old=globalThis.fetch;globalThis.fetch=async(input,options)=>new URL(String(input)).pathname==='/api/projects'?h.response({error:'denied'},401):old(input,options);
 await assert.rejects(codexBridgeRequest('/api/projects'),e=>e.status===401);assert.equal(h.counts().logins,2);
}));

test('listCodexSessions archived branch rejects malformed sessions with 502 and unavailable hosts with 503', async () => {
  const originalFetch = globalThis.fetch;
  const connectionKey = Symbol.for("pi-web.codex-bridge-connection");
  const previousConnection = globalThis[connectionKey];
  delete globalThis[connectionKey];
  await saveExecutionEngineSettings({ defaultEngine: "codex", codex: {
    enabled: true, url: "http://127.0.0.1:19097", username: "test", password: "test-only",
  } });

  let mockResponse = {};
  const response = (body, status = 200) => ({
    ok: status < 400,
    status,
    headers: { getSetCookie: () => ["sid=test"] },
    json: async () => body,
  });
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/login") return response({});
    if (path === "/api/auth") return response({ authenticated: true, csrf: "test" });
    if (path === "/api/sessions") return response(mockResponse);
    throw new Error(`Unexpected request: ${path}`);
  };

  try {
    // 1. Malformed sessions (non-array) -> 502
    mockResponse = {};
    await assert.rejects(
      listCodexSessions({ archived: true }),
      (err) => err.status === 502 && err.code === "codex_malformed_response"
    );

    mockResponse = { sessions: "not-an-array" };
    await assert.rejects(
      listCodexSessions({ archived: true }),
      (err) => err.status === 502 && err.code === "codex_malformed_response"
    );

    // 2. Unavailable hosts non-empty -> 503
    mockResponse = { sessions: [], unavailableHosts: ["haier-worker-1"] };
    await assert.rejects(
      listCodexSessions({ archived: true }),
      (err) => err.status === 503 && err.code === "codex_unavailable_hosts"
    );

    // 3. Valid archived sessions array -> success
    mockResponse = { sessions: [{ id: "01901234-5678-7000-8000-000000000001", title: "archived", cwd: "/test", archived: true }] };
    const res = await listCodexSessions({ archived: true });
    assert.equal(res.sessions.length, 1);
    assert.equal(res.sessions[0].id, "codex:01901234-5678-7000-8000-000000000001");
    assert.equal(res.sessions[0].archived, true);

    // Windows SQLite adapters can expose the archived flag as integer 1.
    mockResponse = { sessions: [{ id: "01901234-5678-7000-8000-000000000002", title: "archived", cwd: "/test", archived: 1 }] };
    const windows = await listCodexSessions({ archived: true });
    assert.equal(windows.sessions[0].id, "codex:01901234-5678-7000-8000-000000000002");
    assert.equal(windows.sessions[0].archived, true);

    for (const invalid of [0, false, "1", null, undefined]) {
      mockResponse = { sessions: [{ id: "bad-archive", title: "bad", cwd: "/test", archived: invalid }] };
      await assert.rejects(listCodexSessions({ archived: true }),
        (err) => err.status === 502 && err.code === "codex_malformed_response");
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previousConnection === undefined) delete globalThis[connectionKey];
    else globalThis[connectionKey] = previousConnection;
  }
});


test('pending Codex questions and approvals populate shared attention state and clear after native resolution',async()=>{
 const originalFetch=globalThis.fetch;
 const id='11111111-2222-4333-8444-555555555555';
 await saveExecutionEngineSettings({defaultEngine:'codex',codex:{enabled:true,url:'http://127.0.0.1:19187',username:'fixture',password:'fixture-only'}});
 let requests=[{id:42,method:'bridge/requestUserInputAsync',supported:true,params:{questions:[{id:'choice',question:'请选择',options:[]}]}}];
 let active=false,failMetadata=false,completed=[];const reads=[];
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));reads.push({path:url.pathname,method:init.method});
  const value=url.pathname==='/api/auth'?{authenticated:true,csrf:'fixture'}
   :url.pathname==='/api/sessions'?{sessions:[{id,cwd:'/project',title:'needs answer',recency:1}]}
   :url.pathname==='/api/activity'?{sessions:[{id,status:active?'active':'idle',hasPendingRequests:requests.length>0}]}
   :url.pathname==='/api/completion/snapshot'?{version:1,available:true,sessions:completed}
   :url.pathname==='/api/sessions/'+id?{id,title:'needs answer',cwd:'/project',requests}:{};
  const failed=failMetadata&&url.pathname==='/api/sessions/'+id;
  return {ok:!failed,status:failed?503:200,headers:{getSetCookie:()=>['sid=fixture']},json:async()=>failed?{error:'metadata unavailable'}:value};
 };
 try{
  const first=await codexRunningStatus();
  assert.deepEqual(first.interactionState.sessions,[{sessionId:'codex:'+id,pendingRequests:[{id:'codex-request:42:choice',method:'input'}]}]);
  assert.deepEqual(first.runningSessionIds,[],'an asynchronous question remains visible even after its round ends');
  requests=[{id:'approval',method:'item/commandExecution/requestApproval',supported:true,params:{}}];active=true;
  const next=await codexRunningStatus();assert(next.statusSnapshot.revision>first.statusSnapshot.revision);
  assert.deepEqual(next.interactionState.sessions[0].pendingRequests,[{id:'codex-request:approval',method:'select'}]);
  requests=[{id:'new-question',method:'item/tool/requestUserInput',supported:true,params:{questions:[{id:'next',question:'下一项'}]}}];
  const changed=await codexRunningStatus();assert(changed.statusSnapshot.revision>next.statusSnapshot.revision,'question identity changes must advance revision even if activity flags are unchanged');
  const same=await codexRunningStatus();assert.equal(same.statusSnapshot.revision,changed.statusSnapshot.revision);
  failMetadata=true;await assert.rejects(codexRunningStatus(),/metadata unavailable/);failMetadata=false;
  const metadataReads=reads.filter(r=>r.path==='/api/sessions/'+id).length;
  requests=[];const cleared=await codexRunningStatus();assert.deepEqual(cleared.interactionState.sessions,[]);assert.deepEqual(cleared.runningSessionIds,['codex:'+id]);
  assert.equal(reads.filter(r=>r.path==='/api/sessions/'+id).length,metadataReads,'confirmed non-pending sessions need no metadata polling');
  completed=[{sessionId:id,pendingTurnIds:['review-1']}];const reviewed=await codexRunningStatus();
  assert(reviewed.statusSnapshot.revision>cleared.statusSnapshot.revision,'completion changes advance the shared status revision');
  assert.deepEqual(reviewed.completionReview,{version:1,available:true,sessions:[{sessionId:'codex:'+id,pendingTurnIds:['review-1']}]});
  assert(reads.filter(r=>r.method==='POST').every(r=>['/api/login','/api/activity','/api/completion/snapshot'].includes(r.path)),'status reads never create sessions, reply, or send prompts');
 }finally{globalThis.fetch=originalFetch;}
});

test("alternating Codex sources retain independent status epochs and revisions", () => {
 const revisions=new CodexStatusRevision();
 const firstA=revisions.update("source-a",[{status:"idle"}]);
 const firstB=revisions.update("source-b",[{status:"active"}]);
 const againA=revisions.update("source-a",[{status:"idle"}]);
 const againB=revisions.update("source-b",[{status:"active"}]);
 assert.deepEqual(againA,firstA);assert.deepEqual(againB,firstB);assert.notEqual(firstA.epoch,firstB.epoch);
});

test("catalog caching and invalidation remain scoped to immutable source identity", () => {
 const key=Symbol.for("pi-web.codex-catalog"),previous=globalThis[key];delete globalThis[key];
 try {
  const one={identity:"source-a",version:1,loadedAt:100,rows:[],complete:true};
  const two={identity:"source-b",version:1,loadedAt:100,rows:[],complete:true};
  rememberCodexCatalogCache(one);rememberCodexCatalogCache(two);
  assert.equal(readCodexCatalogCache("source-a",1000,200),one);assert.equal(readCodexCatalogCache("source-b",1000,200),two);
  invalidateCodexCatalogCache("source-a");assert.equal(readCodexCatalogCache("source-a",1000,200),undefined);
  assert.equal(readCodexCatalogCache("source-b",1000,200),two);assert.equal(readCodexCatalogCache("source-b",1000,1100),undefined);
 } finally {if(previous===undefined)delete globalThis[key];else globalThis[key]=previous;}
});
