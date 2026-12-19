'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const jiti = require('jiti').createJiti(__filename, { tsconfigPaths: true });
const { isSessionDeletedImpl, markSessionAsDeletedImpl, restoreSessionDeleteStateImpl } = jiti('../../lib/sidebar/session-helpers.ts');
const { createModelMetadataController } = jiti('../../lib/sidebar/session-model-cache.ts');

const storeSrc = fs.readFileSync(path.join(__dirname, '../../lib/sidebar-decorations-store.ts'), 'utf8');
const modelLabelSrc = fs.readFileSync(path.join(__dirname, '../../components/SessionModelLabel.tsx'), 'utf8');

test('tombstones initialize before native model metadata reads', () => {
  assert.ok(storeSrc.includes('pendingDeletedSessionIds = new Set') && storeSrc.includes('confirmedDeletedSessionIds = new Map'));
  assert.ok(storeSrc.includes('isSessionDeleted') && !modelLabelSrc.includes('__PI_ENH_SESSION_MODEL_STORE__'));
});

test('deletion removes only that session from the queue, aborts its own read, and failure restoration re-notifies', () => {
  const pending = new Set(), confirmed = new Map(), aborted = [], published = [];
  const mmCtrl = createModelMetadataController({
    window: { dispatchEvent() {} },
    localStorage: null,
    isDisposed: () => false,
    isPluginEnabled: () => true,
    isSessionDeleted: (id) => isSessionDeletedImpl(id, pending, confirmed),
    addManagedTimeout: () => 1,
  });
  const queue = mmCtrl.getPendingQueue();
  queue.push('other', 'victim', 'victim', 'later');
  mmCtrl.getControllers().set('victim', { abort: () => aborted.push('victim') });
  mmCtrl.getControllers().set('other', { abort: () => aborted.push('other') });

  markSessionAsDeletedImpl('victim', 60000, pending, confirmed, (id) => mmCtrl.cancelDeletedSession(id));
  assert.deepEqual(Array.from(queue), ['other', 'later']);
  assert.deepEqual(aborted, ['victim']);
  assert.equal(isSessionDeletedImpl('victim', pending, confirmed), true);

  restoreSessionDeleteStateImpl('victim', pending, confirmed, (id) => published.push(id));
  assert.equal(isSessionDeletedImpl('victim', pending, confirmed), false);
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
