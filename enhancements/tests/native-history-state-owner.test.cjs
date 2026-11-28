'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../modules/06-chat-view-and-tool-cards.js'), 'utf8');

function fixture(native, initial = 'http://localhost/?session=a') {
  const popStart = source.indexOf('  let lastNativeHistoryUrl = window.location.href;');
  const popEnd = source.indexOf('  addManagedListener(window, "beforeunload"', popStart);
  const wrapperStart = source.indexOf('  for (const method of ["pushState", "replaceState"])', popEnd);
  const wrapperEnd = source.indexOf('\n  // ==========================================', wrapperStart);
  assert(popStart >= 0 && popEnd > popStart && wrapperStart > popEnd && wrapperEnd > wrapperStart);
  let href = initial;
  const callbacks = {}, calls = [], history = { state: null };
  const location = { get href() { return href; }, get pathname() { return new URL(href).pathname; } };
  for (const method of ['pushState', 'replaceState']) history[method] = function(state, _title, url) {
    this.state = state;
    if (url !== undefined && url !== null) href = new URL(url, href).href;
    return method;
  };
  const window = { location, history, __PI_ENH_NATIVE_STATE_API__: native };
  const current = () => new URL(href).searchParams.get('session');
  const names = ['clearHistorySyncWarning', 'handleSessionSwitchLiveCleanup', 'saveCurrentComposerDraft',
    'syncComposerDraftSessionContext', 'syncComposerMarkdownFormat', 'syncComposerModes', 'syncComposerQueuePanel',
    'scheduleCurrentSessionMetrics', 'markProjectCompletionRead', 'syncProjectStatusIndicators', 'scheduleTerminalSyncCheck'];
  const context = { window, URL, activeCleanups: [], observedSessionId: 'a', getCurrentSessionId: current,
    getSessionIdFromCurrentUrl: current, isPluginEnabled: () => false,
    addManagedListener: (_target, name, callback) => { callbacks[name] = callback; } };
  for (const name of names) context[name] = () => calls.push(name);
  vm.createContext(context);
  vm.runInContext(source.slice(popStart, popEnd) + '\n' + source.slice(wrapperStart, wrapperEnd), context);
  return { window, calls, pop(url) { href = new URL(url, href).href; callbacks.popstate(); } };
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
