'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createJiti } = require('jiti');
const jiti = createJiti(__filename, { tsconfigPaths: true });
const { installSessionViewLifecycleHandlers } = jiti(path.join(__dirname, '../../lib/native-chat-view-engine.ts'));

const source = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/composer-and-chat.ts'), 'utf8');
assert.match(source, /getChatViewEng\(\)\?\.installSessionViewLifecycleHandlers/);

function fixture(native, initial = 'http://localhost/?session=a') {
  let href = initial;
  const callbacks = {}, calls = [], history = { state: null };
  const location = { get href() { return href; }, get pathname() { return new URL(href).pathname; } };
  for (const method of ['pushState', 'replaceState']) history[method] = function(state, _title, url) {
    this.state = state;
    if (url !== undefined && url !== null) href = new URL(url, href).href;
    return method;
  };
  const win = { location, history, __PI_ENH_NATIVE_STATE_API__: native };
  const current = () => new URL(href).searchParams.get('session');
  let observedSessionId = 'a';
  let autoLoadEarlier = false;
  let lastRecordedRunning = null;
  const noop = (name) => () => calls.push(name);
  installSessionViewLifecycleHandlers({
    onlyRouterPatch: true,
    window: win,
    isDisposed: () => false,
    isLoginPage: () => false,
    isPluginEnabled: () => false,
    getCurrentSessionId: current,
    getSessionIdFromCurrentUrl: current,
    getObservedSessionId: () => observedSessionId,
    setObservedSessionId: (v) => { observedSessionId = v; },
    setAutoLoadEarlierTriggered: (v) => { autoLoadEarlier = v; void autoLoadEarlier; },
    getLastRecordedRunningState: () => lastRecordedRunning,
    setLastRecordedRunningState: (v) => { lastRecordedRunning = v; },
    clearHistorySyncWarning: noop('clearHistorySyncWarning'),
    handleSessionSwitchLiveCleanup: noop('handleSessionSwitchLiveCleanup'),
    saveCurrentComposerDraft: noop('saveCurrentComposerDraft'),
    syncComposerDraftSessionContext: noop('syncComposerDraftSessionContext'),
    syncComposerMarkdownFormat: noop('syncComposerMarkdownFormat'),
    syncComposerModes: noop('syncComposerModes'),
    syncComposerQueuePanel: noop('syncComposerQueuePanel'),
    syncAllTaskToolAutoCollapse: noop('syncAllTaskToolAutoCollapse'),
    scheduleCurrentSessionMetrics: noop('scheduleCurrentSessionMetrics'),
    markProjectCompletionRead: noop('markProjectCompletionRead'),
    syncProjectStatusIndicators: noop('syncProjectStatusIndicators'),
    scheduleTerminalSyncCheck: noop('scheduleTerminalSyncCheck'),
    setProjectStatusMonitoring: () => {},
    setProjectStatusDisposed: () => {},
    addManagedListener: (_target, name, callback) => { callbacks[name] = callback; },
    activeCleanups: [],
  });
  return { window: win, calls, pop(url) { href = new URL(url, href).href; callbacks.popstate(); } };
}

test('native gallery history state changes do not trigger session navigation side effects', () => {
  const f = fixture(true);
  assert.equal(f.window.history.pushState({ __nativeReadonlyImageGallery: 'one' }, ''), 'pushState');
  assert.deepEqual(f.window.history.state, { __nativeReadonlyImageGallery: 'one' });
  f.window.history.replaceState({ edited: true }, '', new URL('http://localhost/?session=a'));
  f.pop('/?session=a');
  assert.deepEqual(f.calls, []);
});

test('real native session navigation keeps the existing session side effects', () => {
  const f = fixture(true);
  f.window.history.replaceState(null, '', '/?session=b');
  assert.ok(f.calls.includes('scheduleCurrentSessionMetrics'));
  assert.ok(f.calls.includes('scheduleTerminalSyncCheck'));
  f.calls.length = 0;
  f.window.history.pushState({ __awpImageDialog: 'two' }, '');
  f.pop('/?session=b');
  assert.deepEqual(f.calls, []);
  f.pop('/?session=a');
  assert.ok(f.calls.includes('scheduleCurrentSessionMetrics'));
  assert.ok(f.calls.includes('scheduleTerminalSyncCheck'));
});

test('native UUID legacy paths are still normalized on history navigation', () => {
  const id = '01901234-5678-7000-8000-000000000001';
  const f = fixture(true, 'http://localhost/' + id);
  f.window.history.replaceState(null, '', '?session=' + id);
  assert.equal(f.window.location.href, 'http://localhost/?session=' + id);
});

test('legacy page retains its history state handling', () => {
  const f = fixture(false);
  f.window.history.pushState({ old: true }, '');
  assert.ok(f.calls.includes('saveCurrentComposerDraft'));
  f.calls.length = 0;
  f.pop('/?session=a');
  assert.ok(f.calls.includes('scheduleCurrentSessionMetrics'));
});
