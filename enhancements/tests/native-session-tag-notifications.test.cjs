'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { syncSessionTagsWith } = jiti(path.join(__dirname, '../../lib/enhancements-runtime/registry-and-sidebar.ts'));
const runtimeSource = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/registry-and-sidebar.ts'), 'utf8');

function fixture(bridgeReady = true) {
  let rerenders = 0;
  let refreshes = 0;
  let invalidations = 0;
  const dispatched = [];
  const win = {
    Event: class Event { constructor(type) { this.type = type; } },
    dispatchEvent: (ev) => dispatched.push(ev.type),
  };
  const prevEvent = globalThis.Event;
  const setBridge = () => {
    win.__PI_ENH_RERENDER_SESSIONS__ = () => { rerenders++; };
  };
  if (bridgeReady) setBridge();
  const sync = () => {
    globalThis.Event = win.Event;
    try {
      syncSessionTagsWith({
        win,
        invalidateSearchCache: () => { invalidations++; },
        requestSessionListRefresh: (loading, force) => {
          assert.equal(loading, false);
          assert.equal(force, true);
          refreshes++;
        },
      });
    } finally {
      globalThis.Event = prevEvent;
    }
  };
  return {
    sync,
    setBridge,
    fireStorage: (key) => {
      if (key === null || key === 'pi-enh-session-tags-v1' || key === 'pi-enh-session-tag-mappings-v1') sync();
    },
    stats: () => ({ rerenders, refreshes, invalidations, dispatched }),
  };
}

test('legacy tag DOM row mutators are retired from native registry runtime', () => {
  assert.doesNotMatch(runtimeSource, /function\s+(?:syncSessionTagsRow|removeSessionTagsRowAll|syncSessionOdooAddonsLayout)\s*\(/);
  assert.match(runtimeSource, /if \(event\.key === null \|\| event\.key === SESSION_TAGS_STORAGE_KEY \|\| event\.key === SESSION_TAG_MAPPING_STORAGE_KEY\)/);
});

test('syncSessionTags notifies native sidebar without remote catalogue refresh when bridge is ready', () => {
  const f = fixture(true);
  f.sync();
  const s = f.stats();
  assert.equal(s.rerenders, 1);
  assert.equal(s.refreshes, 0);
  assert.equal(s.invalidations, 1);
  assert.deepEqual(s.dispatched, ['pi:session-tag-filter-change']);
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
