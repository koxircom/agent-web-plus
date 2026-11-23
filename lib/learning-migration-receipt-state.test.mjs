import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceLearningMigrationReceiptEntry,
  createLearningMigrationReceiptState,
  MAX_LEARNING_MIGRATION_RECEIPT_ENTRIES,
  parseLearningMigrationReceiptState,
} from './learning-migration-receipt-state.ts';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const SOURCE_A = '1'.repeat(24);
const SOURCE_B = '2'.repeat(24);

function makeState(entries = [{
  sourceId: SOURCE_A,
  pageContentHash: HASH_B,
  planningHash: HASH_C,
}]) {
  const result = createLearningMigrationReceiptState({
    projectHash: HASH_A,
    sourceSnapshotHash: HASH_B,
    entries,
  });
  assert.equal(result.ok, true);
  return result.value;
}

test('receipt entries advance in order, can be marked for review, and keep their bindings', () => {
  const initial = makeState();
  const written = advanceLearningMigrationReceiptEntry(
    initial,
    0,
    SOURCE_A,
    'written',
  );
  assert.equal(written.ok, true);
  assert.equal(written.changed, true);
  assert.equal(written.value.entries[SOURCE_A].phase, 'written');
  assert.equal(written.value.revision, 1);

  const indexed = advanceLearningMigrationReceiptEntry(
    written.value,
    1,
    SOURCE_A,
    'indexed',
  );
  assert.equal(indexed.ok, true);
  assert.equal(indexed.value.entries[SOURCE_A].phase, 'indexed');

  const review = advanceLearningMigrationReceiptEntry(
    indexed.value,
    2,
    SOURCE_A,
    'needs_review',
  );
  assert.equal(review.ok, true);
  assert.equal(review.value.entries[SOURCE_A].phase, 'needs_review');
  assert.equal(review.value.projectHash, HASH_A);
  assert.equal(review.value.sourceSnapshotHash, HASH_B);
  assert.equal(review.value.entries[SOURCE_A].pageContentHash, HASH_B);
  assert.equal(review.value.entries[SOURCE_A].planningHash, HASH_C);
  assert.equal(
    advanceLearningMigrationReceiptEntry(review.value, 3, SOURCE_A, 'indexed').error,
    'invalid_transition',
  );

  const directReview = advanceLearningMigrationReceiptEntry(
    initial,
    0,
    SOURCE_A,
    'needs_review',
  );
  assert.equal(directReview.ok, true);
  assert.equal(directReview.value.entries[SOURCE_A].phase, 'needs_review');
});

test('same-stage requests are idempotent; skips and backwards transitions are rejected', () => {
  const initial = makeState();
  const repeated = advanceLearningMigrationReceiptEntry(
    initial,
    0,
    SOURCE_A,
    'planned',
  );
  assert.equal(repeated.ok, true);
  assert.equal(repeated.changed, false);
  assert.equal(repeated.value.revision, 0);

  assert.equal(
    advanceLearningMigrationReceiptEntry(initial, 0, SOURCE_A, 'indexed').error,
    'invalid_transition',
  );
  const written = advanceLearningMigrationReceiptEntry(initial, 0, SOURCE_A, 'written');
  assert.equal(written.ok, true);
  assert.equal(
    advanceLearningMigrationReceiptEntry(written.value, 1, SOURCE_A, 'planned').error,
    'invalid_transition',
  );
  assert.equal(
    advanceLearningMigrationReceiptEntry(initial, 0, SOURCE_B, 'written').error,
    'entry_not_found',
  );
});

test('expectedRevision rejects stale writes after a revision advances', () => {
  const initial = makeState();
  const current = advanceLearningMigrationReceiptEntry(initial, 0, SOURCE_A, 'written');
  assert.equal(current.ok, true);

  const stale = advanceLearningMigrationReceiptEntry(current.value, 0, SOURCE_A, 'indexed');
  assert.equal(stale.ok, false);
  assert.equal(stale.error, 'revision_conflict');
  const currentWriter = advanceLearningMigrationReceiptEntry(
    current.value,
    1,
    SOURCE_A,
    'indexed',
  );
  assert.equal(currentWriter.ok, true);
  assert.equal(currentWriter.value.revision, 2);
  assert.equal(initial.revision, 0);
  assert.equal(initial.entries[SOURCE_A].phase, 'planned');
});

