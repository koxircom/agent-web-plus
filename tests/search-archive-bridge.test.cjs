const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { restoreSearchResult } = jiti('../lib/sidebar-decorations-store.ts');

test('search archive store exposes restoreSearchResult and returns non-throwing structured outcome when uninitialized', async () => {
  assert.equal(typeof restoreSearchResult, 'function');
  const res = await restoreSearchResult('session-x');
  assert.equal(res.ok, false);
  assert.equal(typeof res.error, 'string');
});

test('SessionSearch directly delegates archive restoration to native store without window.__PI_ENH_RESTORE_SEARCH_RESULT__', () => {
  const searchSrc = fs.readFileSync('components/SessionSearch.tsx', 'utf8');
  const storeSrc = fs.readFileSync('lib/sidebar-decorations-store.ts', 'utf8');
  assert.match(searchSrc, /restoreSearchResult\(session\.id\)/);
  assert.doesNotMatch(searchSrc, /__PI_ENH_RESTORE_SEARCH_RESULT__/);
  assert.match(storeSrc, /export async function restoreSearchResult\(/);
  assert.match(storeSrc, /SESSION_TAG_MAPPING_STORAGE_KEY/);
  assert.match(storeSrc, /SESSION_TAGS_STORAGE_KEY/);
});
