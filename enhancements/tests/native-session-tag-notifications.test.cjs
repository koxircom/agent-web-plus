'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../modules/02-plugin-registry-and-settings-schema.js'), 'utf8');
const start = source.indexOf('  function syncSessionTags()');
const end = source.indexOf('\n  let activeSessionTagsPopover', start);
assert.ok(start >= 0 && end > start, 'syncSessionTags must exist in module 02');
const section = source.slice(start, end);

function fixture(bridgeReady = true) {
  let rerenders = 0;
  let refreshes = 0;
  let invalidations = 0;
  const dispatched = [];
  const listeners = new Map();
  const context = {
    Event: class Event { constructor(type) { this.type = type; } },
    SESSION_TAGS_STORAGE_KEY: 'pi-enh-session-tags-v1',
    SESSION_TAG_MAPPING_STORAGE_KEY: 'pi-enh-session-tag-mappings-v1',
    window: {
      dispatchEvent: (ev) => dispatched.push(ev.type),
    },
    invalidateSearchCache: () => { invalidations++; },
    requestSessionListRefresh: (loading, force) => {
      assert.equal(loading, false);
      assert.equal(force, true);
      refreshes++;
    },
    addManagedListener: (_target, type, fn) => { listeners.set(type, fn); },
  };
  const setBridge = () => {
    context.window.__PI_ENH_RERENDER_SESSIONS__ = () => { rerenders++; };
  };
  if (bridgeReady) setBridge();
  vm.createContext(context);
  vm.runInContext(section + '\nthis.sync = syncSessionTags;', context);
  return {
    sync: context.sync,
    setBridge,
    fireStorage: (key) => listeners.get('storage')?.({ key }),
    stats: () => ({ rerenders, refreshes, invalidations, dispatched }),
  };
}

test('legacy tag DOM row mutators are retired from module 02', () => {
  assert.doesNotMatch(source, /function\s+(?:syncSessionTagsRow|removeSessionTagsRowAll|syncSessionOdooAddonsLayout)\s*\(/);
});

test('syncSessionTags notifies native sidebar without remote catalogue refresh when bridge is ready', () => {
  const f = fixture(true);
  f.sync();
  const s = f.stats();
  assert.equal(s.rerenders, 1);
  assert.equal(s.refreshes, 0);
  assert.equal(s.invalidations, 1);
  assert.deepEqual(s.dispatched, ['pi:session-tag-filter-change', 'pi-enh-session-tags-change']);
});

test('syncSessionTags falls back to requestSessionListRefresh when native bridge is unavailable', () => {
  const f = fixture(false);
  f.sync();
  assert.equal(f.stats().rerenders, 0);
  assert.equal(f.stats().refreshes, 1);
  f.setBridge();
  f.sync();
  assert.equal(f.stats().rerenders, 1);
  assert.equal(f.stats().refreshes, 1);
});

test('cross-tab storage changes on tag keys trigger native sidebar sync while unrelated keys do not', () => {
  const f = fixture(true);
  f.fireStorage('unrelated-key');
  assert.equal(f.stats().rerenders, 0);
  f.fireStorage('pi-enh-session-tags-v1');
  assert.equal(f.stats().rerenders, 1);
  f.fireStorage('pi-enh-session-tag-mappings-v1');
  assert.equal(f.stats().rerenders, 2);
});
