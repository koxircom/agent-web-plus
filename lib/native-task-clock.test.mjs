import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const { acceptTaskTiming, settleTaskTiming } = await createJiti(import.meta.url, { tsconfigPaths: true }).import('./native-task-clock.ts');
const timing = (taskId, startedAt) => ({ taskId, startedAt });

test('accepts authoritative task timing without resetting the same run on reconnect', () => {
  const a = acceptTaskTiming(null, 'A', timing('a1', 1000));
  assert.deepEqual(a.active, { taskId: 'a1', startedAt: 1000 });
  assert.strictEqual(acceptTaskTiming(a, 'A', timing('a1', 1200)), a);
  assert.strictEqual(acceptTaskTiming(a, 'A', timing('stale', 900)), a);
  const b = acceptTaskTiming(a, 'A', timing('a2', 2000));
  assert.deepEqual(b.active, { taskId: 'a2', startedAt: 2000 });
  assert.strictEqual(acceptTaskTiming(b, 'A', timing('a1', 1000)), b);
});

test('keeps sessions isolated and rejects invalid identity and timestamps', () => {
  const a = acceptTaskTiming(null, 'A', timing('a1', 1000));
  for (const value of [null, {}, timing('', 1000), timing('x', NaN), timing('x', -1)]) {
    assert.strictEqual(acceptTaskTiming(a, 'A', value), a);
  }
  const b = acceptTaskTiming(a, 'B', timing('b1', 500));
  assert.equal(b.sessionId, 'B');
  assert.deepEqual(b.active, { taskId: 'b1', startedAt: 500 });
  assert.strictEqual(settleTaskTiming(b, 'A', 'a1'), b);
});

test('settles the matching task only and does not revive its late start event', () => {
  const a = acceptTaskTiming(null, 'A', timing('a1', 1000));
  const b = acceptTaskTiming(a, 'A', timing('a2', 2000));
  assert.strictEqual(settleTaskTiming(b, 'A', 'a1'), b);
  const ended = settleTaskTiming(b, 'A', 'a2');
  assert.equal(ended.active, null);
  assert.strictEqual(acceptTaskTiming(ended, 'A', timing('a2', 2000)), ended);
  assert.strictEqual(acceptTaskTiming(ended, 'A', timing('a1', 1000)), ended);
  assert.equal(acceptTaskTiming(ended, 'A', timing('a3', 3000)).active.taskId, 'a3');
});

test('a fresh authoritative running snapshot can recover the same task after a premature local settle', () => {
  const active = acceptTaskTiming(null, 'A', timing('a1', 1000));
  const ended = settleTaskTiming(active, 'A', 'a1');
  const recovered = acceptTaskTiming(ended, 'A', timing('a1', 1000), { confirmedRunning: true });
  assert.deepEqual(recovered.active, { taskId: 'a1', startedAt: 1000 });
});

test('an estimated clock yields to authoritative time without losing the settled watermark', async () => {
  const { observeTaskStart } = await createJiti(import.meta.url, { tsconfigPaths: true }).import('./native-task-clock.ts');
  const old = settleTaskTiming(acceptTaskTiming(null, 'A', timing('old', 1000)), 'A', 'old');
  const observed = observeTaskStart(old, 'A', 3000);
  assert.equal(observed.active.approximate, true);
  assert.strictEqual(acceptTaskTiming(observed, 'A', timing('old', 1000)), observed);
  const authoritative = acceptTaskTiming(observed, 'A', timing('new', 2500));
  assert.deepEqual(authoritative.active, timing('new', 2500));
});

test('two tasks beginning in the same millisecond do not let an older task return', () => {
  const a = acceptTaskTiming(null, 'A', timing('a1', 1000));
  const b = acceptTaskTiming(a, 'A', timing('a2', 1000));
  assert.equal(b.active.taskId, 'a2');
  assert.strictEqual(acceptTaskTiming(b, 'A', timing('a1', 1000)), b);
});

test('the live clock targets one visible current message or falls back outside the window', async () => {
  const { selectLiveClockTarget } = await createJiti(import.meta.url, { tsconfigPaths: true }).import('./native-task-clock.ts');
  const plans = [
    { kind: 'message', key: 'user', idx: 4, keyPrefix: 'message' },
    { kind: 'process', key: 'collapsed' },
    { kind: 'message', key: 'stream', idx: 5, keyPrefix: 'public-0' },
  ];
  assert.equal(selectLiveClockTarget(plans, 5, 4), 'stream');
  assert.equal(selectLiveClockTarget(plans.slice(0, 2), 5, 4), 'user');
  assert.equal(selectLiveClockTarget(plans.slice(1, 2), 5, 4), null);
  assert.equal(selectLiveClockTarget([], 0, -1), null);
});

test('an identified new run without a server time uses an estimate and rejects a retired run', async () => {
  const { observeTaskStart } = await createJiti(import.meta.url, { tsconfigPaths: true }).import('./native-task-clock.ts');
  const one = acceptTaskTiming(null, 'A', timing('one', 1000));
  const ended = settleTaskTiming(one, 'A', 'one');
  assert.strictEqual(observeTaskStart(ended, 'A', 3000, 'one'), ended);
  const two = observeTaskStart(ended, 'A', 3000, 'two');
  assert.deepEqual(two.active, { taskId: 'two', startedAt: 3000, approximate: true });
  const exact = acceptTaskTiming(two, 'A', timing('two', 2500));
  assert.deepEqual(exact.active, timing('two', 2500));
});
