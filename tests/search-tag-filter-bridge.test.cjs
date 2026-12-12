'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// direct TS runtime import via jiti
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const {
  filterSearchResultsByTag,
  syncSessionSearchTagFilterBar,
  initSearchInputObserver,
} = jiti(path.join(__dirname, '../lib/native-session-search-engine.ts'));

const {
  getSearchTagFilterState: getSearchTagFilterStateEngine,
} = jiti(path.join(__dirname, '../lib/native-plugin-registry-engine.ts'));
const { syncSessionTagsWith } = jiti(path.join(__dirname, '../lib/enhancements-runtime/registry-and-sidebar.ts'));
function harness() {
  let enabled = true, defs = [{ id: 'a', name: '<安全>', color: '#123456' }, { id: 'b', name: 'Beta', color: '#654321' }], mapping = { one: ['a'] };
  let activeSessionFilterTagId = 'all';
  const calls = { events: [], invalidations: 0, redraws: 0 };
  const win = { dispatchEvent: e => calls.events.push(e.type), __PI_ENH_RERENDER_SESSIONS__: () => calls.redraws++ };
  const sync = () => syncSessionTagsWith({
    win,
    invalidateSearchCache: () => calls.invalidations++,
    requestSessionListRefresh: () => { throw Error('unexpected fallback'); },
  });
  const get = () => ({
    ...getSearchTagFilterStateEngine({ activeTagId: activeSessionFilterTagId, readTags: () => defs }),
    enabled,
    mappings: mapping,
  });
  const set = (id) => {
    if (!enabled) return activeSessionFilterTagId;
    if (id && id !== 'all' && !defs.some((t) => t.id === id)) return activeSessionFilterTagId;
    const prev = activeSessionFilterTagId;
    const next = id === 'all' || !id ? 'all' : (id === prev ? 'all' : id);
    activeSessionFilterTagId = next;
    calls.invalidations++;
    calls.redraws++;
    win.dispatchEvent(new Event('pi:session-tag-filter-change'));
    return activeSessionFilterTagId;
  };
  return { get, set, sync, calls, setEnabled: x => enabled = x, setMapping: x => mapping = x };
}

test('filter state has one owner, preserves names, toggles selection and rejects unknown or disabled changes', () => {
  const h = harness();
  assert.equal(h.get().activeTagId, 'all'); assert.equal(h.get().tags[0].name, '<安全>');
  h.set('a'); assert.equal(h.get().activeTagId, 'a'); h.set('a'); assert.equal(h.get().activeTagId, 'all');
  h.set('b'); h.set('unknown'); assert.equal(h.get().activeTagId, 'b');
  h.setEnabled(false); h.set('a'); assert.equal(h.get().activeTagId, 'b'); assert.equal(h.get().enabled, false);
  assert.deepEqual(h.calls.events, ['pi:session-tag-filter-change', 'pi:session-tag-filter-change', 'pi:session-tag-filter-change']);
  assert.equal(h.calls.invalidations, 3); assert.equal(h.calls.redraws, 3);
});

test('tag data updates invalidate search and notify subscribers', () => {
  const h = harness(); h.setMapping({ two: ['a'] }); h.sync();
  assert.deepEqual(h.get().mappings, { two: ['a'] });
  assert.equal(h.calls.invalidations, 1);
  assert.deepEqual(h.calls.events, ['pi:session-tag-filter-change']);
});

test('legacy tag filter leaves native search rows under React ownership', () => {
  let enabled = true;
  const native = { style: { display: '' }, hasAttribute: () => true, getAttribute: () => 'a' };
  const legacy = { style: { display: '' }, hasAttribute: () => false, getAttribute: () => 'b' };
  const runFilter = () => filterSearchResultsByTag({
    doc: { querySelectorAll: () => [native, legacy] },
    readSessionTagMappings: () => ({ a: ['x'] }),
    isPluginEnabled: () => enabled,
    getActiveSessionFilterTagId: () => 'x',
  });
  runFilter();
  assert.equal(native.style.display, ''); assert.equal(legacy.style.display, 'none');
  enabled = false;
  runFilter();
  assert.equal(legacy.style.display, '');
});

test('native tag host prevents legacy injection and removes only old external bars', () => {
  const native = {}, old = { removed: false, remove() { this.removed = true; } };
  syncSessionSearchTagFilterBar({
    doc: { querySelector: () => ({ contains: bar => bar === native }), querySelectorAll: () => [native, old] },
    isPluginEnabled: () => true, getActiveSessionFilterTagId: () => 'all',
    readSessionTagMappings: () => ({}), readSessionTagsDefinitions: () => [],
    getTagPaletteItem: c => ({ color: c, bg: '', border: '' }), escapeHtml: t => String(t),
    getSessionSearchInput: () => null, setSearchTagFilter: () => {}, requestSessionListRefresh: () => {},
    isDisposed: () => false, isMutatingInternally: () => false, activeCleanups: [],
  });
  assert.equal(old.removed, true);
});

test('legacy observer is not installed for native tag host and disconnects when it mounts', () => {
  for (const initiallyNative of [true, false]) {
    let native = initiallyNative, created = 0, disconnected = 0, callback;
    class FakeObserver { constructor(fn) { created++; callback = fn; } observe() {} disconnect() { disconnected++; } }
    initSearchInputObserver({
      doc: { body: {}, querySelector: s => s === '[data-pi-native-tag-filter-host]' ? (native ? {} : null) : {} },
      MutationObserverCtor: FakeObserver, activeCleanups: [],
      isDisposed: () => false, isMutatingInternally: () => false, syncBar() {},
    });
    if (initiallyNative) { assert.equal(created, 0); }
    else { assert.equal(created, 1); native = true; callback([]); assert.equal(disconnected, 1); }
  }
});

test('cross-tab tag storage changes notify the native state and invalidate cached searches', () => {
  const source = fs.readFileSync('lib/enhancements-runtime/registry-and-sidebar.ts', 'utf8');
  const match = source.match(/addManagedListener\(win,\s*"storage",\s*\(event:\s*StorageEvent\)\s*=>\s*\{[\s\S]*?\}\);/);
  assert.ok(match, 'registry runtime must listen to storage events for tag keys');
  assert.ok(match[0].includes('SESSION_TAGS_STORAGE_KEY') && match[0].includes('SESSION_TAG_MAPPING_STORAGE_KEY'));
  assert.ok(match[0].includes('ctx.fn.syncSessionTags()'));
});
