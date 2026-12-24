import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { getSearchTagFilterState, setSearchTagFilter } = await jiti.import('../lib/sidebar-decorations-store.ts');
const { invalidateEnhancementPreferencesCache } = await jiti.import('../lib/enhancement-preferences-store.ts');

function makeWindow(initial = {}) {
  const store = new Map(Object.entries(initial));
  const events = [];
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  return {
    events,
    store,
    win: {
      localStorage,
      dispatchEvent: (e) => events.push(e.type),
      addEventListener() {},
      removeEventListener() {},
    },
  };
}

test('native tag store reads local tag snapshot and toggles selection without window globals', () => {
  const previousWin = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const { win, events } = makeWindow({
    'pi-enh-session-tags-definitions-v1': JSON.stringify([{ id: 'a', name: '<标签>', color: '#38bdf8' }]),
    'pi-enh-session-tags-mapping-v1': JSON.stringify({ one: ['a'] }),
  });
  globalThis.window = win;
  globalThis.localStorage = win.localStorage;
  invalidateEnhancementPreferencesCache();
  try {
    const s = getSearchTagFilterState();
    assert.equal(s.enabled, true);
    assert.equal(s.activeTagId, 'all');
    assert.equal(s.tags.length, 1);
    assert.equal(s.tags[0].name, '<标签>');
    assert.deepEqual(s.mappings.one, ['a']);
    setSearchTagFilter('a');
    assert.equal(getSearchTagFilterState().activeTagId, 'a');
    assert.ok(events.includes('pi:session-tag-filter-change'));
    setSearchTagFilter('a');
    assert.equal(getSearchTagFilterState().activeTagId, 'all');
  } finally {
    invalidateEnhancementPreferencesCache();
    if (previousWin === undefined) delete globalThis.window;
    else globalThis.window = previousWin;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});

test('disabled session-tags plugin remains disabled without inventing state', () => {
  const previousWin = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const { win } = makeWindow({
    'pi-enh-settings-v1': JSON.stringify({ schemaVersion: 1, modules: {}, features: { 'session-tags': { enabled: false } }, settings: {} }),
    'pi-enh-session-tags-definitions-v1': JSON.stringify([{ id: 'a', name: 'x', color: '#abc' }]),
  });
  globalThis.window = win;
  globalThis.localStorage = win.localStorage;
  invalidateEnhancementPreferencesCache();
  try {
    assert.deepEqual(getSearchTagFilterState(), { enabled: false, activeTagId: 'all', tags: [], mappings: {} });
  } finally {
    invalidateEnhancementPreferencesCache();
    if (previousWin === undefined) delete globalThis.window;
    else globalThis.window = previousWin;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});

test('a snapshot does not change when the returned tag objects and mappings are mutated', () => {
  const previousWin = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const { win } = makeWindow({
    'pi-enh-session-tags-definitions-v1': JSON.stringify([{ id: 'a', name: 'before', color: '#38bdf8' }]),
    'pi-enh-session-tags-mapping-v1': JSON.stringify({ one: ['a'] }),
  });
  globalThis.window = win;
  globalThis.localStorage = win.localStorage;
  invalidateEnhancementPreferencesCache();
  try {
    const snapshot = getSearchTagFilterState();
    snapshot.tags[0].name = 'after';
    snapshot.mappings.one.push('b');
    const fresh = getSearchTagFilterState();
    assert.equal(fresh.tags[0].name, 'before');
    assert.deepEqual(fresh.mappings.one, ['a']);
  } finally {
    invalidateEnhancementPreferencesCache();
    if (previousWin === undefined) delete globalThis.window;
    else globalThis.window = previousWin;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});
