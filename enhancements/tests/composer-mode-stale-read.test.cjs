'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const jiti = require('jiti').createJiti(__filename, { tsconfigPaths: true });
const { ComposerModeStore } = jiti('../../lib/native-composer-mode-store.ts');
const { createComposerWorkflowController } = jiti('../../lib/native-composer-workflow-engine.ts');
const { captureComposerModeFromGetResponse } = jiti('../../lib/enhancements-runtime/session-and-cache.ts');

const composerSource = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/composer-and-chat.ts'), 'utf8');
const cacheSource = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/session-and-cache.ts'), 'utf8');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function composerFixture(fetch, store = null, extra = {}) {
  assert.match(composerSource, /ctx\.fn\.querySessionModeState = async \(sessionId\) => \{ await getComposerWfCtrl\(\)\?\.querySessionModeState\?\.\(sessionId\); \};/);
  assert.match(composerSource, /ctx\.fn\.requestSwitchComposerMode = async \(targetMode, targetSessionId\) => \(await getComposerWfCtrl\(\)\?\.requestSwitchComposerMode\?\.\(targetMode, targetSessionId\)\) \?\? false;/);

  const activeSession = { id: 'session-a' };
  const composerModesStateMap = store?.states || new Map();
  const ctrl = createComposerWorkflowController({
    window: { fetch },
    document: {},
    isDisposed: () => false,
    isPluginEnabled: () => true,
    showToast() {},
    readNativeComposerDraft() { return null; },
    findComposerTextarea: () => ({ focus() {} }),
    isMobileEnvironment: () => false,
    closeEnhancementsModal() {},
    getEffectiveComposerSessionId: () => activeSession.id,
    getCurrentProjectStatusKey: () => null,
    getComposerModesStateMap: () => composerModesStateMap,
    getNativeComposerModeStore: () => store,
    setPendingNewComposerMode() {},
    syncComposerModes() {},
    syncComposerGoalBar() {},
    parseExtensionStatus(value) {
      if (extra.parseSwitch && value?.state) return value.state;
      return value?.mode && value?.version === 1 ? value : null;
    },
    closeComposerAddMenu() {},
    restoreComposerModesBottomStatus() {},
    removeComposerGoalBar() {},
    dispatchComposerModeChange() {},
    isComposerAttachmentImage: () => false,
    replaceComposerImageState: () => false,
    appendComposerImageState: () => false,
    parseHistoryImageDataUrl: () => null,
    readBlobAsDataUrl: async () => '',
    isNativeImagePreviewTrigger: () => false,
    unwrapNativeImagePreviewTarget: (el) => el,
    historyImageFastPathMaxBytes: 1024 * 1024,
    historyImageMaxBytes: 10 * 1024 * 1024,
  });
  return {
    ctrl,
    composerModesStateMap,
    setActiveComposerSessionId(sessionId) { activeSession.id = sessionId; },
    queryMode: ctrl.querySessionModeState,
    switchMode: ctrl.requestSwitchComposerMode,
  };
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
  const store = new ComposerModeStore(), body = deferred(), started = deferred();
  store.commitEvent('session-a', mode('plan'));
  const context = composerFixture(async () => responseWithBody(body.promise, () => started.resolve()), store, { parseSwitch: true });
  const operation = context.switchMode('normal', 'session-a');
  await started.promise;
  const stale = store.beginRead('session-a');
  assert.equal(store.commitRead(stale, mode('plan')), false);
  body.resolve({ success: true, state: mode('normal') });
  assert.equal(await operation, true);
  assert.equal(store.get('session-a').mode, 'normal');
});

test('a failed mode operation schedules a fresh read after its write is released', async () => {
  const store = new ComposerModeStore(), old = store.beginRead('session-a'), requested = [];
  const context = composerFixture(async (_url, init) => {
    if (init?.method === 'POST') return { ok: false, json: async () => ({ error: 'controlled failure' }) };
    requested.push(_url);
    return { ok: true, json: async () => ({ state: mode('plan', 'refreshed') }) };
  }, store, { parseSwitch: true });
  assert.equal(await context.switchMode('plan', 'session-a'), false);
  await Promise.resolve();
  assert.equal(requested.length, 1);
  assert.match(requested[0], /session-a$/);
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
  const body = deferred();
  let bodyRead = false;
  const context = {
    win: { __PI_NATIVE_COMPOSER_MODE_STORE__: {} },
    composerModesStateMap: new Map([['session-a', mode('normal', 'initial')]]),
    parseExtensionStatus(value) {
      return value?.mode && value?.version === 1 ? value : null;
    },
    extractSessionIdFromUrl(url) { return decodeURIComponent(url.split('/').at(-1)); },
    captureModeGet(response, pre) {
      return captureComposerModeFromGetResponse(response, pre, this);
    },
  };

  const read = context.captureModeGet({
    ok: true,
    clone: () => ({ json: () => { bodyRead = true; return body.promise; } }),
  }, { requestMethod: 'GET', requestUrl: '/api/agent/session-a' });
  context.composerModesStateMap.set('session-a', mode('goal', 'new'));
  await read;
  assert.equal(bodyRead, false);
  assert.equal(context.composerModesStateMap.get('session-a').goal, 'new');
});
