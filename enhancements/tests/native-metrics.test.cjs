'use strict';
const assert = require('node:assert/strict'), test = require('node:test'), fs = require('node:fs'), path = require('node:path');
const { createJiti } = require('jiti');
const jiti = createJiti(__filename, { tsconfigPaths: true });
const { createSessionMetricsFetcher } = jiti(path.join(__dirname, '../../lib/native-chat-view-engine.ts'));

const source = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/composer-and-chat.ts'), 'utf8');
assert.match(source, /metricsFetcherCtrl = eng\.createSessionMetricsFetcher\(/);

function fixture(data, { nativeReader = true } = {}) {
  const requests = [];
  const ctrl = createSessionMetricsFetcher({
    win: nativeReader ? { __PI_WEB_GET_RESIDENT_SESSION_DATA__: () => data } : {},
    isDisposed: () => false,
    isLoginPage: () => false,
    isMobileEnvironment: () => false,
    getCurrentSessionId: () => 'one',
    setObservedSessionId: () => {},
    getSessionMemoryCache: () => new Map(),
    getInFlightSessionDetailRequests: () => new Map(),
    findCompatibleSessionDetail: () => null,
    parseSessionData: () => {},
    addManagedTimeout: (fn) => { void fn; return 1; },
    clearManagedTimeout: () => {},
    fetch: async (url) => {
      requests.push(url);
      return {
        ok: true,
        json: async () => ({
          context: { messages: [{ role: 'assistant', stopReason: 'stop' }, { role: 'user' }], entryIds: ['end', 'start'], hasMore: false, oldestEntryId: 'end' },
        }),
      };
    },
  });
  return { read: ctrl.fetchSessionDataWithTurnStart, requests };
}

test('ready native history serves metrics without a second session read and repeated input is skipped', async () => {
  const data = { sessionId: 'one', tree: [], context: { messages: [{ role: 'user' }, { role: 'assistant', stopReason: 'stop' }], entryIds: ['u', 'a'], hasMore: false, oldestEntryId: 'u' } };
  const f = fixture(data);
  assert.equal(await f.read('one'), data);
  assert.equal(await f.read('one'), null);
  assert.deepEqual(f.requests, []);
});

test('native owner waits for its authoritative first read instead of racing it', async () => {
  const f = fixture(null);
  assert.equal(await f.read('one'), null);
  assert.deepEqual(f.requests, []);
});

test('Codex metrics wait for the native owner to mount instead of starting a 1000-row cold read', async () => {
  const f = fixture(null, { nativeReader: false });
  assert.equal(await f.read('codex:11111111-1111-4111-8111-111111111111'), null);
  assert.deepEqual(f.requests, []);
});

test('legacy Pi without a native owner keeps its existing metrics fallback', async () => {
  const f = fixture(null, { nativeReader: false });
  assert.ok(await f.read('one'));
  assert.equal(f.requests.length, 1);
  assert.match(f.requests[0], /tail=1000/);
});

test('a user at a partial-page edge requires older context and never duplicates the primary session read', async () => {
  const data = { sessionId: 'one', context: { messages: [{ role: 'user' }, { role: 'assistant', stopReason: 'stop' }], entryIds: ['u', 'a'], hasMore: true, oldestEntryId: 'u' } };
  const f = fixture(data), result = await f.read('one');
  assert.equal(f.requests.length, 1);
  assert.match(f.requests[0], /\/context\?.*metricsOnly=1.*before=u/);
  assert.equal(result.context.messages.length, 4);
  assert.equal(result.context.hasMore, false);
  assert.equal(await f.read('one'), null);
  assert.equal(f.requests.length, 1);
});

test('Codex partial turn does not page through a large history for background metrics', async () => {
  const data = { context: { messages: [{ role: 'assistant', stopReason: 'stop' }], entryIds: ['a'], hasMore: true, oldestEntryId: 'a' } };
  const f = fixture(data);
  assert.equal(await f.read('codex:11111111-1111-4111-8111-111111111111'), null);
  assert.deepEqual(f.requests, []);
});
