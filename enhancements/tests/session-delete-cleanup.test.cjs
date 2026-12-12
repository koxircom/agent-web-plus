const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const createJiti = require('jiti');

const jiti = createJiti(__filename, { interopDefault: true });
const { createRegistryHelpersController } = jiti(path.join(__dirname, '../../lib/native-registry-helpers-engine.ts'));

const source = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/registry-and-sidebar.ts'), 'utf8');
assert.ok(source.includes('ctx.fn.cleanupDeletedSessionEverywhere = (sessionId) => getRegHelpersCtrl()?.cleanupDeletedSessionEverywhere?.(sessionId);'), 'module 02 must delegate cleanupDeletedSessionEverywhere');

test('cleanupDeletedSessionEverywhere only invokes archive cleanup for Pi sessions', async () => {
  const calls = { pi: [], codex: [], errors: [], clearedTags: [] };
  const makeCtrl = (bucket) =>
    createRegistryHelpersController({
      window: { __PI_ENH_PINNED_MANIFEST__: [] },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      consoleWarn() {},
      consoleError: (...args) => calls.errors.push(args.map(String).join(' ')),
      isDisposed: () => false,
      isPluginEnabled: () => true,
      getPluginSetting: () => 1,
      setPluginSetting() {},
      getBaseFetch: () => async () => ({ ok: true }),
      getSidebarMetadataEngine: () => ({ clearSessionTags: (id) => { calls.clearedTags.push(id); return true; } }),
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
      durableStateRevisionKey: 'pi-enh-durable-rev',
      sessionTagsStorageKey: 'pi-enh-tags',
      sessionTagMappingStorageKey: 'pi-enh-tag-map',
      sessionTagsRevisionKey: 'pi-enh-tags-rev',
      pinnedSessionStorageKey: 'pin',
      archivedSessionStorageKey: 'arc',
      archivedRevisionStorageKey: 'arc-rev',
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
    });

  makeCtrl(calls.pi).cleanupDeletedSessionEverywhere('session-1', async (id) => {
    calls.pi.push(id);
    return { ok: false, error: 'archive-fail' };
  });
  makeCtrl(calls.codex).cleanupDeletedSessionEverywhere('codex:thread-1', async (id) => {
    calls.codex.push(id);
    return { ok: false, error: 'should-not-run' };
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.pi, ['session-1']);
  assert.deepEqual(calls.codex, []);
  assert.ok(calls.errors.some((e) => e.includes('archive-fail')));
});
