'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ComposerModeStore } = require('jiti').createJiti(__filename)('../../lib/native-composer-mode-store.ts');

const composerSource = fs.readFileSync(
  path.join(__dirname, '../modules/05-composer-and-input-workflow.js'),
  'utf8'
);
const cacheSource = fs.readFileSync(
  path.join(__dirname, '../modules/03-session-cache-and-sync-engine.js'),
  'utf8'
);

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function composerFixture(fetch, store = null) {
  const start = composerSource.indexOf('  async function querySessionModeState(');
  const end = composerSource.indexOf('\n  // ==========================================', start);
  assert(start >= 0 && end > start, 'querySessionModeState source boundary must exist');

  const activeSession = { id: 'session-a' };
  const context = {
    composerModesStateMap: store?.states || new Map(),
    nativeComposerModeStore: store,
    composerModeFetchToken: 0,
    setActiveComposerSessionId(sessionId) { activeSession.id = sessionId; },
    getEffectiveComposerSessionId: () => activeSession.id,
    window: { fetch },
    parseExtensionStatus(value) {
      return value?.mode && value?.version === 1 ? value : null;
    },
    syncComposerModes() {},
    syncComposerGoalBar() {},
  };
  vm.createContext(context);
  vm.runInContext(
    composerSource.slice(start, end) + '\nthis.queryMode = querySessionModeState;',
    context
  );
  return context;
}

function mode(mode, marker) {
  return { version: 1, mode, goal: marker };
}

function responseWithBody(bodyPromise, onJson) {
  return {
    ok: true,
    json() {
      onJson?.();
      return bodyPromise;
    },
  };
}

test('a slower earlier composer query cannot replace a later query for the same session', async () => {
  const oldBody = deferred();
  const oldBodyRead = deferred();
  let jsonCalls = 0;
  const context = composerFixture(async () => {
    if (++jsonCalls === 1) return responseWithBody(oldBody.promise, () => oldBodyRead.resolve());
    return responseWithBody(Promise.resolve({ state: mode('goal', 'new') }));
  });

  const oldQuery = context.queryMode('session-a');
  await oldBodyRead.promise;
  await context.queryMode('session-a');
  assert.equal(context.composerModesStateMap.get('session-a').goal, 'new');

  oldBody.resolve({ state: mode('plan', 'old') });
  await oldQuery;
  assert.equal(context.composerModesStateMap.get('session-a').goal, 'new');
});

test('a live event fences a native query whose body was already being parsed', async () => {
  const body = deferred(), started = deferred(), store = new ComposerModeStore();
  let request;
  const context = composerFixture(async (_url, init) => {
    request = init;
    return responseWithBody(body.promise, () => started.resolve());
  }, store);
  const old = context.queryMode('session-a');
  await started.promise;
  store.commitEvent('session-a', mode('goal', 'newer'));
  body.resolve({ state: mode('plan', 'older') });
  await old;
  assert.equal(store.get('session-a').goal, 'newer');
  assert.equal(request.headers['X-Pi-Native-State'], '1');
});

test('a later failed native query does not discard an earlier valid state', async () => {
  const body = deferred(), started = deferred(), store = new ComposerModeStore();
  let calls = 0;
  const context = composerFixture(async () => ++calls === 1
    ? responseWithBody(body.promise, () => started.resolve()) : { ok: false }, store);
  const first = context.queryMode('session-a');
  await started.promise;
  await context.queryMode('session-a');
  body.resolve({ state: mode('plan', 'confirmed') });
  await first;
  assert.equal(store.get('session-a').goal, 'confirmed');
});

test('a normal-mode receipt survives a concurrent state read', async () => {
  const start = composerSource.indexOf('  async function requestSwitchComposerMode(');
  const end = composerSource.indexOf('  async function querySessionModeState(', start);
  assert(start >= 0 && end > start);
  const store = new ComposerModeStore(), body = deferred(), started = deferred();
  store.commitEvent('session-a', mode('plan'));
  const context = {
    nativeComposerModeStore: store, composerModesStateMap: store.states,
    composerModeSwitching: false, composerModeFetchToken: 0,
    getEffectiveComposerSessionId: () => 'session-a', findComposerTextarea: () => ({ focus() {} }),
    syncComposerModes() {}, syncComposerGoalBar() {}, showToast() {}, querySessionModeState() {},
    window: { fetch: async () => responseWithBody(body.promise, () => started.resolve()) },
    parseExtensionStatus(value) { return value?.state || null; },
  };
  vm.createContext(context);
  vm.runInContext(composerSource.slice(start, end) + '\nthis.switchMode=requestSwitchComposerMode;', context);
  const operation = context.switchMode('normal', 'session-a');
  await started.promise;
  const stale = store.beginRead('session-a');
  assert.equal(store.commitRead(stale, mode('plan')), false);
  body.resolve({ success: true, state: mode('normal') });
  assert.equal(await operation, true);
  assert.equal(store.get('session-a').mode, 'normal');
});

