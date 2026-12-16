'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { syncSessionTagsNative, registerSidebarBridgeHandle } = jiti(path.join(__dirname, '../../lib/sidebar-decorations-store.ts'));
const storeSource = fs.readFileSync(path.join(__dirname, '../../lib/sidebar-decorations-store.ts'), 'utf8');

test('legacy tag DOM row mutators are retired from native decorations store', () => {
  assert.doesNotMatch(storeSource, /function\s+(?:syncSessionTagsRow|removeSessionTagsRowAll|syncSessionOdooAddonsLayout)\s*\(/);
  assert.match(storeSource, /event\.key === null \|\|[\s\S]*?event\.key === SESSION_TAGS_STORAGE_KEY \|\|[\s\S]*?event\.key === SESSION_TAG_MAPPING_STORAGE_KEY/);
});

test('syncSessionTagsNative notifies registered native sidebar handles and dispatches tag filter event', () => {
  let rerenders = 0;
  const dispatched = [];
  const prevWin = globalThis.window;
  globalThis.window = {
    dispatchEvent: (ev) => dispatched.push(ev.type),
  };
  const unregister = registerSidebarBridgeHandle({
    refreshSessions() {},
    getRawSessions: () => [],
    rerenderSessions: () => { rerenders++; },
    notifySessionDeleted() {},
    setUnreadSession() {},
    isSessionUnread: () => false,
  });
  try {
    syncSessionTagsNative();
    assert.equal(rerenders, 1);
    assert.deepEqual(dispatched, ['pi:session-tag-filter-change']);
  } finally {
    unregister();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});
