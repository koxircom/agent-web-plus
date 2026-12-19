import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createJiti } from 'jiti';

const eventsPath = new URL('./use-agent-session/processAgentEvent.ts', import.meta.url);
const recoveryPath = new URL('./use-agent-session/usePendingSubmissionRecovery.ts', import.meta.url);
const events = readFileSync(eventsPath, 'utf8');
const recovery = readFileSync(recoveryPath, 'utf8');
const jiti = createJiti(import.meta.url, { alias: { '@': process.cwd() }, moduleCache: true });

/**
 * The current owners of prompt-delivery settlement are split across
 * processAgentEvent.ts (live SSE receipt) and usePendingSubmissionRecovery.ts
 * (receipt polling + settleNonUnknownPendingReceipt). Both must route terminal
 * receipts through the guarded helper, and the helper must never delete a
 * retained original on its own.
 */
test('live event and recovery polling both route receipts through the guarded helper', () => {
  assert.match(events, /reconcileObservedPromptSubmission\(requestId, \{ status: receipt\.status, clientAttemptId: receipt\.clientAttemptId \}, sid\)/);
  assert.match(recovery, /reconcileObservedPromptSubmission\(row\.requestId, receipt, row\.sessionId\)/);
  assert.match(recovery, /settleNonUnknownPendingReceipt/);
});

for (const status of ['committed', 'cancelled', 'handoff']) {
  for (const manual of [false, true]) {
    test(`guarded helper retains the original on ${status} manual=${manual}`, async () => {
      const key = Symbol.for('pi-web:durable-prompt-delivery-v1');
      delete globalThis[key];
      const oldWindow = globalThis.window, oldFetch = globalThis.fetch, oldIdb = globalThis.indexedDB;
      const values = new Map();
      globalThis.window = {
        addEventListener() {}, removeEventListener() {},
        sessionStorage: { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k) },
      };
      delete globalThis.indexedDB;
      globalThis.fetch = async () => Response.json({ verified: false });
      try {
        const store = await jiti.import('../lib/prompt-submissions.ts');
        const helper = await jiti.import('../lib/prompt-observer-reconciliation.ts');
        const row = {
          sessionId: 'synthetic', requestId: 'synthetic-request', message: 'retained',
          images: [{ data: 'eA==', mimeType: 'image/png' }],
          status: 'uncertain', createdAt: Date.now(),
        };
        await store.retainPromptSubmission(row);
        helper.reconcileObservedPromptSubmission(row.requestId, { status }, row.sessionId);
        // An unverified (or terminal) observation must never delete the backup.
        assert.equal(store.getPendingPromptSubmissions().length, 1);
        assert.equal(store.getPendingPromptSubmissions()[0].images[0].data, 'eA==');
        store.releasePromptSubmission(row.requestId, row.sessionId);
      } finally {
        if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
        if (oldFetch === undefined) delete globalThis.fetch; else globalThis.fetch = oldFetch;
        if (oldIdb === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = oldIdb;
      }
    });
  }
}

test('settleNonUnknownPendingReceipt never restores or resends a conflicting terminal original', async () => {
  const hook = await jiti.import('./use-agent-session/usePendingSubmissionRecovery.ts');
  const row = {
    sessionId: 'synthetic', requestId: 'synthetic-request', message: 'retained',
    images: [{ data: 'eA==', mimeType: 'image/png' }], status: 'uncertain', terminalObserved: true,
  };
  for (const status of ['rejected', 'recalled', 'staged', 'accepted', 'unknown']) {
    const effects = [];
    const notices = [];
    const handled = await hook.settleNonUnknownPendingReceipt({
      row, current: row, receipt: { status, inFlight: false }, recoverRecall: true, manualCheck: true,
      sessionIdRef: { current: 'synthetic' }, sessionHookMountedRef: { current: true },
      mountTimeMs: 0, isNew: false, newSessionDraftKey: null,
      observePersistedDelivery: async () => { effects.push('observe'); return true; },
      restoreRejectedIdentity: async () => { effects.push('restore'); return true; },
      handleRestoreRecall: async () => { effects.push('recall'); return true; },
      maintainEventsConnected: () => effects.push('events'),
      promoteNewSession: () => effects.push('promote'),
      loadSession: async () => effects.push('load'),
      reconcileAgentState: async () => effects.push('reconcile'),
      onSessionSubmissionChange: () => effects.push('change'),
      addNotice: (notice) => notices.push(notice),
    });
    assert.equal(handled, true, status + ' must be handled');
    assert.deepEqual(effects, [], status + ' must not restore, release or resend');
    assert.equal(notices.length, 1, status + ' must surface exactly one notice');
    assert.equal(row.images[0].data, 'eA==', 'original is never mutated');
  }
});
