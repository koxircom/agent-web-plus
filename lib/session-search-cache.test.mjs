import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearchCacheHandlers } from './native-session-search-engine.ts';
import { cachedSessionFetch } from './native-session-navigation-engine.ts';
import { getSessionSearchCatalogScope } from './enhancement-sidebar-bridge.ts';

const row = (id, name, messageCount = 1, extra = {}) => ({
  id,
  name,
  path: `/sessions/${id}.jsonl`,
  cwd: '/work',
  firstMessage: name,
  messageCount,
  modified: 'old',
  ...extra,
});
const hit = (session, match = 'clipro', before = 'body ', after = ' context') => ({
  session,
  blockIndex: 0,
  before,
  match,
  after,
});
const mapOf = (list) => new Map(list.map((session) => [session.id, session]));

function harness(initial, fetchFn) {
  let catalog = initial;
  let calls = 0;
  let prewarmCalls = 0;
  const handlers = createSearchCacheHandlers();
  const deps = {
    getRealFetch: () => async (...args) => {
      calls += 1;
      return fetchFn(...args);
    },
    getActiveSessionFilterTagId: () => deps.activeTagId,
    readSessionTagMappings: () => deps.tagMappings,
    isPluginEnabled: (id) => (id === 'session-tags' ? deps.tagsEnabled : false),
    knownSessionsMap: mapOf(initial),
    createCachedResponse: (data, headers, source) => {
      const response = new Response(JSON.stringify(data), { headers });
      response.enhancedSource = source;
      return response;
    },
    scheduleSearchResultsHighlight() {},
    prewarmSessionSearchIndex: async () => {
      prewarmCalls += 1;
    },
    getLocationHref: () => 'http://fixture/',
    activeTagId: 'all',
    tagsEnabled: false,
    tagMappings: {},
  };
  return {
    deps,
    handlers,
    setCatalog(next) {
      catalog = next;
      deps.knownSessionsMap = mapOf(next);
    },
    calls: () => calls,
    prewarmCalls: () => prewarmCalls,
    invalidate: () => handlers.invalidateSearchCache(),
    search: async (query = 'clipro') => {
      const url = `http://fixture/api/sessions/search?q=${encodeURIComponent(query)}`;
      return (await handlers.handleEnhancedSessionSearch(url, {}, url, deps)).json();
    },
  };
}

test('catalogue scope ignores activity timestamps but tracks message growth, membership removal and transient rows', () => {
  const a = row('a', 'CLIProxy A', 1);
  const b = row('b', 'CLIProxy B', 2);
  const base = getSessionSearchCatalogScope([a, b]);
  assert.equal(
    getSessionSearchCatalogScope([{ ...b, modified: 'new' }, { ...a, modified: 'new' }]),
    base,
    'modified-only activity and input order must not change the scope',
  );
  assert.notEqual(
    getSessionSearchCatalogScope([{ ...a, messageCount: 2 }, b]),
    base,
    'messageCount growth must change the scope so the query is refetched',
  );
  assert.notEqual(
    getSessionSearchCatalogScope([a]),
    base,
    'session removal must change the scope',
  );
  assert.equal(
    getSessionSearchCatalogScope([a, { ...b, transient: true }]),
    getSessionSearchCatalogScope([a]),
    'transient sessions are excluded from the scope',
  );
  assert.equal(
    getSessionSearchCatalogScope([a, { ...b, submissionPending: true }]),
    getSessionSearchCatalogScope([a]),
    'pending submissions are excluded from the scope',
  );
});

test('title matching uses the current native catalogue and never resurrects stale metadata', async () => {
  const body = row('body', 'unrelated');
  const title = row('title', 'CLIProxy settings');
  const h = harness([body, title], async () => new Response(JSON.stringify({ results: [hit(body)], truncated: false })));
  const result = await h.search('clipro');
  assert.deepEqual(result.results.map((item) => item.session.id).sort(), ['body', 'title']);
  assert.equal(result.results.find((item) => item.session.id === 'title').session.name, 'CLIProxy settings');
  assert.equal(result.results.some((item) => item.session.id === 'ghost'), false);
  assert.equal(h.calls(), 1);
});

test('same query reuses a stable catalogue cache, ignores activity timestamps, and invalidates removal', async () => {
  const body = row('body', 'unrelated');
  const title = row('title', 'CLIProxy settings');
  const h = harness([body, title], async () => new Response(JSON.stringify({ results: [hit(body)], truncated: false })));
  const first = await h.search('clipro');
  assert.deepEqual(first.results.map((item) => item.session.id).sort(), ['body', 'title']);
  assert.equal(h.calls(), 1);
  const cached = await h.search('clipro');
  assert.deepEqual(cached.results.map((item) => item.session.id).sort(), ['body', 'title']);
  assert.equal(h.calls(), 1, 'same query and catalogue reuse the cached response');

  // Activity timestamp changes do not change the catalogue scope, so the cache stays valid.
  const newer = [{ ...body, modified: 'new' }, { ...title, modified: 'new' }];
  assert.equal(getSessionSearchCatalogScope(newer), getSessionSearchCatalogScope([body, title]));
  h.setCatalog(newer);
  await h.search('clipro');
  assert.equal(h.calls(), 1, 'modified-only activity must not refetch');

  // Removal changes the scope; SessionSearch invalidates and the removed title must not come back.
  h.setCatalog([body]);
  h.invalidate();
  const removed = await h.search('clipro');
  assert.equal(h.calls(), 2);
  assert.deepEqual(removed.results.map((item) => item.session.id), ['body']);
});

