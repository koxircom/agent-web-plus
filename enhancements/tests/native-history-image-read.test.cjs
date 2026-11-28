'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');
const source = fs.readFileSync(path.join(__dirname, '../modules/03-session-cache-and-sync-engine.js'), 'utf8');
const from = source.indexOf('  async function cachedSessionFetch(');
const to = source.indexOf('  function navigateSessionWithoutRsc(', from);
assert(from >= 0 && to > from);
const output = esbuild.buildSync({ entryPoints: [path.join(__dirname, '../../lib/history-image-file.ts')],
  bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text;

function reader(fetch) {
  const context = { module: { exports: {} }, exports: {}, window: { location: { href: 'http://localhost/', origin: 'http://localhost' } },
    fetch, URL, Blob, File, Uint8Array, DOMException };
  vm.createContext(context); vm.runInContext(output, context);
  return context.module.exports.readHistoryImageFile;
}

function fixture(url) {
  const calls = [], entry = { immutableAssets: new Map([[url, { data: { stale: true } }]]) };
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ctx = { Headers, URL, Request, window: { location: { href: 'http://localhost/' } },
    baseFetch: async (input, init) => { calls.push({ input, init }); return new Response(bytes, { headers: { 'content-type': 'image/png' } }); },
    isPluginEnabled: () => true, isPrimarySessionDetailUrl: () => false, extractSessionIdFromUrl: () => 'session',
    getOrCreateSessionEntry: () => entry, createCachedResponse: data => ({ cached: true, data }),
    knownSessionsMap: new Map(), isChatSessionRunning: () => false, hasAuthoritativeContextState: () => false };
  vm.createContext(ctx); vm.runInContext(source.slice(from, to) + '\nthis.read=cachedSessionFetch;', ctx);
  return { read: ctx.read, calls, entry, bytes };
}

test('history image reader bypasses legacy JSON cache and returns original binary file', async () => {
  const url = '/api/sessions/session/entries/entry/tool-result-image?blockIndex=0';
  const f = fixture(url);
  const file = await reader(f.read)({ src: url, alt: 'test.png' }, new AbortController().signal);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].init.cache, 'no-store');
  assert.equal(file.type, 'image/png');
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), f.bytes);
  assert.deepEqual(f.entry.immutableAssets.get(url).data, { stale: true });
  assert.equal((await f.read(url, {})).cached, true);
});

test('history image reader preserves size, SVG and abort checks', async () => {
  const url = '/api/sessions/session/entries/entry/tool-result-image?blockIndex=0';
  const item = { src: url, alt: 'test.png' }, signal = new AbortController().signal;
  await assert.rejects(reader(async () => new Response('x', { headers: { 'content-length': String(10 * 1024 * 1024 + 1) } }))(item, signal), /超过 10 MB/);
  await assert.rejects(reader(async () => new Response('<svg></svg>', { headers: { 'content-type': 'image/svg+xml' } }))(item, signal), /不支持.*SVG/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(reader(() => { throw Error('must not fetch'); })(item, controller.signal), { name: 'AbortError' });
});

test('other origins and paths retain their original fetch options', async () => {
  for (const url of ['https://other.invalid/api/sessions/session/entries/entry/tool-result-image?blockIndex=0',
    '/api/sessions/session/entries/entry/tool-result-image/extra', 'data:image/png;base64,iVBORw0KGgo=']) {
    let options;
    const read = reader(async (_input, init) => { options = init; return new Response(Uint8Array.from([137,80,78,71]), { headers: { 'content-type': 'image/png' } }); });
    await read({ src: url, alt: 'test.png' }, new AbortController().signal);
    assert.equal(options.cache, undefined, url);
  }
});
