'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { createSearchCacheHandlers } = jiti(
  path.join(__dirname, '../lib/native-session-search-engine.ts')
);

const rows = ['a', 'b'].map(id => ({ session: { id, name: 'other', firstMessage: '' }, before: '', match: 'needle', after: '' }));
function harness(fetcher) {
  let enabled = true, tag = 'first', mapping = { a: ['first'], b: ['second'] };
  const handlers = createSearchCacheHandlers();
  const deps = {
    getRealFetch: () => fetcher,
    getActiveSessionFilterTagId: () => tag,
    knownSessionsMap: new Map([['dummy', { id: 'dummy', name: 'other', firstMessage: '' }]]),
    createCachedResponse: data => new Response(JSON.stringify(data)),
    scheduleSearchResultsHighlight() {},
    prewarmSessionSearchIndex: async () => {},
    isPluginEnabled: () => enabled,
    readSessionTagMappings: () => structuredClone(mapping),
    getLocationHref: () => 'http://fixture/',
  };
  return {
    setTag: x => { tag = x; },
    setEnabled: x => { enabled = x; },
    setMapping: x => { mapping = x; },
    invalidate: handlers.invalidateSearchCache,
    keys: handlers.keys,
    search: async () => (await handlers.handleEnhancedSessionSearch('/api/sessions/search?q=needle', {}, 'http://fixture/api/sessions/search?q=needle', deps)).json(),
  };
}
const response = () => new Response(JSON.stringify({ results: rows, truncated: false }));
const ids = x => x.results.map(r => r.session.id);

test('late old tag response retains its original filter and cannot repopulate invalidated cache', async () => {
  let release, calls = 0;
  const h = harness(async () => { calls++; if (calls === 1) await new Promise(r => release = r); return response(); });
  const old = h.search();
  h.setTag('second'); h.invalidate();
  assert.deepEqual(ids(await h.search()), ['b']);
  release();
  assert.deepEqual(ids(await old), ['a']);
  assert.deepEqual(h.keys(), ['needle::second']);
  h.setTag('first');
  assert.deepEqual(ids(await h.search()), ['a']);
  assert.equal(calls, 3);
});

test('mapping changes fence late responses and plugin disable searches all tags', async () => {
  let release, calls = 0;
  const h = harness(async () => { calls++; if (calls === 1) await new Promise(r => release = r); return response(); });
  const old = h.search();
  h.setMapping({ a: [], b: ['first'] }); h.invalidate();
  assert.deepEqual(ids(await h.search()), ['b']);
  release();
  assert.deepEqual(ids(await old), ['a']);
  assert.deepEqual(ids(await h.search()), ['b']);
  assert.equal(calls, 2);
  h.setEnabled(false); h.invalidate();
  assert.deepEqual(ids(await h.search()), ['a', 'b']);
  assert.equal(calls, 3);
});
