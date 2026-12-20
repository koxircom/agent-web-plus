import test from "node:test";
import assert from "node:assert/strict";
import {
  getSearchCacheKey,
  renderSearchHighlight,
  createSearchCacheHandlers,
  filterSearchResultsByTag,
} from "./native-session-search-engine.ts";

test("getSearchCacheKey normalizes query and tag", () => {
  assert.equal(getSearchCacheKey("  Hello World  ", "tag-1"), "hello world::tag-1");
  assert.equal(getSearchCacheKey("foo"), "foo::all");
});

test("renderSearchHighlight escapes non-matching HTML and wraps matches", () => {
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  assert.equal(renderSearchHighlight("<a> & <b>", /(<a>)/gi, esc), '<mark class="pi-enh-search-highlight">&lt;a&gt;</mark> &amp; &lt;b&gt;');
});

test("createSearchCacheHandlers invalidates cache cleanly and filterSearchResultsByTag skips native rows", () => {
  const handlers = createSearchCacheHandlers();
  handlers.setToSearchCache("k::all", { results: [{ session: { id: "s1" } }], truncated: false });
  assert.deepEqual(handlers.keys(), ["k::all"]);
  handlers.invalidateSearchCache();
  assert.deepEqual(handlers.keys(), []);

  const nativeRow = { style: { display: "" }, hasAttribute: () => true, getAttribute: () => "s1" };
  const legacyRow = { style: { display: "" }, hasAttribute: () => false, getAttribute: () => "s2" };
  filterSearchResultsByTag({
    isPluginEnabled: () => true,
    getActiveSessionFilterTagId: () => "t1",
    readSessionTagMappings: () => ({ s1: [], s2: [] }),
    doc: { querySelectorAll: () => [nativeRow, legacyRow] },
  });
  assert.equal(nativeRow.style.display, "");
  assert.equal(legacyRow.style.display, "none");
});

test("handleEnhancedSessionSearch never falls back to realFetch when outer AbortSignal is aborted", async () => {
  const handlers = createSearchCacheHandlers();
  let fetchCalls = 0;

  // Case 1: outer signal already aborted before call
  const preAborted = AbortSignal.abort();
  const res1 = await handlers.handleEnhancedSessionSearch(
    "/api/sessions/search?q=glb",
    { signal: preAborted },
    "http://fixture/api/sessions/search?q=glb",
    {
      getActiveSessionFilterTagId: () => "all",
      readSessionTagMappings: () => ({}),
      isPluginEnabled: () => false,
      knownSessionsMap: new Map([["s1", { id: "s1", name: "one" }]]),
      getRealFetch: () => async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ results: [], truncated: false }), { status: 200 });
      },
      createCachedResponse: (data) => new Response(JSON.stringify(data), { status: 200 }),
      scheduleSearchResultsHighlight: () => {},
      prewarmSessionSearchIndex: async () => {},
      getLocationHref: () => "http://fixture/",
    },
  );
  assert.equal(fetchCalls, 0);
  const body1 = await res1.json();
  assert.equal(body1.truncated, true);
  assert.deepEqual(body1.results, []);

  // Case 2: outer signal aborts while fetch rejects
  const controller = new AbortController();
  const res2 = await handlers.handleEnhancedSessionSearch(
    "/api/sessions/search?q=unique-abort-test",
    { signal: controller.signal },
    "http://fixture/api/sessions/search?q=unique-abort-test",
    {
      getActiveSessionFilterTagId: () => "all",
      readSessionTagMappings: () => ({}),
      isPluginEnabled: () => false,
      knownSessionsMap: new Map([["s1", { id: "s1", name: "one" }]]),
      getRealFetch: () => async () => {
        fetchCalls += 1;
        controller.abort();
        throw new DOMException("Aborted", "AbortError");
      },
      createCachedResponse: (data) => new Response(JSON.stringify(data), { status: 200 }),
      scheduleSearchResultsHighlight: () => {},
      prewarmSessionSearchIndex: async () => {},
      getLocationHref: () => "http://fixture/",
    },
  );
  assert.equal(fetchCalls, 1);
  const body2 = await res2.json();
  assert.equal(body2.truncated, true);
  assert.deepEqual(body2.results, []);
});