test('prefix narrowing cannot cross catalogue identities', async () => {
  const body = row('body', 'unrelated');
  const title = row('title', 'CLIProxy settings');
  let responseIds = ['body'];
  const h = harness([body, title], async () => new Response(JSON.stringify({
    results: responseIds.map((id) => hit(id === 'body' ? body : title)),
    truncated: false,
  })));
  const parent = await h.search('clip');
  assert.ok(parent.results.some((item) => item.session.id === 'body'));
  assert.ok(parent.results.some((item) => item.session.id === 'title'));
  assert.equal(h.calls(), 1);

  // Title disappears from the catalogue: narrowing must not return the removed identity.
  h.setCatalog([body]);
  const narrowed = await h.search('clipro');
  assert.deepEqual(narrowed.results.map((item) => item.session.id), ['body']);
  assert.equal(narrowed.results.some((item) => item.session.id === 'title'), false);
  assert.equal(narrowed.truncated, true);
  assert.ok(narrowed.coverage.reasons.includes('history_or_source_incomplete'));

  // Body also disappears: narrowing yields nothing valid and must fall through to the server.
  responseIds = ['title'];
  h.setCatalog([title]);
  const fallback = await h.search('clipx');
  assert.equal(h.calls(), 2, 'empty narrowed result must re-query the server');
  assert.deepEqual(fallback.results.map((item) => item.session.id), ['title']);
});

test('late old search cannot overwrite the current-scope cache', async () => {
  const old = row('old', 'CLIProxy old');
  const current = row('current', 'CLIProxy current');
  let release;
  let request = 0;
  const h = harness([old], async () => {
    request += 1;
    if (request === 1) {
      await new Promise((resolve) => { release = resolve; });
      return new Response(JSON.stringify({ results: [hit(old)], truncated: false }));
    }
    return new Response(JSON.stringify({ results: [hit(current)], truncated: false }));
  });
  const pending = h.search('clipro');
  h.setCatalog([current]);
  h.invalidate();
  const fresh = await h.search('clipro');
  assert.equal(fresh.results[0].session.id, 'current');
  release();
  await pending;
  const again = await h.search('clipro');
  assert.equal(again.results[0].session.id, 'current');
  assert.equal(h.calls(), 2);
});

test('absence of the native catalogue returns only server results and still warms the index', async () => {
  const body = row('body', 'unrelated');
  const h = harness([], async () => new Response(JSON.stringify({ results: [hit(body)], truncated: false })));
  const result = await h.search('clipro');
  assert.deepEqual(result.results.map((item) => item.session.id), ['body']);
  assert.equal(result.results.some((item) => item.session.id === 'ghost'), false);
  assert.equal(h.prewarmCalls(), 1);
  assert.equal(h.calls(), 1);
  await h.search('clipro');
  assert.equal(h.calls(), 1, 'server result is cached for the same query');
});

test('tag scopes retain independent cached results', async () => {
  const a = row('a', 'CLIProxy A');
  const b = row('b', 'CLIProxy B');
  const h = harness([a, b], async () => new Response(JSON.stringify({ results: [hit(a), hit(b)], truncated: false })));
  h.deps.tagsEnabled = true;
  h.deps.tagMappings = { a: ['first'], b: ['second'] };
  h.deps.activeTagId = 'first';
  assert.deepEqual((await h.search('clipro')).results.map((item) => item.session.id), ['a']);
  h.deps.activeTagId = 'second';
  assert.deepEqual((await h.search('clipro')).results.map((item) => item.session.id), ['b']);
  assert.equal(h.calls(), 2);
  h.deps.activeTagId = 'first';
  assert.deepEqual((await h.search('clipro')).results.map((item) => item.session.id), ['a']);
  assert.equal(h.calls(), 2, 'each tag scope keeps its own cache entry');
});

test('identity lookups reach the real fetch with original abort/cache options and never read history caches', async () => {
  for (const suffix of ['?lookup=1', '?tail=50&lookup=1&x=2']) {
    const input = '/api/sessions/current' + suffix;
    const controller = new AbortController();
    const init = { cache: 'no-store', signal: controller.signal };
    let calls = 0;
    const response = new Response(JSON.stringify({ sessionId: 'current', exists: true }));
    const deps = {
      baseFetch: async (gotInput, gotInit) => {
        calls += 1;
        assert.equal(gotInput, input);
        assert.equal(gotInit, init);
        return response;
      },
      isPluginEnabled: () => true,
      extractSessionIdFromUrl: () => 'current',
      knownSessionsMap: mapOf([row('current', 'current')]),
      getOrCreateSessionEntry() {
        assert.fail('Identity lookup must never read a cached transcript');
      },
    };
    assert.equal(await cachedSessionFetch(input, init, deps), response);
    assert.equal(calls, 1);
  }
});
