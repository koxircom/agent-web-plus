import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { getQuickReplySnapshotWith, getComposerSubmissionStateWith } = await jiti.import('../lib/enhancements-runtime/composer-and-chat.ts');

test('quick reply submission state summarizes quick reply, annotations, and emptyContinueEnabled cleanly', () => {
  const active = { id: 'a', text: 'Choose A', message: 'A', mode: 'send', source: 'tool' };
  const selection = { assistantEntryId: 'entry-1', revision: 4 };
  const snapDeps = {
    isPluginEnabled: () => true,
    isChatSessionRunning: () => false,
    getActiveQuickReply: () => active,
    currentQuickActionSelection: () => ({ ...selection, action: { id: active.id } }),
    getCurrentSessionId: () => 'session-1',
  };
  const snap = getQuickReplySnapshotWith(snapDeps);
  assert.equal(snap.sessionId, 'session-1');
  assert.equal(snap.assistantEntryId, 'entry-1');
  assert.equal(snap.message, 'A');

  const state = getComposerSubmissionStateWith({
    isPluginEnabled: () => true,
    listAnnotations: () => [],
    findComposerTextarea: () => ({}),
    isComposerInputEmpty: () => true,
    composerHasAnySendPayload: () => false,
    getQuickReplySnapshot: () => snap,
  });
  assert.equal(state.hasQuickReply, true);
  assert.equal(state.emptyContinueEnabled, true);

  assert.equal(getQuickReplySnapshotWith({ ...snapDeps, isChatSessionRunning: () => true }), null);
});
