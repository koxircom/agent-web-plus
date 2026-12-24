import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearchCacheHandlers } from './native-session-search-engine.ts';

function harness(payload) {
  const calls = [];
  const row = { id: 'a', name: 'alpha bravo', firstMessage: '', modified: '2026-01-01' };
  const handlers = createSearchCacheHandlers();
  const deps = {
    getRealFetch: () => async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify(payload));
    },
    getActiveSessionFilterTagId: () => 'all',
    readSessionTagMappings: () => ({}),
    isPluginEnabled: () => false,
    knownSessionsMap: new Map([['a', row]]),
    createCachedResponse: (data) => new Response(JSON.stringify(data)),
    scheduleSearchResultsHighlight() {},
    prewarmSessionSearchIndex: async () => {},
    getLocationHref: () => 'http://fixture/',
  };
  return {
    calls,
    search: async (query) => {
      const url = `http://fixture/api/sessions/search?q=${encodeURIComponent(query)}`;
      return (await handlers.handleEnhancedSessionSearch(url, {}, url, deps)).json();
    },
  };
}

test('partial reason and scan progress survive enhancement and cache', async () => {
  const h = harness({
    results: [],
    truncated: true,
    coverage: { reasons: ['total_bytes_limit'], candidateSessions: 306, scannedSessions: 239 },
  });
  for (let i = 0; i < 2; i++) {
    const result = await h.search('alpha');
    assert.equal(result.truncated, true);
    assert.equal(result.coverage.scannedSessions, 239);
    assert.ok(result.coverage.reasons.includes('total_bytes_limit'));
  }
  assert.equal(h.calls.length, 1);
});

test('multiword and prefix snippet filtering are explicitly incomplete', async () => {
  const payload = {
    results: [{ session: { id: 'a' }, before: 'alpha ', match: 'bravo', after: '' }],
    truncated: false,
  };
  let h = harness(payload);
  let result = await h.search('alpha bravo');
  assert.equal(result.truncated, true);
  assert.ok(result.coverage.reasons.includes('history_or_source_incomplete'));

  h = harness(payload);
  await h.search('alpha');
  result = await h.search('alpha bravo');
  assert.equal(result.truncated, true);
  assert.ok(result.coverage.reasons.includes('history_or_source_incomplete'));
});
