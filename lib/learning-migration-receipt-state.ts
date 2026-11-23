export const LEARNING_MIGRATION_RECEIPT_VERSION = 1 as const;
export const MAX_LEARNING_MIGRATION_RECEIPT_ENTRIES = 10_000;

export type LearningMigrationReceiptPhase =
  | 'planned'
  | 'written'
  | 'indexed'
  | 'needs_review';

export type LearningMigrationReceiptEntry = Readonly<{
  pageContentHash: string;
  planningHash: string;
  phase: LearningMigrationReceiptPhase;
}>;

export type LearningMigrationReceiptState = Readonly<{
  version: typeof LEARNING_MIGRATION_RECEIPT_VERSION;
  revision: number;
  projectHash: string;
  sourceSnapshotHash: string;
  entryCount: number;
  entries: Readonly<Record<string, LearningMigrationReceiptEntry>>;
}>;

export type LearningMigrationReceiptError =
  | 'invalid_input'
  | 'invalid_state'
  | 'too_many_entries'
  | 'duplicate_source_id'
  | 'revision_conflict'
  | 'entry_not_found'
  | 'invalid_transition'
  | 'revision_exhausted';

export type LearningMigrationReceiptResult =
  | Readonly<{ ok: true; value: LearningMigrationReceiptState }>
  | Readonly<{ ok: false; error: LearningMigrationReceiptError }>;

export type LearningMigrationReceiptTransitionResult =
  | Readonly<{
      ok: true;
      value: LearningMigrationReceiptState;
      changed: boolean;
    }>
  | Readonly<{ ok: false; error: LearningMigrationReceiptError }>;

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const SOURCE_ID_PATTERN = /^[0-9a-f]{24}$/;
const PHASES = new Set<LearningMigrationReceiptPhase>([
  'planned',
  'written',
  'indexed',
  'needs_review',
]);
const PROGRESS_PHASES: readonly LearningMigrationReceiptPhase[] = [
  'planned',
  'written',
  'indexed',
];

function invalid(
  error: LearningMigrationReceiptError,
): Readonly<{ ok: false; error: LearningMigrationReceiptError }> {
  return { ok: false, error };
}

function hasExactDataFields(
  value: unknown,
  expectedFields: readonly string[],
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;

  const keys = Reflect.ownKeys(value);
  if (keys.length !== expectedFields.length) return false;
  for (const field of expectedFields) {
    if (!Object.hasOwn(value, field)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      return false;
    }
  }
  return true;
}

function isDensePlainArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return false;
  }

  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== value.length + 1 || !ownKeys.includes('length')) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      return false;
    }
  }
  return true;
}

function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH_PATTERN.test(value);
}

function isPhase(value: unknown): value is LearningMigrationReceiptPhase {
  return typeof value === 'string' && PHASES.has(value as LearningMigrationReceiptPhase);
}

function freezeState(
  revision: number,
  projectHash: string,
  sourceSnapshotHash: string,
  entries: Record<string, LearningMigrationReceiptEntry>,
): LearningMigrationReceiptState {
  Object.freeze(entries);
  return Object.freeze({
    version: LEARNING_MIGRATION_RECEIPT_VERSION,
    revision,
    projectHash,
    sourceSnapshotHash,
    entryCount: Object.keys(entries).length,
    entries,
  });
}

function readEntry(value: unknown): LearningMigrationReceiptEntry | null {
  if (!hasExactDataFields(value, ['pageContentHash', 'planningHash', 'phase'])) {
    return null;
  }
  if (!isHash(value.pageContentHash) || !isHash(value.planningHash)) return null;
  if (!isPhase(value.phase)) return null;

  return Object.freeze({
    pageContentHash: value.pageContentHash,
    planningHash: value.planningHash,
    phase: value.phase,
  });
}

/** Creates a version 1 receipt with every supplied source initially planned. */
export function createLearningMigrationReceiptState(
  input: unknown,
): LearningMigrationReceiptResult {
  if (!hasExactDataFields(input, ['projectHash', 'sourceSnapshotHash', 'entries'])) {
    return invalid('invalid_input');
  }
  if (!isHash(input.projectHash) || !isHash(input.sourceSnapshotHash)) {
    return invalid('invalid_input');
  }
  if (!isDensePlainArray(input.entries)) return invalid('invalid_input');
  if (input.entries.length > MAX_LEARNING_MIGRATION_RECEIPT_ENTRIES) {
    return invalid('too_many_entries');
  }

  const entries: Record<string, LearningMigrationReceiptEntry> = {};
  for (const rawEntry of input.entries) {
    if (!hasExactDataFields(rawEntry, ['sourceId', 'pageContentHash', 'planningHash'])) {
      return invalid('invalid_input');
    }
    if (
      typeof rawEntry.sourceId !== 'string' ||
      !SOURCE_ID_PATTERN.test(rawEntry.sourceId) ||
      !isHash(rawEntry.pageContentHash) ||
      !isHash(rawEntry.planningHash)
    ) {
      return invalid('invalid_input');
    }
    if (Object.hasOwn(entries, rawEntry.sourceId)) return invalid('duplicate_source_id');

    entries[rawEntry.sourceId] = Object.freeze({
      pageContentHash: rawEntry.pageContentHash,
      planningHash: rawEntry.planningHash,
      phase: 'planned',
    });
  }

  return {
    ok: true,
    value: freezeState(0, input.projectHash, input.sourceSnapshotHash, entries),
  };
}

