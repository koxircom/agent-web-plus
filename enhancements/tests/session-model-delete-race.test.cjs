'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const jiti = require('jiti').createJiti(__filename, { tsconfigPaths: true });
const { createNativeRegistryHelpersEngine } = jiti('../../lib/native-registry-helpers-engine.ts');
const { createModelMetadataController } = jiti('../../lib/native-model-metadata-engine.ts');

const coreSrc = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/core-lifecycle.ts'), 'utf8');
const src = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/registry-and-sidebar.ts'), 'utf8');

test('tombstones initialize before the synchronous model-store-ready notification', () => {
  assert.ok(coreSrc.includes('pendingDeletedSessionIds:') && coreSrc.includes('confirmedDeletedSessionIds:'));
  assert.ok(src.includes('ctx.fn.isSessionDeleted') && src.includes('win.__PI_ENH_SESSION_MODEL_STORE__ = sessionModelStore;'));
});

test('deletion removes only that session from the queue, aborts its own read, and failure restoration re-notifies', () => {
  const regEng = createNativeRegistryHelpersEngine();
  const pending = new Set(), confirmed = new Map(), aborted = [], published = [];
  const mmCtrl = createModelMetadataController({
    window: { dispatchEvent() {} },
    localStorage: null,
    isDisposed: () => false,
    isPluginEnabled: () => true,
    isSessionDeleted: (id) => regEng.isSessionDeleted(id, pending, confirmed),
    addManagedTimeout: () => 1,
  });
  const queue = mmCtrl.getPendingQueue();
  queue.push('other', 'victim', 'victim', 'later');
  mmCtrl.getControllers().set('victim', { abort: () => aborted.push('victim') });
  mmCtrl.getControllers().set('other', { abort: () => aborted.push('other') });

  regEng.markSessionAsDeleted('victim', 60000, pending, confirmed, (id) => mmCtrl.cancelDeletedSession(id), { __PI_ENH_RERENDER_SESSIONS__() {} });
  assert.deepEqual(Array.from(queue), ['other', 'later']);
  assert.deepEqual(aborted, ['victim']);
  assert.equal(regEng.isSessionDeleted('victim', pending, confirmed), true);

  regEng.restoreSessionDeleteState('victim', pending, confirmed, (id) => published.push(id), { __PI_ENH_RERENDER_SESSIONS__() {} });
  assert.equal(regEng.isSessionDeleted('victim', pending, confirmed), false);
  assert.deepEqual(published, ['victim']);
});

test('worker skips tombstoned sessions while still servicing healthy queued entries', async () => {
  const requested = [], timers = [];
  const mmCtrl = createModelMetadataController({
    window: { dispatchEvent() {} },
    localStorage: null,
    isDisposed: () => false,
    isPluginEnabled: () => true,
    isSessionDeleted: (id) => id === 'victim',
    addManagedTimeout: () => 1,
    setTimeoutFn: (fn, ms) => { if (ms === 600) timers.push(fn); else queueMicrotask(fn); return timers.length; },
    fetchFn: async (url) => {
      const m = String(url).match(/\/api\/sessions\/([^?]+)/);
      if (m) requested.push(decodeURIComponent(m[1]));
      return { ok: true, json: async () => ({ context: { model: { provider: 'p', modelId: 'm' } } }) };
    },
  });
  mmCtrl.getPendingQueue().push('victim', 'other');
  mmCtrl.pumpSessionModelMetadataQueue();
  assert.equal(timers.length, 1);
  await timers[0]();
  assert.deepEqual(requested, ['other']);
});

test('new model metadata requests ignore tombstoned sessions and accept restored sessions', () => {
  const deleted = new Set(['victim']);
  const mmCtrl = createModelMetadataController({
    window: { dispatchEvent() {} },
    localStorage: null,
    isDisposed: () => false,
    isPluginEnabled: () => true,
    isSessionDeleted: (id) => deleted.has(id),
    addManagedTimeout: () => 1,
    setTimeoutFn: () => 1,
  });
  mmCtrl.getStore().request('victim');
  assert.deepEqual(Array.from(mmCtrl.getPendingQueue()), []);
  deleted.delete('victim');
  mmCtrl.getStore().request('victim');
  assert.deepEqual(Array.from(mmCtrl.getPendingQueue()), ['victim']);
});
