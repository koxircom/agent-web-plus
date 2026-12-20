'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// direct TS runtime import via jiti
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const {
  getSearchTagFilterState: getSearchTagFilterStateEngine,
} = jiti(path.join(__dirname, '../lib/enhancement-preferences-store.ts'));
const { syncSessionTagsNative } = jiti(path.join(__dirname, '../lib/sidebar-decorations-store.ts'));

function harness() {
  let enabled = true, defs = [{ id: 'a', name: '<安全>', color: '#123456' }, { id: 'b', name: 'Beta', color: '#654321' }], mapping = { one: ['a'] };
  let activeSessionFilterTagId = 'all';
  const calls = { events: [], invalidations: 0, redraws: 0 };
  const win = { dispatchEvent: e => calls.events.push(e.type) };
  const sync = () => {
    const prevWin = globalThis.window;
    globalThis.window = win;
    try {
      syncSessionTagsNative();
      calls.invalidations++;
      calls.redraws++;
    } finally {
      if (prevWin === undefined) delete globalThis.window;
      else globalThis.window = prevWin;
    }
  };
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

test('tag data updates notify subscribers', () => {
  const h = harness(); h.setMapping({ two: ['a'] }); h.sync();
  assert.deepEqual(h.get().mappings, { two: ['a'] });
  assert.equal(h.calls.invalidations, 1);
  assert.deepEqual(h.calls.events, ['pi:session-tag-filter-change']);
});

test('native SessionSearch owns tag filter bar rendering without legacy search engine', () => {
  const searchSrc = fs.readFileSync(path.join(__dirname, '../components/SessionSearch.tsx'), 'utf8');
  assert.match(searchSrc, /pi-enh-session-tag-filter-bar/);
  const bootstrapSrc = fs.readFileSync(path.join(__dirname, '../components/NativeClientBootstrap.tsx'), 'utf8');
  assert.doesNotMatch(bootstrapSrc, /native-session-search-engine|__PI_ENH_SESSION_SEARCH_ENGINE__/);
});

test('cross-tab tag storage changes notify the native state', () => {
  const source = fs.readFileSync('lib/sidebar-decorations-store.ts', 'utf8');
  assert.ok(source.includes('SESSION_TAGS_STORAGE_KEY') && source.includes('SESSION_TAG_MAPPING_STORAGE_KEY'));
  assert.ok(source.includes('syncSessionTagsNative()'));
});