/** Validates persisted data and returns an independent, deeply frozen copy. */
export function parseLearningMigrationReceiptState(
  value: unknown,
): LearningMigrationReceiptResult {
  if (
    !hasExactDataFields(value, [
      'version',
      'revision',
      'projectHash',
      'sourceSnapshotHash',
      'entryCount',
      'entries',
    ]) ||
    value.version !== LEARNING_MIGRATION_RECEIPT_VERSION ||
    !Number.isSafeInteger(value.revision) ||
    (value.revision as number) < 0 ||
    !isHash(value.projectHash) ||
    !isHash(value.sourceSnapshotHash) ||
    !Number.isSafeInteger(value.entryCount) ||
    (value.entryCount as number) < 0 ||
    (value.entryCount as number) > MAX_LEARNING_MIGRATION_RECEIPT_ENTRIES
  ) {
    return invalid('invalid_state');
  }

  const rawEntries = value.entries;
  if (
    typeof rawEntries !== 'object' ||
    rawEntries === null ||
    Array.isArray(rawEntries)
  ) {
    return invalid('invalid_state');
  }
  const prototype = Object.getPrototypeOf(rawEntries);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalid('invalid_state');
  }
  const sourceIds = Reflect.ownKeys(rawEntries);
  if (sourceIds.length > MAX_LEARNING_MIGRATION_RECEIPT_ENTRIES) {
    return invalid('too_many_entries');
  }
  if (sourceIds.length !== value.entryCount) return invalid('invalid_state');

  const entries: Record<string, LearningMigrationReceiptEntry> = {};
  for (const sourceId of sourceIds) {
    if (typeof sourceId !== 'string' || !SOURCE_ID_PATTERN.test(sourceId)) {
      return invalid('invalid_state');
    }
    const descriptor = Object.getOwnPropertyDescriptor(rawEntries, sourceId);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      return invalid('invalid_state');
    }
    const entry = readEntry(descriptor.value);
    if (!entry) return invalid('invalid_state');
    entries[sourceId] = entry;
  }

  return {
    ok: true,
    value: freezeState(
      value.revision as number,
      value.projectHash,
      value.sourceSnapshotHash,
      entries,
    ),
  };
}

/** Advances one entry with optimistic concurrency control and immutable output. */
export function advanceLearningMigrationReceiptEntry(
  state: unknown,
  expectedRevision: number,
  sourceId: string,
  phase: LearningMigrationReceiptPhase,
): LearningMigrationReceiptTransitionResult {
  const parsed = parseLearningMigrationReceiptState(state);
  if (!parsed.ok) return invalid(parsed.error);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !isPhase(phase)) {
    return invalid('invalid_input');
  }
  if (expectedRevision !== parsed.value.revision) return invalid('revision_conflict');
  if (typeof sourceId !== 'string' || !SOURCE_ID_PATTERN.test(sourceId)) {
    return invalid('invalid_input');
  }

  const currentEntry = parsed.value.entries[sourceId];
  if (!currentEntry) return invalid('entry_not_found');
  if (currentEntry.phase === phase) {
    return { ok: true, value: parsed.value, changed: false };
  }
  if (currentEntry.phase === 'needs_review') return invalid('invalid_transition');

  const isReviewTransition = phase === 'needs_review';
  const currentIndex = PROGRESS_PHASES.indexOf(currentEntry.phase);
  const nextIndex = PROGRESS_PHASES.indexOf(phase);
  if (!isReviewTransition && nextIndex !== currentIndex + 1) {
    return invalid('invalid_transition');
  }
  if (parsed.value.revision === Number.MAX_SAFE_INTEGER) {
    return invalid('revision_exhausted');
  }

  const entries: Record<string, LearningMigrationReceiptEntry> = {};
  for (const [id, entry] of Object.entries(parsed.value.entries)) {
    entries[id] = id === sourceId
      ? Object.freeze({ ...entry, phase })
      : entry;
  }

  return {
    ok: true,
    value: freezeState(
      parsed.value.revision + 1,
      parsed.value.projectHash,
      parsed.value.sourceSnapshotHash,
      entries,
    ),
    changed: true,
  };
}
