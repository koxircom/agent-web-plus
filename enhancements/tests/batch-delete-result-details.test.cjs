'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const createJiti = require('jiti');
const jiti = createJiti(__filename, { interopDefault: true });
const { createBatchDeleteController } = jiti(path.join(__dirname, '../../lib/session-batch-store.ts'));

const source = fs.readFileSync(path.join(__dirname, '../../lib/session-row-menu-actions.ts'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '../../components/SessionRowMenu.tsx'), 'utf8');
assert.ok(source.includes('createBatchDeleteController') && source.includes('EXECUTE_BATCH_DELETE_SESSIONS'), 'active batch delete job executor must remain exposed natively');

function jsonResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => value };
}

function harness({ ids = ['s1', 's2'], results = null, postResponse = null, eventFail = false } = {}) {
  const jobId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const toasts = [];
  const confirmed = [];
  const cleaned = [];
  const restored = [];
  const updatedUnresolved = [];
  const selected = new Set(ids);
  let inFlight = false;
  const ctrl = createBatchDeleteController({
    consoleWarn() {},
    getBatchDeleteInFlight: () => inFlight,
    setBatchDeleteInFlight: (v) => { inFlight = Boolean(v); },
    getSelectedSessionBatchIds: () => selected,
    sessionDeleteIcon: '',
    createBatchDeleteJobId: () => jobId,
    reserveBatchDeleteJob: async (job) => ({ kind: 'created', job }),
    updateBatchDeleteJob: async (_id, unresolved) => { updatedUnresolved.push(Array.from(unresolved)); return true; },
    getCurrentSessionId: () => null,
    markSessionAsDeleted() {},
    markSessionDeleteConfirmed: (id) => confirmed.push(id),
    cleanupDeletedSessionEverywhere: (id) => cleaned.push(id),
    cleanupSessionUploadedFiles: async () => {},
    restoreSessionDeleteState: (id) => restored.push(id),
    resetBatchRangeState() {},
    setSessionBatchMode() {},
    notifyNativeSessionBatchState() {},
    requestSessionListRefresh() {},
    showToast: (msg) => toasts.push(msg),
    window: { __PI_ENH_RERENDER_SESSIONS__() {}, __PI_ENH_SESSION_DELETED__() {}, history: { replaceState() {} } },
    fetchFn: async (url, options = {}) => {
      if (options.method === 'POST') return postResponse || jsonResponse({ id: jobId, accepted: true }, 202);
      if (eventFail) throw new Error('network down');
      return jsonResponse({
        id: jobId,
        ids,
        processed: ids.length,
        frames: [{ seq: 1, frame: { type: 'done', results: results || ids.map((id) => ({ id, ok: true, state: 'deleted' })) } }],
      });
    },
  });
  return { ctx: { exec: ctrl.executeBatchDeleteSessions }, toasts, confirmed, cleaned, restored, updatedUnresolved, selected };
}

test('legacy modal DOM renderers are retired in module 05', () => {
  assert.doesNotMatch(source, /function\s+formatBatchDeleteResultItem\s*\(/);
  assert.doesNotMatch(source, /function\s+renderBatchDeleteResultDetails\s*\(/);
  assert.doesNotMatch(source, /function\s+createBatchDeleteModal\s*\(/);
  assert.doesNotMatch(source, /function\s+openBatchDeleteModal\s*\(/);
});

test('all confirmed deletions clean up, clear recovery lock, and report success toast', async () => {
  const f = harness({ ids: ['s1', 's2'] });
  const ok = await f.ctx.exec(['s1', 's2']);
  assert.equal(ok, true);
  assert.deepEqual(f.confirmed, ['s1', 's2']);
  assert.deepEqual(f.cleaned, ['s1', 's2']);
  assert.deepEqual(f.restored, []);
  assert.deepEqual(f.updatedUnresolved, [[]]);
  assert.match(f.toasts.at(-1), /已成功彻底删除 2 个会话/);
});

test('partial failure keeps failed/not_started selected while confirming deleted items', async () => {
  const f = harness({
    ids: ['s1', 's2', 's3'],
    results: [
      { id: 's1', ok: true, state: 'deleted' },
      { id: 's2', ok: false, state: 'failed' },
      { id: 's3', ok: false, state: 'not_started' },
    ],
  });
  await f.ctx.exec(['s1', 's2', 's3']);
  assert.deepEqual(f.confirmed, ['s1']);
  assert.deepEqual(f.restored, ['s2', 's3']);
  assert.deepEqual([...f.selected].sort(), ['s2', 's3']);
  assert.deepEqual(f.updatedUnresolved, [[]]);
  assert.match(f.toasts.at(-1), /已删除 1 个，2 个确定未删除或未执行/);
});

test('unknown or unreachable results stay locked in IDB recovery and never claim deletion', async () => {
  const f = harness({
    ids: ['s1', 's2'],
    results: [
      { id: 's1', ok: true, state: 'missing' },
      { id: 's2', ok: false, state: 'unknown' },
    ],
  });
  await f.ctx.exec(['s1', 's2']);
  assert.deepEqual(f.confirmed, ['s1']);
  assert.deepEqual(f.restored, ['s2']);
  assert.deepEqual(f.updatedUnresolved, [['s2']]);
  assert.match(f.toasts.at(-1), /已确认删除 1 个，1 个结果待核对；未重复发送删除请求/);
});

test('definitive 409 accepted:false rejection releases lock and reports server reason', async () => {
  const f = harness({
    ids: ['s1'],
    postResponse: jsonResponse({ accepted: false, error: '安全保护禁止删除' }, 409),
  });
  await f.ctx.exec(['s1']);
  assert.deepEqual(f.confirmed, []);
  assert.deepEqual(f.updatedUnresolved, [[]]);
  assert.match(f.toasts.at(-1), /安全保护禁止删除/);
});
