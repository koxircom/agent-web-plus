import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  getActiveQuickReplySnapshot,
  getNativeComposerSubmissionState,
  setQuickActionSelectionForTest,
} = await jiti.import('../lib/native-quick-reply.ts');

test('quick reply submission state summarizes quick reply, annotations, and emptyContinueEnabled cleanly', (t) => {
  const prevWindow = globalThis.window;
  const storage = new Map([
    ['pi-enh-settings-v1', JSON.stringify({ features: { 'quick-action-buttons': { enabled: true }, 'empty-send-continue': { enabled: true } } })],
  ]);
  globalThis.window = {
    localStorage: { getItem: (k) => storage.get(k) ?? null },
    dispatchEvent: () => true,
    Event: globalThis.Event,
  };
  t.after(() => {
    setQuickActionSelectionForTest(null, null);
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  setQuickActionSelectionForTest({
    schemaVersion: 1,
    revision: 4,
    assistantEntryId: 'entry-1',
    reason: 'Choose A',
    action: { id: 'a', label: 'Choose A', message: 'A', mode: 'send' },
  }, 'session-1');

  const snap = getActiveQuickReplySnapshot({ sessionId: 'session-1', isBusy: false });
  assert.equal(snap?.sessionId, 'session-1');
  assert.equal(snap?.assistantEntryId, 'entry-1');
  assert.equal(snap?.message, 'A');

  const state = getNativeComposerSubmissionState({
    sessionId: 'session-1',
    isBusy: false,
    hasText: false,
    hasAttachments: false,
    hasAnnotations: false,
  });
  assert.equal(state.hasQuickReply, true);
  assert.equal(state.emptyContinueEnabled, true);

  assert.equal(getActiveQuickReplySnapshot({ sessionId: 'session-1', isBusy: true }), null);
});