test('creation and parsing copy input and return deeply frozen state', () => {
  const inputEntry = {
    sourceId: SOURCE_A,
    pageContentHash: HASH_B,
    planningHash: HASH_C,
  };
  const input = {
    projectHash: HASH_A,
    sourceSnapshotHash: HASH_B,
    entries: [inputEntry],
  };
  const created = createLearningMigrationReceiptState(input);
  assert.equal(created.ok, true);

  input.projectHash = HASH_C;
  input.entries[0].planningHash = HASH_A;
  assert.equal(created.value.projectHash, HASH_A);
  assert.equal(created.value.entries[SOURCE_A].planningHash, HASH_C);
  assert.equal(Object.isFrozen(created.value), true);
  assert.equal(Object.isFrozen(created.value.entries), true);
  assert.equal(Object.isFrozen(created.value.entries[SOURCE_A]), true);
  assert.equal(Object.isFrozen(input), false);

  const persisted = JSON.parse(JSON.stringify(created.value));
  const parsed = parseLearningMigrationReceiptState(persisted);
  assert.equal(parsed.ok, true);
  persisted.entries[SOURCE_A].phase = 'indexed';
  assert.equal(parsed.value.entries[SOURCE_A].phase, 'planned');
  assert.equal(Object.isFrozen(parsed.value.entries[SOURCE_A]), true);
});

test('strict schema rejects malformed hashes, duplicate IDs, extra data, and invalid types', () => {
  const validEntry = {
    sourceId: SOURCE_A,
    pageContentHash: HASH_B,
    planningHash: HASH_C,
  };
  assert.equal(createLearningMigrationReceiptState({
    projectHash: HASH_A.toUpperCase(),
    sourceSnapshotHash: HASH_B,
    entries: [],
  }).error, 'invalid_input');
  assert.equal(createLearningMigrationReceiptState({
    projectHash: HASH_A,
    sourceSnapshotHash: HASH_B,
    entries: [validEntry, { ...validEntry }],
  }).error, 'duplicate_source_id');
  assert.equal(createLearningMigrationReceiptState({
    projectHash: HASH_A,
    sourceSnapshotHash: HASH_B,
    entries: [{ ...validEntry, title: 'must not be retained' }],
  }).error, 'invalid_input');
  assert.equal(createLearningMigrationReceiptState({
    projectHash: HASH_A,
    sourceSnapshotHash: HASH_B,
    entries: 'not an array',
  }).error, 'invalid_input');
  assert.equal(createLearningMigrationReceiptState({
    projectHash: HASH_A,
    sourceSnapshotHash: HASH_B,
    entries: [null],
  }).error, 'invalid_input');
  assert.equal(createLearningMigrationReceiptState({
    projectHash: HASH_A,
    sourceSnapshotHash: HASH_B,
    entries: [],
    credentials: 'must not be retained',
  }).error, 'invalid_input');

  const state = makeState();
  assert.equal(parseLearningMigrationReceiptState({ ...state, extra: 'value' }).error, 'invalid_state');
  assert.equal(parseLearningMigrationReceiptState({
    ...state,
    entries: {
      [SOURCE_A]: { ...state.entries[SOURCE_A], body: 'must not be retained' },
    },
  }).error, 'invalid_state');
  assert.equal(parseLearningMigrationReceiptState({
    ...state,
    entries: { ...state.entries, invalid: state.entries[SOURCE_A] },
    entryCount: 2,
  }).error, 'invalid_state');
  assert.equal(
    advanceLearningMigrationReceiptEntry(state, 0, SOURCE_A, 'not-a-phase').error,
    'invalid_input',
  );
});

test('entry limit is enforced before entries are copied', () => {
  const tooMany = Array(MAX_LEARNING_MIGRATION_RECEIPT_ENTRIES + 1).fill({});
  const result = createLearningMigrationReceiptState({
    projectHash: HASH_A,
    sourceSnapshotHash: HASH_B,
    entries: tooMany,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'too_many_entries');
});
