'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { cachedSessionFetch } = jiti(path.join(__dirname, '../../lib/native-session-navigation-engine.ts'));

function fixture() {
  const requests = [];
  const deps = {
    window: { location: { href: 'http://localhost/' } },
    baseFetch: async (input, init) => { requests.push({ input, init }); return { live: true }; },
    isPluginEnabled: () => true,
    isPrimarySessionDetailUrl: () => false,
    extractSessionIdFromUrl: () => 'session',
    knownSessionsMap: new Map([['session', {}]]),
    getOrCreateSessionEntry: () => ({ isRunning: false, state: { data: { running: false } } }),
    isChatSessionRunning: () => false,
    createCachedResponse: () => ({ cached: true }),
  };
  return { read: (input, init) => cachedSessionFetch(input, init, deps), requests };
}
test('live interaction reads bypass an idle session cache and preserve cancellation options', async () => {
  const f = fixture(), controller = new AbortController();
  for (const input of ['/api/agent/session?interactions=1',
    new Request('http://localhost/api/agent/session?other=1&interactions=1')]) {
    const init = { cache: 'no-store', signal: controller.signal };
    assert.equal((await f.read(input, init)).live, true);
    assert.equal(f.requests.at(-1).input, input);
    assert.equal(f.requests.at(-1).init, init);
  }
  assert.equal(f.requests.length, 2);
});
test('agent reads do not substitute unrelated idle state for the server response', async () => {
  const f = fixture();
  assert.equal((await f.read('/api/agent/session')).live, true);
  assert.equal((await f.read('/api/agent/session?interactions=0')).live, true);
  assert.equal(f.requests.length, 2);
});

test('prompt receipts bypass idle-state substitution and preserve the original request', async () => {
  const f = fixture(), controller = new AbortController();
  for (const input of ['/api/agent/session?requestId=' + 'a'.repeat(32),
    new Request('http://localhost/api/agent/session?other=1&requestId=' + 'b'.repeat(32))]) {
    const init = {cache:'no-store',signal:controller.signal};
    assert.equal((await f.read(input,init)).live,true);
    assert.equal(f.requests.at(-1).input,input);
    assert.equal(f.requests.at(-1).init,init);
  }
  assert.equal(f.requests.length,2);
});
