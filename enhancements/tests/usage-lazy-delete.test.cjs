'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { ensureSessionIngestedBeforeDelete } = jiti(path.join(__dirname, '../../lib/sidebar/session-actions.ts'));

function fixture({
  failSnapshot = false,
  running = false,
  changed = false,
  refreshFails = false,
  protocol = 'http:',
  hostname = '127.0.0.1',
  centralModeUnsealedOnPost = false,
} = {}) {
  const events = [];
  const requests = [];
  const map = new Map();
  let ingested = false;
  const win = { location: { protocol, hostname, port: '39031' } };
  const baseFetch = async (url, init) => {
    const method = init?.method || 'GET';
    events.push(url);
    requests.push({ url, method, hasAbortSignal: init?.signal instanceof AbortSignal });
    if (url === 'http://127.0.0.1:30149/usage/refresh') {
      if (!refreshFails) ingested = true;
      return { ok: true, json: async () => ({ ok: !refreshFails }) };
    }
    if (url.startsWith('/api/usage/ledger')) {
      assert.equal(init?.signal instanceof AbortSignal, true);
      if (failSnapshot) return { ok: false, status: 503, json: async () => ({ error: 'snapshot unavailable' }) };
      if (method === 'POST' && (centralModeUnsealedOnPost || refreshFails)) {
        return {
          ok: true,
          json: async () => ({ version: 2, buckets: [], sessions: {} }),
        };
      }
      ingested = true;
      return {
        ok: true,
        json: async () => ({
          version: 2,
          buckets: [],
          sessions: {
            owned: {
              ingestion: { source: 'nas', complete: true, lastEntryId: 'leaf', size: 1, pendingToolCalls: 0, pendingSubagentCalls: 0 },
            },
          },
        }),
      };
    }
    const body = url.includes('/api/sessions/')
      ? { sessionId: 'owned', leafId: changed && ingested ? 'changed' : 'leaf', usageDeleteGuard: 0 }
      : { sessions: [{ id: 'owned' }], runningSessionIds: running ? ['owned'] : [] };
    return { ok: true, json: async () => body };
  };
  const guard = (id) => ensureSessionIngestedBeforeDelete(id, { baseFetch, originalWindowFetch: null, knownSessionsMap: map, window: win });
  return { guard, events, map, requests };
}

test('deletion guard seals via same-origin POST /api/usage/ledger over HTTPS without Mixed Content :30149 calls', async () => {
  const f = fixture({ protocol: 'https:', hostname: 'awp.koxir.com' });
  assert.equal(await f.guard('owned'), true);
  assert.equal(f.map.get('owned').leafId, 'leaf');
  assert.equal(f.requests.some((x) => x.url === '/api/usage/ledger' && x.method === 'POST'), true);
  assert.equal(f.requests.some((x) => x.url.includes(':30149')), false);
  assert.equal(f.events.filter((x) => x.includes('/api/sessions?')).length, 2);
  assert(
    f.requests.filter((x) => x.url.startsWith('/api/sessions?')).every((x) => {
      const u = new URL(x.url, 'http://fixture');
      return u.searchParams.get('engine') === 'pi' && u.searchParams.get('force') === '1';
    }),
    'Pi deletion precheck explicitly selects fresh Pi session list',
  );
});

test('deletion guard falls back to local :30149 refresh on plain HTTP when central POST snapshot is unsealed', async () => {
  const f = fixture({ protocol: 'http:', centralModeUnsealedOnPost: true });
  assert.equal(await f.guard('owned'), true);
  assert.equal(f.map.get('owned').leafId, 'leaf');
  assert.equal(f.events.some((x) => x.startsWith('/api/usage/ledger?usageSnapshot=')), true);
  assert.deepEqual(f.requests.filter((x) => x.url.startsWith('http:')).map(({ url, method }) => ({ url, method })), [
    { url: 'http://127.0.0.1:30149/usage/refresh', method: 'POST' },
  ]);
});

test('snapshot failure, active execution, and concurrent leaf changes all block deletion', async () => {
  for (const options of [{ failSnapshot: true }, { running: true }, { changed: true }, { refreshFails: true }]) {
    const f = fixture(options);
    await assert.rejects(f.guard('owned'), /删除已取消/);
    assert.equal(f.map.size, 0);
    assert(!f.events.some((x) => /DELETE/.test(x)));
    if (options.running) assert(!f.events.some((x) => x.startsWith('/api/usage/ledger')));
  }
});

test('native Codex deletion is checked by its owner and never enters the Pi usage seal', async () => {
  const f = fixture();
  assert.equal(await f.guard('codex:01901234-5678-7000-8000-000000000001'), true);
  assert.deepEqual(f.events, []);
  assert.equal(f.map.size, 0);
  await assert.rejects(f.guard('codex:invalid'), /删除已取消/);
});
