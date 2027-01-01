import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// The terminal-event settlement must end the visible run from the cheap
// authoritative running snapshot instead of waiting on the session state read.
const source = readFileSync(new URL('./use-agent-session/useSessionReconciliation.ts', import.meta.url), 'utf8');
const file = ts.createSourceFile('reconciliation.ts', source, ts.ScriptTarget.Latest, true);

function evaluate(node) {
  return new Function('scope', `with(scope){return ${ts.transpileModule('(' + node.getText(file) + ')', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.trim().replace(/;$/, '')};}`);
}
function callback(name) {
  let found;
  function visit(n) {
    if (ts.isVariableDeclaration(n) && n.name.getText(file) === name) found = n.initializer.arguments[0];
    ts.forEachChild(n, visit);
  }
  visit(file);
  assert.ok(found, name);
  return evaluate(found);
}

function harness({ runningIds = [], fetchImpl, preparation = null, sending = false } = {}) {
  const ref = (current) => ({ current });
  const calls = { fetches: [], finished: [], reconciles: [] };
  const scope = {
    useCallback: (fn) => fn,
    RUNTIME_IDLE_CHECK_TIMEOUT_MS: 3_000,
    sessionHookMountedRef: ref(true),
    sessionIdRef: ref('session'),
    promptRunIdRef: ref(7),
    agentRunningRef: ref(true),
    stopRequestedRef: ref(false),
    preparationRef: ref(preparation),
    isStreamingPromptDispatchingForSession: () => false,
    getPendingPromptSubmissions: () => (sending ? [{ sessionId: 'session', status: 'sending' }] : []),
    fetch: fetchImpl ?? (async (url) => {
      calls.fetches.push(url);
      return { ok: true, json: async () => ({ runningSessionIds: runningIds }) };
    }),
    finishPromptWithoutStreamRef: ref(async (sid, runId) => { calls.finished.push([sid, runId]); }),
    reconcileAgentState: async (sid) => { calls.reconciles.push(sid); },
  };
  scope.settleAfterRuntimeCheck = callback('settleAfterRuntimeCheck')(scope);
  return { scope, calls };
}

test('an idle runtime snapshot ends the visible run without the slow state read', async () => {
  const { scope, calls } = harness({ runningIds: [] });
  await scope.settleAfterRuntimeCheck('session', 7);
  assert.deepEqual(calls.fetches, ['/api/agent/running?engine=pi']);
  assert.deepEqual(calls.finished, [['session', 7]]);
  assert.deepEqual(calls.reconciles, []);
});

test('a busy runtime snapshot keeps the run and falls back to the full state check', async () => {
  const { scope, calls } = harness({ runningIds: ['session'] });
  await scope.settleAfterRuntimeCheck('session', 7);
  assert.deepEqual(calls.finished, []);
  assert.deepEqual(calls.reconciles, ['session']);
});

test('an unusable snapshot falls back to the full state check', async () => {
  const { scope, calls } = harness({ fetchImpl: async () => { throw new Error('network'); } });
  await scope.settleAfterRuntimeCheck('session', 7);
  assert.deepEqual(calls.finished, []);
  assert.deepEqual(calls.reconciles, ['session']);
});

test('a snapshot without running ids falls back to the full state check', async () => {
  const { scope, calls } = harness({ fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  await scope.settleAfterRuntimeCheck('session', 7);
  assert.deepEqual(calls.finished, []);
  assert.deepEqual(calls.reconciles, ['session']);
});

test('an admission still in flight never settles from a stale idle snapshot', async () => {
  const { scope, calls } = harness({ runningIds: [], preparation: new AbortController() });
  await scope.settleAfterRuntimeCheck('session', 7);
  assert.deepEqual(calls.fetches, []);
  assert.deepEqual(calls.finished, []);
  assert.deepEqual(calls.reconciles, ['session']);
});

test('a submission still sending never settles from a stale idle snapshot', async () => {
  const { scope, calls } = harness({ runningIds: [], sending: true });
  await scope.settleAfterRuntimeCheck('session', 7);
  assert.deepEqual(calls.fetches, []);
  assert.deepEqual(calls.finished, []);
  assert.deepEqual(calls.reconciles, ['session']);
});

test('a run that changed while the snapshot was in flight is left alone', async () => {
  const { scope, calls } = harness({
    fetchImpl: async () => {
      scope.promptRunIdRef.current = 8;
      return { ok: true, json: async () => ({ runningSessionIds: [] }) };
    },
  });
  await scope.settleAfterRuntimeCheck('session', 7);
  assert.deepEqual(calls.finished, []);
  assert.deepEqual(calls.reconciles, []);
});

test('a settled run is not settled twice', async () => {
  const { scope, calls } = harness({ runningIds: [] });
  scope.agentRunningRef.current = false;
  await scope.settleAfterRuntimeCheck('session', 7);
  assert.deepEqual(calls.fetches, []);
  assert.deepEqual(calls.finished, []);
  assert.deepEqual(calls.reconciles, []);
});
