'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../modules/02-plugin-registry-and-settings-schema.js'), 'utf8');
const sidebar = fs.readFileSync(path.join(__dirname, '../../components/SessionSidebar.tsx'), 'utf8');
const start = source.indexOf('  const SESSION_MODEL_STORAGE_KEY =');
const end = source.indexOf('\n  const SESSION_COLOR_STORAGE_KEY =', start);
assert.ok(start >= 0 && end > start, 'sessionModelStore section must exist in module 02');
const modelMetadataSection = source.slice(start, end);
const storageKey = 'pi-enh-session-model-meta-v1';

function fixture({ responses = [], persisted = null } = {}) {
  let now = 1000;
  const timers = [];
  const requests = [];
  const published = [];
  const storage = new Map();
  if (persisted) storage.set(storageKey, JSON.stringify(persisted));

  const context = {
    isDisposed: false,
    Date: { now: () => now },
    AbortController,
    AbortSignal,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    Event: class Event { constructor(type) { this.type = type; } },
    encodeURIComponent,
    activeCleanups: [],
    addManagedListener() {},
    addManagedTimeout(fn) { return fn; },
    isSessionDeleted: () => false,
    window: {
      dispatchEvent(ev) {
        if (ev.type === 'pi:session-model-metadata-change') published.push(ev.detail?.sessionId);
      },
    },
    fetch: async (url, options) => {
      requests.push({ url, options });
      const response = responses.shift() || { ok: false };
      return { ok: response.ok, json: async () => response.payload };
    },
    isPluginEnabled: () => true,
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
    },
    setTimeout(callback, delay) {
      if (delay === 600) timers.push(callback);
      else callback();
      return timers.length;
    },
    clearTimeout() {},
  };

  vm.createContext(context);
  vm.runInContext(`${modelMetadataSection}\nthis.api = {
    store: sessionModelStore,
    fetch: fetchSessionModelMetadata,
    enqueue: enqueueSessionModelMetadata,
    record: recordSessionModelMetadataFromPayload,
    persist: persistSessionModelMetadata,
    metadata: sessionModelMetadata,
    pending: pendingModelMetadataQueue,
  };`, context);

  return {
    api: context.api,
    requests,
    published,
    storage,
    runPump: async () => {
      const callback = timers.shift();
      assert.equal(typeof callback, 'function', 'expected a queued metadata worker');
      await callback();
    },
    setNow: (value) => { now = value; },
    timerCount: () => timers.length,
  };
}

test('legacy DOM syncSessionModelLabels is retired and native SessionSidebar skips draft pending rows', () => {
  assert.doesNotMatch(source, /function\s+(?:syncSessionModelLabels|renderSessionModelLabel|removeSessionModelLabels)\s*\(/);
  assert.match(sidebar, /\{!session\.submissionPending && <SessionModelLabel sessionId=\{session\.id\} \/>\}/);
});

test('real Pi session ID fetches metadata, persists it, publishes native event, and honors 5s negative cache', async () => {
  const realId = '550e8400-e29b-41d4-a716-446655440001';
  const f = fixture({
    responses: [{
      ok: true,
      payload: { context: { model: { provider: 'test-provider', modelId: 'real-model' }, thinkingLevel: 'high' } },
    }],
  });

  f.api.store.request(realId);
  assert.equal(f.timerCount(), 1);
  await f.runPump();
  assert.deepEqual(f.requests.map((r) => r.url), [`/api/sessions/${realId}?deferThinking=1&deferMedia=1&tail=1`]);
  assert.equal(f.api.store.get(realId)?.modelId, 'real-model');
  assert.deepEqual(Object.keys(JSON.parse(f.storage.get(storageKey))), [realId]);
  assert.ok(f.published.includes(realId));

  const missingId = '550e8400-e29b-41d4-a716-446655440002';
  const f404 = fixture({ responses: [{ ok: false }, { ok: false }] });
  f404.api.store.request(missingId);
  await f404.runPump();
  assert.equal(f404.api.metadata.get(missingId)?.expiresAt, 6000);
  f404.api.store.request(missingId);
  assert.equal(f404.timerCount(), 0, '5-second negative cache suppresses immediate retry');
  f404.setNow(6001);
  f404.api.store.request(missingId);
  assert.equal(f404.timerCount(), 1, 'expired negative cache allows retry');
  await f404.runPump();
  assert.equal(f404.requests.length, 2);
});

test('Codex sidebar metadata never starts background rollout/history fetches while observed payloads still populate cache', () => {
  const sid = 'codex:550e8400-e29b-41d4-a716-446655440001';
  const f = fixture();
  f.api.store.request(sid);
  assert.equal(f.timerCount(), 0);
  assert.equal(f.requests.length, 0);
  f.api.record(sid, { context: { model: { provider: 'codex', modelId: 'gpt-6.1' }, thinkingLevel: 'high' } });
  assert.equal(f.api.store.get(sid)?.modelId, 'gpt-6.1');
  assert.equal(f.api.store.get(sid)?.thinkingLevel, 'high');
});

test('draft new: session IDs are ignored on load, request, enqueue, record, get, and persist', () => {
  const draftId = 'new:draft-175';
  const realId = '550e8400-e29b-41d4-a716-446655440099';
  const f = fixture({
    persisted: {
      [draftId]: { provider: 'p', modelId: 'stale-draft', thinkingLevel: 'low', updatedAt: 900 },
      [realId]: { provider: 'p', modelId: 'real-persisted', thinkingLevel: 'medium', updatedAt: 900 },
    },
  });

  assert.equal(f.api.metadata.has(draftId), false, 'persisted draft entry must not load into metadata cache');
  assert.equal(f.api.store.get(draftId), null);
  assert.equal(f.api.store.get(realId)?.modelId, 'real-persisted');

  f.api.store.request(draftId);
  f.api.enqueue(draftId);
  assert.equal(f.timerCount(), 0);
  assert.deepEqual(Array.from(f.api.pending), []);

  f.api.record(draftId, { context: { model: { provider: 'p', modelId: 'draft-model' }, thinkingLevel: 'high' } });
  assert.equal(f.api.metadata.has(draftId), false);
  assert.equal(f.api.store.get(draftId), null);

  f.api.metadata.set(draftId, { provider: 'p', modelId: 'injected', thinkingLevel: 'off', updatedAt: 1000, expiresAt: 999999 });
  assert.equal(f.api.store.get(draftId), null);
  f.api.persist();
  const saved = JSON.parse(f.storage.get(storageKey));
  assert.equal(Object.prototype.hasOwnProperty.call(saved, draftId), false, 'persist must omit draft IDs');
  assert.equal(saved[realId]?.modelId, 'real-persisted');
});
