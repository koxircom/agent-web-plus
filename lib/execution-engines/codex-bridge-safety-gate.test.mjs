import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const dir = await mkdtemp(join(process.cwd(), "tmp/codex-gate-"));
const previousGate = process.env.AWP_CODEX_BRIDGE_DENY_JSON;
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = dir;

const legacyKey = Symbol.for("pi-web.codex-bridge-connection");
const stateMapKey = Symbol.for("pi-web.codex-bridge-connections");
const previousLegacyState = globalThis[legacyKey];
const previousStateMap = globalThis[stateMapKey];
delete globalThis[legacyKey];
delete globalThis[stateMapKey];

const jiti = createJiti(import.meta.url, {
  alias: { "@earendil-works/pi-coding-agent": join(process.cwd(), "lib/execution-engines/codex-gate-test-agent-dir.cjs"), "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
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
  if (previousGate === undefined) delete process.env.AWP_CODEX_BRIDGE_DENY_JSON; else process.env.AWP_CODEX_BRIDGE_DENY_JSON=previousGate;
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


function deny(config) { process.env.AWP_CODEX_BRIDGE_DENY_JSON=JSON.stringify(config); }
const paths=['/api/sessions/fixture','/api/sessions/fixture?metadata=1','/api/sessions/fixture/timeline','/api/sessions/fixture/changes?after=0','/api/sessions/fixture/events','/api/sessions/fixture/catalog','/api/sessions/fixture/queue','/api/projects','/api/completion/snapshot'];
test('blocked source rejects every route before login/fetch, including SSE setup and queue POST',async()=>{
 resetBridgeState();const old=globalThis.fetch;let count=0;globalThis.fetch=async()=>{count++;throw Error('must not dispatch')};
 deny({connectionIds:[alphaId],endpoints:[]});
 try {for(const path of paths) for(const body of [undefined,{type:'get_queue_actions'}]) {
  await assert.rejects(bridge.codexBridgeRequest(path,body,{connectionId:alphaId}),e=>e.code==='codex_safety_paused'&&e.status===409&&e.dispatched===false&&e.retryable===false);
 } assert.equal(count,0); }finally{globalThis.fetch=old}
});
test('endpoint rule blocks alternate connection IDs and normalized legacy aliases',async()=>{
 resetBridgeState();const old=globalThis.fetch;let count=0;globalThis.fetch=async()=>{count++;throw Error('must not dispatch')};
 deny({connectionIds:[],endpoints:['http://SHARED.example:80/','http://legacy.example/']});
 try{for(const id of [alphaId,betaId,'legacy',undefined]) await assert.rejects(bridge.codexBridgeRequest('/api/projects',undefined,{connectionId:id}),e=>e.code==='codex_safety_paused');assert.equal(count,0)}finally{globalThis.fetch=old}
});
test('other synthetic connections remain normal and empty configuration is inert',async()=>{
 const old=globalThis.fetch;resetBridgeState();deny({connectionIds:[alphaId],endpoints:[]});const log=installImmediateFetch();
 try{await requestFor(betaId);assert.equal(log.logins.length,1);assert.equal(log.actions.length,1);delete process.env.AWP_CODEX_BRIDGE_DENY_JSON;await requestFor(alphaId);assert.equal(log.logins.length,2);assert.equal(log.actions.length,2)}finally{globalThis.fetch=old}
});
test('malformed configuration fails closed without any upstream call',async()=>{
 const old=globalThis.fetch;let count=0;globalThis.fetch=async()=>{count++;throw Error('must not dispatch')};
 try{for(const raw of ['', '   ', '{','{}','null',JSON.stringify({connectionIds:[],endpoints:['ftp://bad']})]){process.env.AWP_CODEX_BRIDGE_DENY_JSON=raw;await assert.rejects(requestFor(betaId),e=>e.code==='codex_safety_paused'&&e.retryable===false)}assert.equal(count,0)}finally{globalThis.fetch=old}
});
test('gate rechecks after an asynchronous login before dispatching any later request',async()=>{
 resetBridgeState();delete process.env.AWP_CODEX_BRIDGE_DENY_JSON;const old=globalThis.fetch;const calls=[];
 globalThis.fetch=async(input)=>{const path=new URL(String(input)).pathname;calls.push(path);if(path==='/api/auth')return response({authenticated:false});if(path==='/api/login'){deny({connectionIds:[alphaId],endpoints:[]});return response({},200,['sid=synthetic']);}throw Error('post-login dispatch forbidden')};
 try{await assert.rejects(requestFor(alphaId),e=>e.code==='codex_safety_paused'&&e.retryable===false);assert.equal(calls.includes('/api/sessions/fixture/action'),false);assert.equal(calls.filter(x=>x==='/api/login').length,1)}finally{globalThis.fetch=old}
});

test('401 read retry rechecks gate before reauthentication',async()=>{
 resetBridgeState();delete process.env.AWP_CODEX_BRIDGE_DENY_JSON;const old=globalThis.fetch;const calls=[];
 globalThis.fetch=async(input)=>{const path=new URL(String(input)).pathname;calls.push(path);if(path==='/api/login')return response({},200,['sid=synthetic']);if(path==='/api/auth')return response({authenticated:true,csrf:'synthetic'});deny({connectionIds:[alphaId],endpoints:[]});return response({},401)};
 try{await assert.rejects(bridge.codexBridgeRequest('/api/sessions/fixture/changes',undefined,{connectionId:alphaId}),e=>e.code==='codex_safety_paused'&&e.retryable===false&&e.dispatched===false);assert.deepEqual(calls,['/api/login','/api/auth','/api/sessions/fixture/changes'])}finally{globalThis.fetch=old}
});

test('private cwd file defaults empty, malformed/unreadable fail closed, and is re-read',async()=>{
 const oldCwd=process.cwd(),prior=process.env.AWP_CODEX_BRIDGE_DENY_JSON;
 delete process.env.AWP_CODEX_BRIDGE_DENY_JSON;
 const gate=await jiti.import('./codex-bridge-safety-gate.ts');process.chdir(dir);
 try{
  assert.equal(gate.bridgeSafetyGateReason(alphaId,'http://shared.example'),null);
  await writeFile('.awp-codex-bridge-deny.json',JSON.stringify({connectionIds:[],endpoints:['http://shared.example/']}));
  assert.equal(gate.bridgeSafetyGateReason(betaId,'http://shared.example'),'blocked');
  await writeFile('.awp-codex-bridge-deny.json','{');assert.equal(gate.bridgeSafetyGateReason(betaId,'http://shared.example'),'invalid-config');
  await rm('.awp-codex-bridge-deny.json');await mkdir('.awp-codex-bridge-deny.json');assert.equal(gate.bridgeSafetyGateReason(betaId,'http://shared.example'),'invalid-config');
  await rm('.awp-codex-bridge-deny.json',{recursive:true});
 }finally{process.chdir(oldCwd);if(prior===undefined)delete process.env.AWP_CODEX_BRIDGE_DENY_JSON;else process.env.AWP_CODEX_BRIDGE_DENY_JSON=prior}
});
