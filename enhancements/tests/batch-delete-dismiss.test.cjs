'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { createSessionBatchStateController } = jiti(path.join(__dirname, '../../lib/native-batch-delete-engine.ts'));

const module05 = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/composer-and-chat.ts'), 'utf8');
const rowMenu = fs.readFileSync(path.join(__dirname, '../../components/SessionRowMenu.tsx'), 'utf8');

test('legacy floating batch-delete pill/modal are retired while React owns controls and module 05 notifies state changes', () => {
  assert.doesNotMatch(module05, /function\s+syncBatchDeleteJobEntry\s*\(/);
  assert.doesNotMatch(module05, /function\s+openBatchDeleteJobModal\s*\(/);
  assert.doesNotMatch(module05, /function\s+removeBatchDeleteJobEntry\s*\(/);
  assert.doesNotMatch(module05, /function\s+openBatchDeleteModal\s*\(/);
  assert.match(rowMenu, /EXECUTE_BATCH_DELETE_SESSIONS/);
  assert.match(module05, /createSessionBatchStateController/);
  assert.match(module05, /__PI_ENH_SET_SESSION_BATCH_MODE__/);

  const events = [];
  let inFlight = false;
  let batchMode = false;
  const origCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  try {
    const ctrl = createSessionBatchStateController({
      win: { dispatchEvent: (ev) => events.push(ev.type) },
      doc: {},
      isPluginEnabled: () => true,
      getLatestKnownSessionGroups: () => [],
      getSelectedSessionBatchIds: () => new Set(['s1']),
      getBatchMode: () => batchMode,
      setBatchMode: (v) => { batchMode = Boolean(v); },
      getBatchDeleteInFlight: () => inFlight,
    });
    ctrl.notifyNativeSessionBatchState();
    ctrl.notifyNativeSessionBatchState();
    assert.deepEqual(events, ['pi-web:session-batch-change'], 'identical snapshot does not re-dispatch');
    inFlight = true;
    ctrl.notifyNativeSessionBatchState();
    assert.equal(events.length, 2, 'busy state change dispatches to native React controls');
  } finally {
    globalThis.CustomEvent = origCustomEvent;
  }
});
