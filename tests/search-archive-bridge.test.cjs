const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { restoreSearchResultWith } = jiti('../lib/enhancements-runtime/registry-and-sidebar.ts');

function harness(restore) {
  const calls = { refresh: 0, toasts: [], ids: [] };
  const run = (sessionId) => restoreSearchResultWith(sessionId, {
    restoreArchivedSession: async (id) => { calls.ids.push(id); return restore(); },
    requestSessionListRefresh: () => calls.refresh++,
    showToast: (...args) => calls.toasts.push(args),
    sessionArchiveIcon: 'icon',
  });
  return { run, calls };
}

test('search archive bridge keeps uncertain and rejected restore states distinct from success', async () => {
  const uncertain = harness(async () => ({ ok: false, uncertain: true, error: '请求超时' }));
  await uncertain.run('session-u');
  assert.deepEqual(uncertain.calls.ids, ['session-u']);
  assert.equal(uncertain.calls.refresh, 1);
  assert.match(uncertain.calls.toasts[0][0], /待核对/);

  const rejected = harness(async () => ({ ok: false, error: '会话仍在删除中' }));
  await rejected.run('session-r');
  assert.equal(rejected.calls.refresh, 1);
  assert.equal(rejected.calls.toasts[0][0], '会话仍在删除中');

  const confirmed = harness(async () => ({ ok: true }));
  await confirmed.run('session-ok');
  assert.equal(confirmed.calls.refresh, 1);
  assert.match(confirmed.calls.toasts[0][0], /已确认还原/);
});

test('runtime wires restoreSearchResult and storage invalidation listeners', () => {
  const regSrc = fs.readFileSync('lib/enhancements-runtime/registry-and-sidebar.ts', 'utf8');
  assert.match(regSrc, /win\.__PI_ENH_RESTORE_SEARCH_RESULT__ = restoreSearchResult/);
  assert.match(regSrc, /SESSION_TAG_MAPPING_STORAGE_KEY/);
  assert.match(regSrc, /SESSION_TAGS_STORAGE_KEY/);
});
