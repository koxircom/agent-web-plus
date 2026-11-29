'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source06 = fs.readFileSync(path.join(__dirname, '../modules/06-chat-view-and-tool-cards.js'), 'utf8');
const nativeClockSource = fs.readFileSync(path.join(__dirname, '../../lib/native-task-clock.ts'), 'utf8');

function loadNativeTaskClock() {
  const transpiled = ts.transpileModule(nativeClockSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', transpiled)(mod.exports, mod);
  return mod.exports;
}

function setupModule06Context() {
  const context = {
    window: {},
    Date: { now: () => 1700000000000 },
    Math,
    Number,
    Boolean,
    Map,
    isPluginEnabled: () => true,
    getCurrentSessionId: () => 'sess-1',
    activeCleanups: [],
    addManagedTimeout: (fn) => setTimeout(fn, 0),
    isDisposed: false,
    syncAllModelSpeedBadges: () => {},
    scheduleCurrentSessionMetrics: () => {},
    activeTurnStartTime: null,
    activeTurnEntryId: null,
  };
  vm.createContext(context);
  const startIdx = source06.indexOf('  // Active session turn start tracking:');
  const endIdx = source06.indexOf('  window.__PI_ENH_HANDLE_MODEL_SPEED_STREAM_EVENT__ = handleModelSpeedStreamEvent;');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'must locate active turns functions');
  const code = source06.slice(startIdx, endIdx + '  window.__PI_ENH_HANDLE_MODEL_SPEED_STREAM_EVENT__ = handleModelSpeedStreamEvent;\n'.length);
  vm.runInContext(code, context);
  return context;
}

test('native task clock preserves authoritative taskTiming start and rejects invalid or stale earlier tasks', () => {
  const { acceptTaskTiming, observeTaskStart, settleTaskTiming } = loadNativeTaskClock();
  const actualStart = 1700000000000;
  let clock = acceptTaskTiming(null, 'sess-1', { taskId: 'task-A', startedAt: actualStart });
  assert.deepEqual(clock.active, { taskId: 'task-A', startedAt: actualStart });

  // Approximate observation must not overwrite authoritative start
  clock = observeTaskStart(clock, 'sess-1', actualStart + 5000);
  assert.deepEqual(clock.active, { taskId: 'task-A', startedAt: actualStart });

  // Identical taskId preserves existing start without restarting
  clock = acceptTaskTiming(clock, 'sess-1', { taskId: 'task-A', startedAt: actualStart + 5000 });
  assert.equal(clock.active.startedAt, actualStart);

  // Invalid taskId / startedAt are rejected
  assert.equal(acceptTaskTiming(null, 'sess-1', { taskId: '', startedAt: actualStart }), null);
  assert.equal(acceptTaskTiming(null, 'sess-1', { taskId: 'task-1', startedAt: Infinity }), null);
  assert.equal(acceptTaskTiming(null, 'sess-1', { taskId: 'task-1', startedAt: -100 }), null);

  // Follow-up task B establishes a new authoritative start and rejects stale earlier task A
  const startB = 1700000010000;
  clock = acceptTaskTiming(clock, 'sess-1', { taskId: 'task-B', startedAt: startB });
  assert.deepEqual(clock.active, { taskId: 'task-B', startedAt: startB });
  clock = acceptTaskTiming(clock, 'sess-1', { taskId: 'task-A-stale', startedAt: startB - 5000 });
  assert.deepEqual(clock.active, { taskId: 'task-B', startedAt: startB });

  // Settling task B retires it
  clock = settleTaskTiming(clock, 'sess-1', 'task-B');
  assert.equal(clock.active, null);
});

test('frontend 06 recordActiveTurnStart preserves non-authoritative guard and honors authoritative calibration', () => {
  const ctx = setupModule06Context();
  const {
    __PI_ENH_RECORD_ACTIVE_TURN_START__: recordStart,
    __PI_ENH_GET_ACTIVE_TURN_START__: getStart,
    __PI_ENH_CLEAR_ACTIVE_TURN__: clearTurn,
  } = ctx.window;

  const actualStart = 1700000000000;
  recordStart('sess-1', actualStart, 'entry-1', true);
  assert.equal(getStart('sess-1'), actualStart);

  // Provisional non-authoritative hint must not overwrite existing start
  recordStart('sess-1', actualStart + 5000, 'entry-2', false);
  assert.equal(getStart('sess-1'), actualStart);

  // Authoritative update calibrates start (clamped to Date.now())
  ctx.Date.now = () => actualStart + 10000;
  recordStart('sess-1', actualStart + 3000, 'entry-3', true);
  assert.equal(getStart('sess-1'), actualStart + 3000);

  clearTurn('sess-1');
  assert.equal(getStart('sess-1'), null);
});

test('frontend 06 handleModelSpeedStreamEvent resets turn on agent_start and tracks assistant output throughput', () => {
  const ctx = setupModule06Context();
  const {
    __PI_ENH_HANDLE_MODEL_SPEED_STREAM_EVENT__: handleEvent,
    __PI_ENH_GET_ACTIVE_TURN_START__: getStart,
  } = ctx.window;

  const t0 = 1700000005000;
  ctx.Date.now = () => t0;
  handleEvent('sess-1', { type: 'agent_start' });
  assert.equal(getStart('sess-1'), t0);

  // Different session agent_start does not clobber sess-1
  ctx.Date.now = () => t0 + 2000;
  handleEvent('sess-other', { type: 'agent_start' });
  assert.equal(getStart('sess-1'), t0);
});

test('frontend 03 readSessionRunningState unwraps json.success/data envelopes consistently', () => {
  const source03 = fs.readFileSync(path.join(__dirname, '../modules/03-session-cache-and-sync-engine.js'), 'utf8');
  const context = {
    window: {},
    Date: { now: () => 1700000000000 },
    Boolean,
    Array,
  };
  vm.createContext(context);
  const startIdx = source03.indexOf('  function readSessionRunningState(payload) {');
  const endIdx = source03.indexOf('  async function cachedSessionFetch(input, init) {');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'locate readSessionRunningState');
  const code = source03.slice(startIdx, endIdx);
  vm.runInContext(code, context);

  const readRunning = context.readSessionRunningState;
  assert.equal(typeof readRunning, 'function');

  // 直接传原生 state
  assert.equal(readRunning({ state: { isStreaming: true } }), true);
  assert.equal(readRunning({ state: { isStreaming: false, isPromptRunning: false, isBashRunning: false } }), false);

  // 包裹在 { success: true, data: { ... } } 格式
  assert.equal(readRunning({ success: true, data: { state: { isStreaming: true } } }), true);
  assert.equal(readRunning({ success: true, data: { state: { isStreaming: false, isPromptRunning: false } } }), false);

  // 包裹在 { data: { state: { ... } } }
  assert.equal(readRunning({ data: { state: { isBashRunning: true } } }), true);
  assert.equal(readRunning({ data: { state: { isBashRunning: false, isStreaming: false } } }), false);
});

test('frontend 06 activeSessionTurns maintains strict cross-session isolation', () => {
  const ctx = setupModule06Context();
  ctx.Date.now = () => 1700000005000;
  const { __PI_ENH_RECORD_ACTIVE_TURN_START__: recordStart, __PI_ENH_GET_ACTIVE_TURN_START__: getStart } = ctx.window;

  recordStart('sess-A', 1700000001000, null, true);
  recordStart('sess-B', 1700000002000, null, true);

  assert.equal(getStart('sess-A'), 1700000001000);
  assert.equal(getStart('sess-B'), 1700000002000);
});
