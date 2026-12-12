const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const createJiti = require('jiti');

const jiti = createJiti(__filename, { interopDefault: true });
const { createRegistryHelpersController } = jiti(path.join(__dirname, '../../lib/native-registry-helpers-engine.ts'));

const source = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/registry-and-sidebar.ts'), 'utf8');
assert.ok(source.includes('syncManifestSessionColors') && source.includes('persistDecorationsToServer'), 'registry runtime must delegate durable decoration sync');

function harness({ revision = 12, localRevision = 12, valid = true } = {}) {
  const calls = { fetch: 0, applied: [], saved: [], backups: 0 };
  const initial = { ok: true, storageVersion: 1, revision, state: { preferences: {}, sessionTagsDefinitions: [], sessionTagMappings: {} } };
  const window = { __PI_ENH_NATIVE_STATE_API__: true, __PI_ENH_INITIAL_DURABLE_STATE__: initial, dispatchEvent() {} };
  const ctrl = createRegistryHelpersController({
    window,
    localStorage: { getItem: (k) => (k === 'pi-enh-durable-state-rev' ? String(localRevision) : null), setItem() {}, removeItem() {} },
    consoleWarn() {},
    consoleError() {},
    isDisposed: () => false,
    isPluginEnabled: () => true,
    getPluginSetting: () => 1,
    setPluginSetting() {},
    getBaseFetch: () => async () => { calls.fetch++; return { ok: true, status: 200, json: async () => initial }; },
    getSidebarMetadataEngine: () => null,
    getArchiveIdbEngine: () => null,
    getArchiveStateEngine: () => null,
    getSidebarGroupsEngine: () => null,
    getPendingDecorationOperations: () => [],
    getPendingPersistDecorationsTimer: () => null,
    setPendingPersistDecorationsTimer() {},
    getPendingPersistDecorationsResolvers: () => [],
    getPendingDeletedSessionIds: () => new Set(),
    getConfirmedDeletedSessionIds: () => new Map(),
    getPendingModelMetadataQueue: () => [],
    getSessionModelControllers: () => new Map(),
    publishSessionModelMetadata() {},
    sessionColorIds: new Set(),
    enhancementSettingsStorageKey: 'pi-enh-settings-v1',
    hasStoredEnhancementConfigInitially: () => false,
    sessionColorStorageKey: 'pi-enh-colors',
    sessionColorsRevisionKey: 'pi-enh-colors-rev',
    decorationOpPrefix: 'pi-enh-dec-op:',
    durableStateRevisionKey: 'pi-enh-durable-state-rev',
    sessionTagsStorageKey: 'pi-enh-tags',
    sessionTagMappingStorageKey: 'pi-enh-tag-map',
    sessionTagsRevisionKey: 'pi-enh-tags-rev',
    pinnedSessionStorageKey: 'pi-enh-pinned',
    archivedSessionStorageKey: 'pi-enh-archived',
    archivedRevisionStorageKey: 'pi-enh-archived-rev',
    sessionPinnedHeaderHeight: 28,
    sessionRecentsHeaderHeight: 34,
    sessionNormalItemHeight: 54,
    knownSessionsMap: new Map(),
    knownSessionTitles: new Map(),
    sessionMemoryCache: new Map(),
    persistentSessionEpochs: new Map(),
    activeCleanups: [],
    invalidatePersistentSession() {},
    markSessionRunning() {},
    readUnreadSessionIds: () => new Set(),
    writeUnreadSessionIds() {},
    syncSessionTags() {},
    closeSessionTagsPopover() {},
    getActiveSessionTagsTriggerItem: () => null,
    setActiveSessionTagsTriggerItem() {},
    requestSessionListRefresh() {},
    reconcileUnreadSessions() {},
    getRecentlyRestoredArchivedIds: () => new Set(),
    markSessionAsRecentlyArchived() {},
    unmarkSessionAsRecentlyArchived() {},
    markSessionAsRecentlyRestored() {},
    unmarkSessionAsRecentlyRestored() {},
    isSessionRecentlyArchived: () => false,
    computeSessionTitle: (s) => s?.id || '',
    getLocalArchivedRevision: () => 0,
    setLocalArchivedRevision() {},
    getHasPendingArchivedPush: () => false,
    setHasPendingArchivedPush() {},
    getLatestKnownSessionGroups: () => [],
    setLatestKnownSessionGroups() {},
    getActiveSessionFilterTagId: () => 'all',
    scheduleImmediateSidebarRowsSync() {},
    isValidDurablePostResponseOverride: () => valid,
    saveSessionTagsBackupSnapshotIfNeeded: () => { calls.backups++; return { needed: false, ok: true }; },
    applyDurableStateToLocalOverride: (state) => calls.applied.push(state),
    setLocalDurableStateRevisionOverride: (rev) => calls.saved.push(rev),
  });
  return { c: { sync: ctrl.syncDurableState, window }, calls, initial };
}

test('bootstrap snapshot shares the existing single flight and is consumed once without a fetch', async () => {
  const { c, calls, initial } = harness();
  await Promise.all([c.sync(), c.sync()]);
  assert.equal(calls.fetch, 0);
  assert.equal(calls.applied.length, 1);
  assert.equal(calls.applied[0], initial.state);
  assert.equal('__PI_ENH_INITIAL_DURABLE_STATE__' in c.window, false);
  await c.sync();
  assert.equal(calls.fetch, 1);
});

test('bootstrap obeys the existing revision and validity gates, while force reads fresh state', async () => {
  for (const config of [{ revision: 10, localRevision: 11 }, { valid: false }]) {
    const { c, calls } = harness(config);
    await c.sync();
    assert.equal(calls.applied.length, 0);
  }
  const { c, calls } = harness();
  await c.sync(true);
  assert.equal(calls.fetch, 1);
  assert.equal(calls.applied.length, 1);
  assert.equal('__PI_ENH_INITIAL_DURABLE_STATE__' in c.window, false);
});
