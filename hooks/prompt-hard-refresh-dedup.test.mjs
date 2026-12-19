import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const { selectQueueRetainedSubmissions, selectComposerQueueRetainedSubmissions } = await createJiti(import.meta.url, { tsconfigPaths: true }).import('../lib/prompt-observation.ts');

const keyFn = (sid, rid) => `${sid}::${rid}`;

test('historical uncertain/unconfirmed/terminalObserved backups stay hidden until initial proof/receipt check settles', () => {
  const mountTimeMs = 10_000;
  const rows = [
    { sessionId: 's1', requestId: 'hist-uncertain', message: 'm1', status: 'uncertain', createdAt: 5_000, streamingBehavior: 'followUp' },
    { sessionId: 's1', requestId: 'hist-unconfirmed', message: 'm2', status: 'unconfirmed', createdAt: 6_000, streamingBehavior: 'steer' },
    { sessionId: 's1', requestId: 'hist-terminal', message: 'm3', status: 'accepted', terminalObserved: true, createdAt: 7_000, streamingBehavior: 'followUp' },
    { sessionId: 's1', requestId: 'hist-active-accepted', message: 'm4', status: 'accepted', createdAt: 8_000, streamingBehavior: 'followUp' },
    { sessionId: 's1', requestId: 'live-uncertain', message: 'm5', status: 'uncertain', createdAt: 10_001, streamingBehavior: 'followUp' },
  ];

  const beforeSettle = selectQueueRetainedSubmissions(rows, mountTimeMs, new Set(), keyFn);
  assert.deepEqual(beforeSettle.map(r => r.requestId), ['hist-active-accepted', 'live-uncertain']);

  const duringInitialLoading = selectComposerQueueRetainedSubmissions(true, 0, beforeSettle);
  assert.deepEqual(duringInitialLoading, []);

  // Once settled and genuinely unconfirmed (not added to persistedDeliveries), historical row surfaces
  const settled = new Set([keyFn('s1', 'hist-uncertain')]);
  const afterSettle = selectQueueRetainedSubmissions(rows, mountTimeMs, settled, keyFn);
  assert.deepEqual(afterSettle.map(r => r.requestId), ['hist-uncertain', 'hist-active-accepted', 'live-uncertain']);
  assert.equal(selectComposerQueueRetainedSubmissions(false, 2, afterSettle).length, 3);
});
