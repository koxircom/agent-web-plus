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
