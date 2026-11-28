'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../modules/03-session-cache-and-sync-engine.js'), 'utf8');
const from = source.indexOf('  async function cachedSessionFetch(');
const to = source.indexOf('  function navigateSessionWithoutRsc(', from);
assert(from >= 0 && to > from);
function fixture() {
  const calls = [];
  const cached = { running: false, runtimeAlive: false, state: { contextUsage: null } };
  const context = {
    Headers, URL, Request, window: { location: { href: 'http://localhost/' } },
    baseFetch: async (input, init) => { calls.push({ input, init }); return { live: true }; },
    isPluginEnabled: () => true,
    isPrimarySessionDetailUrl: () => false,
    extractSessionIdFromUrl: () => 'session',
    knownSessionsMap: new Map([['session', {}]]),
    getOrCreateSessionEntry: () => ({ isRunning: false, state: { data: cached } }),
    isChatSessionRunning: () => false,
    hasAuthoritativeContextState: () => true,
    createCachedResponse: () => ({ cached: true }),
  };
  vm.createContext(context);
  vm.runInContext(source.slice(from, to) + '\nthis.read = cachedSessionFetch;', context);
  return { read: context.read, calls };
}
test('native runtime reads reach the server even if an idle cache exists', async () => {
  const f = fixture();
  for (const url of ['/api/sessions/session/state', '/api/agent/session']) {
    const init = { cache: 'no-store', headers: { 'X-Pi-Native-State': '1' } };
    assert.equal((await f.read(url, init)).live, true, url);
    assert.equal(f.calls.at(-1).input, url);
    assert.equal(f.calls.at(-1).init, init);
  }
  const request = new Request('http://localhost/api/sessions/session/state', { headers: { 'X-Pi-Native-State': '1' } });
  assert.equal((await f.read(request)).live, true);
  assert.equal(f.calls.at(-1).input, request);
  assert.equal(f.calls.length, 3);
});
test('legacy session-state caching does not substitute for agent state', async () => {
  const f = fixture();
  assert.equal((await f.read('/api/sessions/session/state')).cached, true);
  assert.equal((await f.read('/api/agent/session')).live, true);
  assert.equal(f.calls.length, 1);
});
test('explicit no-store state reads use the server instead of an idle snapshot', async () => {
  const f = fixture();
  for (const url of ['/api/sessions/session/state', '/api/agent/session']) {
    const init = { cache: 'no-store' };
    assert.equal((await f.read(url, init)).live, true, url);
    assert.equal(f.calls.at(-1).init, init);
  }
});

test('Request cache mode and init override are respected for state reads', async () => {
  const f = fixture();
  const req = new Request('http://localhost/api/agent/session', { cache: 'no-store' });
  assert.equal((await f.read(req)).live, true);
  assert.equal(f.calls.at(-1).input, req);
  assert.equal((await f.read(req, { cache: 'default' })).live, true);
});
test('agent response updates legacy running tracking only for the current generation', async () => {
  const entry = { isRunning: false, runGeneration: 4 }, observations = [], responses = [];
  const context = {
    Headers, URL, Request, window: { location: { href: 'http://localhost/' } },
    baseFetch: async () => ({ ok: true, clone: () => ({ json: () => new Promise(resolve => responses.push(resolve)) }) }),
    isPluginEnabled: () => true, isPrimarySessionDetailUrl: () => false,
    extractSessionIdFromUrl: () => 'session', knownSessionsMap: new Map([['session', {}]]),
    getOrCreateSessionEntry: () => entry,
    readSessionRunningState: value => value.running,
    markSessionRunning: (...args) => observations.push(args),
  };
  vm.createContext(context);
  vm.runInContext(source.slice(from, to) + '\nthis.read = cachedSessionFetch;', context);
  await context.read('/api/agent/session');
  entry.runGeneration++;
  responses.shift()({ running: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(observations, []);
  await context.read('/api/agent/session');
  responses.shift()({ running: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(observations.length, 1);
  assert.equal(observations[0][0], 'session');
  assert.equal(observations[0][1], true);
});
test('agent network failures are not converted into a fabricated idle result', async () => {
  const context = {
    Headers, URL, Request, window: { location: { href: 'http://localhost/' } },
    baseFetch: async () => { throw new Error('offline'); },
    isPluginEnabled: () => true, isPrimarySessionDetailUrl: () => false,
    extractSessionIdFromUrl: () => 'session', knownSessionsMap: new Map([['session', {}]]),
    getOrCreateSessionEntry: () => ({ isRunning: false, runGeneration: 1 }),
    createCachedResponse: () => ({ running: false }),
  };
  vm.createContext(context);
  vm.runInContext(source.slice(from, to) + '\nthis.read = cachedSessionFetch;', context);
  await assert.rejects(context.read('/api/agent/session'), /offline/);
});
