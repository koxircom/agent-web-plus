import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const { ComposerModeStore } = await createJiti(import.meta.url).import('./native-composer-mode-store.ts');
const state = (mode, extra = {}) => ({ version: 1, mode, ...extra });

test('an event commits once for its session and invalidates pending reads', () => {
  const seen = [], store = new ComposerModeStore((id) => seen.push(id));
  const old = store.beginRead('a');
  assert.equal(store.commitEvent('a', state('plan')), true);
  assert.equal(store.commitRead(old, state('normal')), false);
  assert.equal(store.get('a').mode, 'plan');
  assert.deepEqual(seen, ['a']);
});

test('newer reads and a return to the same session fence an older response', () => {
  const store = new ComposerModeStore();
  const oldA = store.beginRead('a'), b = store.beginRead('b'), newA = store.beginRead('a');
  assert.equal(store.commitRead(b, state('plan')), true);
  assert.equal(store.commitRead(newA, state('goal', { goal: 'new' })), true);
  assert.equal(store.commitRead(oldA, state('normal')), false);
  assert.equal(store.get('a').goal, 'new');
  assert.equal(store.get('b').mode, 'plan');
});

test('a confirmed Codex revision cannot regress or be replaced by an unversioned state', () => {
  const store = new ComposerModeStore();
  assert.equal(store.commitEvent('codex:a', state('goal', { revision: 8, goal: 'current' })), true);
  assert.equal(store.commitEvent('codex:a', state('plan', { revision: 7 })), false);
  assert.equal(store.commitEvent('codex:a', state('normal')), false);
  assert.equal(store.get('codex:a').goal, 'current');
  assert.equal(store.commitEvent('codex:a', state('normal', { revision: 9 })), true);
  assert.equal(store.get('codex:a').mode, 'normal');
});

test('malformed status never clears a confirmed mode or invalidates a valid read', () => {
  const store = new ComposerModeStore();
  store.commitEvent('a', state('plan'));
  const read = store.beginRead('a');
  assert.equal(store.commitEvent('a', { version: 1, mode: 'typo' }), false);
  assert.equal(store.commitRead(read, state('normal')), true);
  assert.equal(store.commitEvent('', state('goal')), false);
  assert.equal(store.get('a').mode, 'normal');
});

test('a later event wins over a mutation receipt and a later mutation wins over an old read', () => {
  const store = new ComposerModeStore();
  const read = store.beginRead('a'), mutation = store.beginWrite('a');
  assert.equal(store.commitRead(read, state('normal')), false);
  assert.equal(store.finishWrite(mutation, state('plan')), true);
  const secondMutation = store.beginWrite('a');
  store.commitEvent('a', state('goal', { goal: 'newer' }));
  assert.equal(store.finishWrite(secondMutation, state('normal')), false);
  assert.equal(store.get('a').goal, 'newer');
});

test('a read started during an in-flight write cannot suppress its confirmed receipt', () => {
  const store = new ComposerModeStore();
  const write = store.beginWrite('a'), staleRead = store.beginRead('a');
  assert.equal(store.commitRead(staleRead, state('normal')), false);
  assert.equal(store.finishWrite(write, state('plan')), true);
  assert.equal(store.commitRead(staleRead, state('normal')), false);
  assert.equal(store.get('a').mode, 'plan');
});

test('goal presentation uses the same status and identity for Pi and Codex', () => {
  const store = new ComposerModeStore();
  store.commitEvent('pi', state('goal', { goal: ' Pi goal ', pausePending: true, goalElapsedMs: 400 }));
  assert.equal(store.getGoal('pi').statusKey, 'pending');
  assert.equal(store.getGoal('pi').action, 'resume');
  store.commitEvent('codex:a', state('normal', { revision: 1, goalKnown: true, goal: 'Codex goal',
    goalIdentity: { objective: 'Codex goal', createdAt: 12 }, goalStatus: 'paused' }));
  assert.equal(store.getGoal('codex:a').statusKey, 'paused');
  assert.equal(store.getGoal('codex:a').action, 'resume');
  store.commitEvent('codex:a', state('normal', { revision: 2, goalKnown: true }));
  assert.equal(store.getGoal('codex:a'), null);
});

test('a later failed read does not discard an earlier valid response', () => {
  const store = new ComposerModeStore();
  const earlier = store.beginRead('a');
  store.beginRead('a'); // This later request fails before committing.
  assert.equal(store.commitRead(earlier, state('plan')), true);
  assert.equal(store.get('a').mode, 'plan');
});

test('a newer successful read wins even if an older read completed first', () => {
  const store = new ComposerModeStore();
  const earlier = store.beginRead('a'), later = store.beginRead('a');
  assert.equal(store.commitRead(earlier, state('normal')), true);
  assert.equal(store.commitRead(later, state('plan')), true);
  assert.equal(store.get('a').mode, 'plan');
});

test('leaving and returning to a session invalidates its previous view reads', () => {
  const store = new ComposerModeStore(), previous = store.beginRead('a');
  store.invalidateReads('a');
  const current = store.beginRead('a');
  assert.equal(store.commitRead(previous, state('plan')), false);
  assert.equal(store.commitRead(current, state('goal')), true);
  assert.equal(store.get('a').mode, 'goal');
});

test('reconciliation waits for all competing writes, including failed writes', async () => {
  const store = new ComposerModeStore(), reconciled = [];
  const first = store.beginWrite('a'), second = store.beginWrite('a');
  assert.equal(store.finishWrite(first, state('plan')), false);
  store.whenWritesSettled('a', () => reconciled.push('a'));
  assert.deepEqual(reconciled, []);
  store.cancelWrite(second);
  await Promise.resolve();
  assert.deepEqual(reconciled, ['a']);
});
