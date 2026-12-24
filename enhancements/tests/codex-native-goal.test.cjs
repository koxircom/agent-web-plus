const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { executeComposerGoalAction } = jiti(path.join(__dirname, '../../lib/native-composer-workflow-engine.ts'));
const { ComposerModeStore } = jiti(path.join(__dirname, '../../lib/native-composer-mode-store.ts'));

// Direct native TS helper tested via jiti

function fixture(response) {
  const identity = { objective: '隔离目标', createdAt: 123 };
  const state = { version: 1, mode: 'normal', goalKnown: true, goal: '隔离目标', goalStatus: 'active', goalIdentity: identity };
  const requests = [];
  const messages = [];
  const context = {
    modeStore: (() => { const store = new ComposerModeStore(); store.states.set('fixture', state); return store; })(),
    getEffectiveComposerSessionId: () => 'fixture',
    getCurrentSessionId: () => 'fixture',
    isGoalActionRunning: false,
    composerModeFetchToken: 0,
    parseExtensionStatus: (data) => data?.extensionStatuses?.[0]?.text,
    showToast: (s) => messages.push(s),
    syncComposerModes: () => {},
    syncComposerGoalBar: () => {},
    syncComposerModesBottomStatus: () => {},
    requestSwitchComposerMode: () => { throw Error('unsafe fallback'); },
  };
  context.composerModesStateMap = context.modeStore.states;
  context.getComposerGoalState = () => context.modeStore.getGoal(context.getEffectiveComposerSessionId());
  context.handleComposerGoalAction = (action, targetSessionId) =>
    executeComposerGoalAction(action, targetSessionId, {
      getEffectiveComposerSessionId: context.getEffectiveComposerSessionId,
      getCurrentSessionId: context.getCurrentSessionId,
      getGoalActionRunning: () => context.isGoalActionRunning,
      setGoalActionRunning: (v) => { context.isGoalActionRunning = Boolean(v); },
      incrementModeFetchToken: () => { context.composerModeFetchToken += 1; },
      getComposerModeStore: () => null,
      parseExtensionStatus: context.parseExtensionStatus,
      composerModesStateMap: context.composerModesStateMap,
      requestSwitchComposerMode: context.requestSwitchComposerMode,
      syncComposerModes: context.syncComposerModes,
      syncComposerGoalBar: context.syncComposerGoalBar,
      syncComposerModesBottomStatus: context.syncComposerModesBottomStatus,
      querySessionModeState: async () => {},
      showToast: context.showToast,
      fetchFn: async (_url, options) => {
        requests.push(JSON.parse(options.body));
        return response(requests.at(-1));
      },
    });
  return { context, requests, messages, identity };
}

const reply = (state) => ({ ok: true, json: async () => ({ success: true, extensionStatuses: [{ text: state }] }) });

test('normal composer still displays an active native goal', () => {
  const f = fixture(() => {});
  assert.equal(f.context.getComposerGoalState().goal, '隔离目标');
  assert.equal(f.context.getComposerGoalState().statusKey, 'active');
});

test('pause and resume operate on the exact goal identity and confirmed status', async () => {
  const f = fixture((cmd) =>
    reply({ version: 1, mode: 'normal', goalKnown: true, goal: '隔离目标', goalIdentity: f.identity, goalStatus: cmd.action === 'pause' ? 'paused' : 'active', paused: cmd.action === 'pause' })
  );
  assert.equal(await f.context.handleComposerGoalAction('pause', 'fixture'), true);
  assert.equal(f.context.getComposerGoalState().action, 'resume');
  assert.equal(await f.context.handleComposerGoalAction('resume', 'fixture'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(f.requests)), [
    { type: 'composer_goal_action', action: 'pause', expected: { objective: '隔离目标', createdAt: 123, goalStatus: 'active' } },
    { type: 'composer_goal_action', action: 'resume', expected: { objective: '隔离目标', createdAt: 123, goalStatus: 'paused' } },
  ]);
});

test('delete hides goal only after confirmed clear', async () => {
  const f = fixture(() => reply({ version: 1, mode: 'normal', goalKnown: true }));
  assert.equal(await f.context.handleComposerGoalAction('delete', 'fixture'), true);
  assert.equal(f.context.getComposerGoalState(), null);
  assert.equal(f.requests[0].action, 'delete');
});

test('unknown outcome and missing identity fail closed', async () => {
  const f = fixture(() => ({ ok: false, json: async () => ({ success: false }) }));
  assert.equal(await f.context.handleComposerGoalAction('delete', 'fixture'), false);
  assert.equal(f.context.getComposerGoalState().goal, '隔离目标');
  f.context.composerModesStateMap.set('fixture', { mode: 'goal', goalKnown: false, goal: '隔离目标' });
  assert.equal(await f.context.handleComposerGoalAction('delete', 'fixture'), false);
  assert.equal(f.requests.length, 1);
});

test('completed native goal is visible without unsupported pause button', () => {
  const f = fixture(() => {});
  f.context.composerModesStateMap.get('fixture').goalStatus = 'complete';
  assert.equal(f.context.getComposerGoalState().statusKey, 'complete');
  assert.equal(f.context.getComposerGoalState().action, null);
});
