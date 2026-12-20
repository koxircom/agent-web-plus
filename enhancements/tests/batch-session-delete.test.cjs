'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const createJiti = require('jiti');
const jiti = createJiti(__filename, { interopDefault: true });
const { createBatchDeleteController } = jiti(path.join(__dirname, '../../lib/session-batch-store.ts'));

const source = fs.readFileSync(path.join(__dirname, '../../lib/session-row-menu-actions.ts'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '../../components/SessionRowMenu.tsx'), 'utf8');
assert.ok(source.includes('createBatchDeleteController') && source.includes('EXECUTE_BATCH_DELETE_SESSIONS'), 'batch delete durable job engine must be wired natively');

const jobId = '00000000000040008000000000000001';

function jsonResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => value };
}

function frameSet(ids, states = {}) {
  const frames = [{ type: 'start', total: ids.length }];
  const results = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const state = states[id] || 'deleted';
    const ok = state === 'deleted' || state === 'missing';
    if (state !== 'not_started') {
      frames.push({ type: 'item-start', id, index: i + 1, total: ids.length });
      frames.push({ type: 'result', processed: i + 1, total: ids.length, result: { id, ok, state } });
    }
    results.push({ id, ok, state });
  }
  frames.push({ type: 'done', processed: ids.length, total: ids.length, results });
  return frames;
}

