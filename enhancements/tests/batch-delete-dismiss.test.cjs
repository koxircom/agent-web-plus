'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const module05 = fs.readFileSync(path.join(__dirname, '../modules/05-composer-and-input-workflow.js'), 'utf8');
const rowMenu = fs.readFileSync(path.join(__dirname, '../../components/SessionRowMenu.tsx'), 'utf8');

test('legacy floating batch-delete pill/modal are retired while React owns controls and module 05 notifies state changes', () => {
  assert.doesNotMatch(module05, /function\s+syncBatchDeleteJobEntry\s*\(/);
  assert.doesNotMatch(module05, /function\s+openBatchDeleteJobModal\s*\(/);
  assert.doesNotMatch(module05, /function\s+removeBatchDeleteJobEntry\s*\(/);
  assert.doesNotMatch(module05, /function\s+openBatchDeleteModal\s*\(/);
  assert.match(rowMenu, /EXECUTE_BATCH_DELETE_SESSIONS/);

  const start = module05.indexOf('  let lastNativeBatchSnapshot = "";');
  const end = module05.indexOf('\n  function computeBatchRangeSelection(', start);
  assert.ok(start >= 0 && end > start, 'notifyNativeSessionBatchState must remain in module 05');

  const events = [];
  const ctx = {
    JSON, Array,
    isSessionBatchMode: false,
    batchDeleteInFlight: false,
    selectedSessionBatchIds: new Set(['s1']),
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    window: { dispatchEvent: (ev) => events.push(ev.type) },
  };
  vm.createContext(ctx);
  vm.runInContext(module05.slice(start, end) + '\nthis.notify = notifyNativeSessionBatchState;', ctx);
  ctx.notify();
  ctx.notify();
  assert.deepEqual(events, ['pi-web:session-batch-change'], 'identical snapshot does not re-dispatch');
  ctx.batchDeleteInFlight = true;
  ctx.notify();
  assert.equal(events.length, 2, 'busy state change dispatches to native React controls');
});