test('a failed mode operation schedules a fresh read after its write is released', async () => {
  const start = composerSource.indexOf('  async function requestSwitchComposerMode(');
  const end = composerSource.indexOf('  async function querySessionModeState(', start);
  const store = new ComposerModeStore(), old = store.beginRead('session-a'), refreshed = [];
  const context = {
    nativeComposerModeStore: store, composerModesStateMap: store.states,
    composerModeSwitching: false, composerModeFetchToken: 0,
    getEffectiveComposerSessionId: () => 'session-a', findComposerTextarea: () => ({ focus() {} }),
    syncComposerModes() {}, syncComposerGoalBar() {}, showToast() {},
    querySessionModeState(id) { refreshed.push(id); },
    window: { fetch: async () => ({ ok: false, json: async () => ({ error: 'controlled failure' }) }) },
    parseExtensionStatus() { return null; },
  };
  vm.createContext(context);
  vm.runInContext(composerSource.slice(start, end) + '\nthis.switchMode=requestSwitchComposerMode;', context);
  assert.equal(await context.switchMode('plan', 'session-a'), false);
  await Promise.resolve();
  assert.deepEqual(refreshed, ['session-a']);
  assert.equal(store.commitRead(old, mode('normal')), false);
  const fresh = store.beginRead('session-a');
  assert.equal(store.commitRead(fresh, mode('normal')), true);
});

test('a delayed composer query stays stale across a session switch and return', async () => {
  const oldBody = deferred();
  const oldBodyRead = deferred();
  let sessionACalls = 0;
  const context = composerFixture(async (url) => {
    const sessionId = decodeURIComponent(url.split('/').at(-1));
    if (sessionId === 'session-a' && ++sessionACalls === 1) {
      return responseWithBody(oldBody.promise, () => oldBodyRead.resolve());
    }
    return responseWithBody(Promise.resolve({
      state: mode(sessionId === 'session-b' ? 'plan' : 'goal', `${sessionId}-new`),
    }));
  });

  const oldQuery = context.queryMode('session-a');
  await oldBodyRead.promise;

  context.setActiveComposerSessionId('session-b');
  await context.queryMode('session-b');
  assert.equal(context.composerModesStateMap.get('session-b').goal, 'session-b-new');

  context.setActiveComposerSessionId('session-a');
  await context.queryMode('session-a');
  assert.equal(context.composerModesStateMap.get('session-a').goal, 'session-a-new');

  oldBody.resolve({ state: mode('plan', 'session-a-old') });
  await oldQuery;
  assert.equal(context.composerModesStateMap.get('session-a').goal, 'session-a-new');
});

test('the old session-cache GET observer leaves native composer state to its owner', async () => {
  const start = cacheSource.indexOf('    // Keep native GET/poll state authoritative, including changes from another browser.');
  const end = cacheSource.indexOf('\n    // 捕获会话列表', start);
  assert(start >= 0 && end > start, 'composer GET capture source boundary must exist');

  const body = deferred();
  let bodyRead = false;
  const context = {
    window: { __PI_NATIVE_COMPOSER_MODE_STORE__: {} },
    composerModesStateMap: new Map([['session-a', mode('normal', 'initial')]]),
    parseExtensionStatus(value) {
      return value?.mode && value?.version === 1 ? value : null;
    },
    extractSessionIdFromUrl(url) { return decodeURIComponent(url.split('/').at(-1)); },
  };
  vm.createContext(context);
  vm.runInContext(
    `async function captureModeGet(response, requestMethod, requestUrl) {\n${cacheSource.slice(start, end)}\n}\nthis.captureModeGet = captureModeGet;`,
    context
  );

  const read = context.captureModeGet({
    ok: true,
    clone: () => ({ json: () => { bodyRead = true; return body.promise; } }),
  }, 'GET', '/api/agent/session-a');
  context.composerModesStateMap.set('session-a', mode('goal', 'new'));
  await read;
  assert.equal(bodyRead, false);
  assert.equal(context.composerModesStateMap.get('session-a').goal, 'new');
});