function fixture(frames, { ids = ['a', 'b'], postMode = null, eventsStatus = 200, failEvents = false, maxPage = 256, corruptPayload = null, pendingJobs = [] } = {}) {
  const cleaned = [], restored = [], confirmed = [], notified = [], requests = [], refreshes = [], toasts = [];
  const selectedSessionBatchIds = new Set(ids);
  const savedJobs = new Map();
  for (const job of pendingJobs) savedJobs.set(job.id, job);
  const sequence = (frames || []).map((frame, idx) => ({ seq: idx + 1, frame }));
  const fastSetTimeout = (fn, ms) => setTimeout(fn, ms > 50 ? 1 : ms);

  let inFlight = false;
  const c = {
    batchDeleteInFlight: false,
    isSessionBatchMode: true,
    selectedSessionBatchIds,
    exec: null,
    readJob: null,
    resolveJob: null,
    resumeJobs: null,
  };
  const ctrl = createBatchDeleteController({
    consoleWarn() {},
    setTimeoutFn: fastSetTimeout,
    isPluginEnabled: () => true,
    getBatchDeleteInFlight: () => inFlight,
    setBatchDeleteInFlight: (v) => { inFlight = Boolean(v); c.batchDeleteInFlight = inFlight; },
    getSelectedSessionBatchIds: () => selectedSessionBatchIds,
    getCurrentSessionId: () => 'b',
    markSessionAsDeleted() {},
    markSessionDeleteConfirmed: (id) => confirmed.push(id),
    cleanupDeletedSessionEverywhere: (id) => cleaned.push(id),
    cleanupSessionUploadedFiles: async () => {},
    restoreSessionDeleteState: (id) => restored.push(id),
    resetBatchRangeState() {},
    setSessionBatchMode(active) { c.isSessionBatchMode = Boolean(active); },
    notifyNativeSessionBatchState() {},
    requestSessionListRefresh: () => refreshes.push(1),
    showToast: (msg) => toasts.push(msg),
    sessionDeleteIcon: '',
    createBatchDeleteJobId: () => jobId,
    reserveBatchDeleteJob: async (job) => {
      for (const existing of savedJobs.values()) {
        if (existing.unresolved.some((id) => job.ids.includes(id))) {
          return { kind: 'locked', jobs: [existing] };
        }
      }
      savedJobs.set(job.id, { ...job });
      return { kind: 'created', job: savedJobs.get(job.id) };
    },
    updateBatchDeleteJob: async (id, unresolved) => {
      const existing = savedJobs.get(id);
      if (!existing) return true;
      if (!unresolved.length) savedJobs.delete(id);
      else savedJobs.set(id, { ...existing, unresolved: [...unresolved] });
      return true;
    },
    listPendingBatchDeleteJobs: async () => Array.from(savedJobs.values()).filter((j) => j.unresolved.length > 0),
    window: {
      indexedDB: null,
      __PI_ENH_RERENDER_SESSIONS__() {},
      history: { replaceState() {} },
      __PI_ENH_SESSION_DELETED__: (id) => notified.push(id),
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetchFn: async (url, options = {}) => {
      requests.push({ url, options });
      if (options.method === 'POST') {
        if (postMode === 'lost-ack') throw new Error('response lost');
        if (postMode === 'reject') return jsonResponse({ accepted: false, error: 'request rejected' }, 409);
        return jsonResponse({ id: jobId, ids, status: 'running' }, 202);
      }
      if (url.includes('/events')) {
        if (failEvents) throw new Error('offline');
        if (eventsStatus !== 200) return jsonResponse({ error: 'unavailable' }, eventsStatus);
        if (corruptPayload) return jsonResponse(corruptPayload);
        const after = Number(new URL(url, 'http://local').searchParams.get('after') || 0);
        const page = sequence.filter((item) => item.seq > after).slice(0, maxPage);
        return jsonResponse({ id: jobId, ids, frames: page, processed: ids.length });
      }
      throw new Error(`unexpected request ${url}`);
    },
  });
  c.exec = ctrl.executeBatchDeleteSessions;
  c.readJob = ctrl.readBatchDeleteJob;
  c.resolveJob = ctrl.resolveBatchDeleteJob;
  c.resumeJobs = ctrl.resumeBatchDeleteJobs;
  return { c, cleaned, restored, confirmed, notified, requests, refreshes, toasts, savedJobs };
}

test('legacy modal cancellation control is retired while native menu triggers durable execution', () => {
  assert.doesNotMatch(source, /function\s+requestBatchDeleteCancellation\s*\(/);
  assert.match(source, /case\s+"EXECUTE_BATCH_DELETE_SESSIONS":/);
});

test('job transport POSTs once, confirms deleted/missing IDs, cleans up, and releases lock', async () => {
  const f = fixture(frameSet(['a', 'b'], { a: 'deleted', b: 'missing' }));
  await f.c.exec(['a', 'b'], {});
  assert.equal(f.requests.filter((r) => r.options.method === 'POST').length, 1);
  assert.equal(f.requests[0].url, '/api/sessions/batch-delete/jobs');
  assert.deepEqual(f.confirmed, ['a', 'b']);
  assert.deepEqual(f.cleaned, ['a', 'b']);
  assert.deepEqual(f.notified, ['a', 'b']);
  assert.deepEqual(f.restored, []);
  assert.equal(f.savedJobs.size, 0);
  assert.equal(f.refreshes.length, 1);
});

test('lost POST acknowledgement observes the persisted job ID without re-POSTing', async () => {
  const f = fixture(frameSet(['a']), { ids: ['a'], postMode: 'lost-ack' });
  await f.c.exec(['a'], {});
  assert.equal(f.requests.filter((r) => r.options.method === 'POST').length, 1);
  assert.ok(f.requests.some((r) => r.url.includes(`/jobs/${jobId}/events`)));
  assert.deepEqual(f.cleaned, ['a']);
  assert.equal(f.savedJobs.size, 0);
});

test('stopped/partial job locks unknown IDs in recovery while failed/not_started stay retryable', async () => {
  const f = fixture(frameSet(['a', 'b', 'c'], { a: 'deleted', b: 'unknown', c: 'not_started' }), { ids: ['a', 'b', 'c'] });
  await f.c.exec(['a', 'b', 'c'], {});
  assert.deepEqual(f.confirmed, ['a']);
  assert.deepEqual(f.cleaned, ['a']);
  assert.deepEqual(f.restored, ['c', 'b']);
  assert.deepEqual(f.savedJobs.get(jobId)?.unresolved, ['b']);
  assert.deepEqual([...f.c.selectedSessionBatchIds].sort(), ['b', 'c']);
});

test('double confirm while in flight executes only one job creation POST', async () => {
  const f = fixture(frameSet(['a']), { ids: ['a'] });
  await Promise.all([f.c.exec(['a'], {}), f.c.exec(['a'], {})]);
  assert.equal(f.requests.filter((r) => r.options.method === 'POST').length, 1);
});

test('definitive accepted:false rejection clears lock without GET observation or resubmission', async () => {
  const f = fixture([], { ids: ['a'], postMode: 'reject' });
  await f.c.exec(['a'], {});
  assert.equal(f.requests.filter((r) => r.options.method === 'POST').length, 1);
  assert.equal(f.requests.some((r) => r.url.includes('/events')), false);
  assert.equal(f.savedJobs.size, 0);
  assert.deepEqual(f.cleaned, []);
});

test('event pagination follows contiguous sequence numbers across 256-frame pages', async () => {
  const ids = Array.from({ length: 130 }, (_, i) => `id${i}`);
  const frames = frameSet(ids);
  const f = fixture(frames, { ids, maxPage: 256 });
  await f.c.exec(ids, {});
  const pages = f.requests
    .filter((r) => r.url.includes('/events'))
    .map((r) => Number(new URL(r.url, 'http://local').searchParams.get('after')));
  assert.equal(pages.length, Math.ceil(frames.length / 256));
  assert.deepEqual(pages, pages.map((_, idx) => idx * 256));
  assert.equal(f.cleaned.length, 130);
});

test('malformed event payload and non-contiguous seq fail closed and preserve recovery lock', async () => {
  const badCases = [
    { id: 'wrong-id', ids: ['a'], frames: [] },
    { id: jobId, ids: ['wrong'], frames: [] },
    { id: jobId, ids: ['a'], frames: [{ seq: 99, frame: { type: 'done', results: [] } }] },
    { id: jobId, ids: ['a'], frames: [{ seq: 1, frame: { type: 123 } }] },
  ];
  for (const corruptPayload of badCases) {
    const f = fixture([], { ids: ['a'], corruptPayload });
    await f.c.exec(['a'], {});
    assert.deepEqual(f.cleaned, []);
    assert.deepEqual(f.savedJobs.get(jobId)?.unresolved, ['a']);
  }
});

test('mismatched or contradictory result rows are never cleaned up and stay locked', async () => {
  const frames = [
    { type: 'done', results: [{ id: 'other', ok: true, state: 'deleted' }, { id: 'a', ok: false, state: 'deleted' }] },
  ];
  const f = fixture(frames, { ids: ['a'] });
  await f.c.exec(['a'], {});
  assert.deepEqual(f.cleaned, []);
  assert.deepEqual(f.savedJobs.get(jobId)?.unresolved, ['a']);
});

test('resumeBatchDeleteJobs performs GET-only recovery on locked jobs and retains 404 without reposting', async () => {
  const f = fixture([], {
    ids: ['a'],
    eventsStatus: 404,
    pendingJobs: [{ id: jobId, ids: ['a'], unresolved: ['a'], status: 'pending', createdAt: 1 }],
  });
  await f.c.resumeJobs();
  assert.equal(f.requests.some((r) => r.options.method === 'POST'), false);
  assert.ok(f.requests.some((r) => r.url.includes(`/jobs/${jobId}/events`)));
  assert.deepEqual(f.savedJobs.get(jobId)?.unresolved, ['a']);
});
