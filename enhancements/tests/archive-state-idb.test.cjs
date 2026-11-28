'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../modules/02-plugin-registry-and-settings-schema.js'), 'utf8');
function sourcePart(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, 'missing source boundary: ' + start);
  return source.slice(from, to);
}

const archiveRuntime = sourcePart(
  '  function normalizeArchivedEntry(item) {',
  '  let pendingPersistArchivedTimer = null;',
).replace('  void refreshArchiveStateCache();', '');

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function fakeIndexedDb() {
  const records = new Map();
  let tail = Promise.resolve();
  let storeCreated = false;

  const db = {
    objectStoreNames: { contains: () => storeCreated },
    createObjectStore() { storeCreated = true; },
    close() {},
    transaction() {
      const previous = tail;
      let release;
      tail = new Promise((resolve) => { release = resolve; });
      const reads = [];
      const writes = [];
      let aborted = false;
      const transaction = {
        error: null,
        objectStore() {
          return {
            get(key) {
              const request = {};
              reads.push({ key, request });
              return request;
            },
            put(value) {
              writes.push(clone(value));
              return {};
            },
          };
        },
        abort() { aborted = true; },
      };

      previous.then(() => queueMicrotask(() => {
        const finish = () => {
          if (aborted) {
            transaction.onabort?.();
          } else {
            for (const value of writes) records.set(value.key, clone(value));
            transaction.oncomplete?.();
          }
          release();
        };
        try {
          for (const { key, request } of reads) {
            request.result = clone(records.get(key));
            request.onsuccess?.();
          }
          queueMicrotask(finish);
        } catch (error) {
          transaction.error = error;
          transaction.onerror?.();
          aborted = true;
          queueMicrotask(finish);
        }
      }));

      return transaction;
    },
  };

  return {
    records,
    open() {
      const request = { result: db };
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    snapshot() { return Object.fromEntries(values); },
  };
}

function createArchiveContext(indexedDB = fakeIndexedDb(), storage = fakeStorage(), fetch = null, BroadcastChannelType = undefined) {
  const events = [];
  const window = {
    indexedDB,
    fetch,
    addEventListener() {},
    dispatchEvent(event) { events.push(event.type); },
  };
  const context = vm.createContext({
    window,
    localStorage: storage,
    document: { visibilityState: 'hidden', addEventListener() {} },
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    BroadcastChannel: BroadcastChannelType,
    ARCHIVED_SESSION_STORAGE_KEY: 'pi-enh-session-archived',
    ARCHIVED_REVISION_STORAGE_KEY: 'pi-enh-session-archived-rev',
    knownSessionTitles: new Map(),
    markSessionAsRecentlyArchived() {},
    unmarkSessionAsRecentlyArchived() {},
    markSessionAsRecentlyRestored() {},
    unmarkSessionAsRecentlyRestored() {},
    getRecentlyRestoredArchivedIds() {
      try {
        const parsed = JSON.parse(localStorage.getItem('pi-enh-recently-restored-archived-v1') || '{}');
        return new Set(Object.entries(parsed)
          .filter(([, at]) => Date.now() - Number(at) < 120000)
          .map(([id]) => id));
      } catch {
        return new Set();
      }
    },
    console: { error() {}, warn() {}, log() {} },
  });
  vm.runInContext(
    archiveRuntime + '\nthis.archiveApi = {' +
      'readArchiveStateFresh, readStoredArchivedEntries, applyPendingArchiveIntents,' +
      'beginPendingArchiveIntents, setPendingArchiveOutcome, clearPendingArchiveIntents,' +
      'postArchiveOperations, retryPendingArchiveIntents, archiveSessions,' +
      'performArchiveIntentMutation, fencePendingArchiveIntent, commitArchiveSnapshotAndBase};',
    context,
    { filename: '02-plugin-registry-and-settings-schema.js#archive-state' },
  );
  return { context, api: context.archiveApi, window, storage, indexedDB, events };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('unchanged archive reads do not repeatedly notify the panel', async () => {
  const {api, events, window} = createArchiveContext();
  const initial = await api.readArchiveStateFresh();
  assert.equal(events.filter(e => e === 'pi-enh:archive-state-changed').length, 1);
  for (let i = 0; i < 5; i++) await api.readArchiveStateFresh();
  assert.equal(events.filter(e => e === 'pi-enh:archive-state-changed').length, 1);
  window.__PI_ENH_ARCHIVE_STATE_STATUS__ = {ready:false,available:false,blocked:true};
  await api.readArchiveStateFresh();
  assert.equal(events.filter(e => e === 'pi-enh:archive-state-changed').length, 2);
  await api.beginPendingArchiveIntents([{id:'synthetic-event',action:'archive',entry:{id:'synthetic-event',name:'event',cwd:'',archivedAt:123}}], initial.generation);
  assert.equal(events.filter(e => e === 'pi-enh:archive-state-changed').length, 3);
});

test('changed archive state still broadcasts to a second tab, including snapshot and pending changes', async () => {
  const peers = new Set();
  class Channel {
    constructor() { peers.add(this); }
    postMessage(data) { for (const peer of peers) if (peer !== this) queueMicrotask(() => peer.onmessage?.({data})); }
  }
  const db = fakeIndexedDb(), storage = fakeStorage();
  const first = createArchiveContext(db,storage,null,Channel), second = createArchiveContext(db,storage,null,Channel);
  const initial = await first.api.readArchiveStateFresh();
  await second.api.readArchiveStateFresh();
  const entry = {id:'synthetic-archived',name:'Archived',cwd:'',archivedAt:42};
  const committed = await first.api.commitArchiveSnapshotAndBase(initial.generation,[entry],[entry],4);
  assert.equal(committed.ok,true);
  const waitFor = async (predicate) => { for (let i=0;i<50;i++) { if (predicate()) return; await new Promise(resolve=>setTimeout(resolve,1)); } assert.fail('cross-tab update not delivered'); };
  await waitFor(() => second.window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__()?.generation === committed.state.generation);
  assert.equal(second.api.readStoredArchivedEntries()[0].id,entry.id);
  const beforePending = await first.api.readArchiveStateFresh();
  const begun = await first.api.beginPendingArchiveIntents([{id:'synthetic-pending',action:'archive',entry:{id:'synthetic-pending',name:'Pending',cwd:'',archivedAt:123}}],beforePending.generation);
  await waitFor(() => second.window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__()?.generation === begun.state.generation);
  assert.equal(second.window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__().operations[0].sessionId,'synthetic-pending');
});

test('IndexedDB serializes competing tabs and never reuses an operation identity', async () => {
  const db = fakeIndexedDb();
  const first = createArchiveContext(db);
  const second = createArchiveContext(db);
  const [firstSnapshot, secondSnapshot] = await Promise.all([
    first.api.readArchiveStateFresh(),
    second.api.readArchiveStateFresh(),
  ]);

  const specA = [{ id: 'session-a', action: 'archive', entry: { id: 'session-a', name: 'A', cwd: '' } }];
  const specB = [{ id: 'session-b', action: 'archive', entry: { id: 'session-b', name: 'B', cwd: '' } }];
  const attempts = await Promise.allSettled([
    first.api.beginPendingArchiveIntents(specA, firstSnapshot.generation),
    second.api.beginPendingArchiveIntents(specB, secondSnapshot.generation),
  ]);

  assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter((item) => item.status === 'rejected').length, 1);

  const winner = attempts[0].status === 'fulfilled' ? first : second;
  const created = attempts.find((item) => item.status === 'fulfilled').value;
  const current = await winner.api.readArchiveStateFresh();
  assert.equal(current.operations.length, 1);
  const operation = current.operations[0];
  assert.equal(operation.operationId, 'archive-intent-1');

  const identity = new Map([[operation.sessionId, operation.operationId]]);
  assert.equal(await winner.api.setPendingArchiveOutcome(identity, 'verified'), true);
  assert.equal(await winner.api.clearPendingArchiveIntents(identity), true);

  const afterClear = await winner.api.readArchiveStateFresh();
  const next = await winner.api.beginPendingArchiveIntents(
    [{ id: 'session-next', action: 'archive', entry: { id: 'session-next', name: 'Next', cwd: '' } }],
    afterClear.generation,
  );
  assert.equal(next.versions.get('session-next'), 'archive-intent-2');
  assert.ok(created.state.generation < next.state.generation);
});

test('a 5xx response is unknown and never treated as proof of non-submission', async () => {
  const { api } = createArchiveContext(fakeIndexedDb(), fakeStorage(), async () => ({
    ok: false,
    status: 503,
  }));

  await assert.rejects(
    api.postArchiveOperations([{ id: 'session-a', expected: null, desired: { id: 'session-a' } }]),
    (error) => error.archiveOutcome === 'unknown',
  );
});

test('checking an unknown pending intent performs GET only and retains the intent', async () => {
  let gets = 0;
  let posts = 0;
  const fetch = async (_url, options = {}) => {
    if (options.method === 'POST') {
      posts += 1;
      throw new Error('unexpected POST');
    }
    gets += 1;
    return {
      ok: true,
      async json() {
        return { providers: {}, archivedSessions: [], archivedRevision: 0 };
      },
    };
  };
  const { api } = createArchiveContext(fakeIndexedDb(), fakeStorage(), fetch);
  const initial = await api.readArchiveStateFresh();
  const begun = await api.beginPendingArchiveIntents(
    [{ id: 'session-a', action: 'archive', entry: { id: 'session-a', name: 'A', cwd: '' } }],
    initial.generation,
  );
  await api.setPendingArchiveOutcome(begun.versions, 'unknown');

  const checked = await api.retryPendingArchiveIntents();
  const after = await api.readArchiveStateFresh();
  assert.equal(checked.checked, true);
  assert.equal(gets, 1);
  assert.equal(posts, 0);
  assert.equal(after.operations.length, 1);
  assert.equal(api.readStoredArchivedEntries().some((entry) => entry.id === 'session-a'), false);
});

test('legacy snapshot, base, and pending intent migrate without deleting or rewriting raw data', async () => {
  const legacy = {
    'pi-enh-session-archived': JSON.stringify([{ id: 'legacy-session', name: 'Legacy', cwd: '' }]),
    'pi-enh-session-archived-base-v1': JSON.stringify({ entries: [], revision: 7 }),
    'pi-enh-session-archived-rev': '7',
    'pi-enh-session-archived-intents-v1': JSON.stringify({
      sequence: 4,
      operations: {
        'legacy-session': { action: 'restore', version: 4, updatedAt: 123 },
      },
    }),
  };
  const storage = fakeStorage(legacy);
  const before = storage.snapshot();
  const { api } = createArchiveContext(fakeIndexedDb(), storage);

  const migrated = plain(await api.readArchiveStateFresh());
  assert.equal(migrated.snapshot.entries[0].id, 'legacy-session');
  assert.equal(migrated.base.revision, 7);
  assert.equal(migrated.operations.length, 1);
  assert.equal(migrated.operations[0].outcome, 'unknown');
  assert.equal(migrated.operations[0].operationId, 'archive-intent-5');
  assert.deepEqual(storage.snapshot(), before);
});


test('Pi batch archive component routes through the IndexedDB owner', async () => {
  const component = fs.readFileSync(path.join(__dirname, '../../components/SessionRowMenu.tsx'), 'utf8');
  assert.equal(component.includes('archiveSelectedSessions'), false);
  assert.equal(component.includes('__PI_ENH_ARCHIVE_SESSIONS__'), true);

  let remoteEntries = [];
  let revision = 0;
  let posts = 0;
  const fetch = async (_url, options = {}) => {
    if (options.method === 'POST') {
      posts += 1;
      const body = JSON.parse(options.body);
      for (const operation of body.operations) {
        if (operation.desired === null) remoteEntries = remoteEntries.filter((entry) => entry.id !== operation.id);
        else remoteEntries = [...remoteEntries.filter((entry) => entry.id !== operation.id), operation.desired];
      }
      revision += 1;
      return { ok: true, async json() { return { ok: true }; } };
    }
    return {
      ok: true,
      async json() {
        return { providers: {}, archivedSessions: clone(remoteEntries), archivedRevision: revision };
      },
    };
  };
  const { api, indexedDB } = createArchiveContext(fakeIndexedDb(), fakeStorage(), fetch);
  const result = await api.archiveSessions([
    { id: 'batch-a', name: 'Batch A', cwd: '/a', archivedAt: 100 },
    { id: 'batch-b', name: 'Batch B', cwd: '/b', archivedAt: 100 },
  ]);
  const records = plain([...indexedDB.records.values()]);
  assert.equal(result.ok, true);
  assert.equal(posts, 1);
  assert.equal(records[0].operations.length, 0);
  assert.deepEqual(remoteEntries.map((entry) => entry.id).sort(), ['batch-a', 'batch-b']);
});


test('pending archive does not hide its session before authoritative snapshot commit', () => {
  const start = source.indexOf('  async function performArchiveIntentMutation(inputSpecs) {');
  const commit = source.indexOf('const committed = await commitArchiveSnapshotAndBase(', start);
  const visibilityMarker = source.indexOf('markSessionAsRecentlyArchived(spec.id);', start);
  assert.ok(start >= 0 && commit > start);
  assert.ok(visibilityMarker > commit);
  const pendingProjection = sourcePart('  function applyPendingArchiveIntents(entries) {', '  function readStoredArchivedEntries()');
  assert.equal(pendingProjection.includes('result.unshift(operation.entry)'), false);
});


test('failed restore stays visible in the confirmed archive list and retry is GET-only', async () => {
  const entry = { id: 'restore-a', name: 'Restore A', cwd: '/restore-a', archivedAt: 123 };
  const storage = fakeStorage({
    'pi-enh-session-archived': JSON.stringify([entry]),
    'pi-enh-session-archived-base-v1': JSON.stringify({ entries: [entry], revision: 9 }),
    'pi-enh-session-archived-rev': '9',
    'pi-enh-recently-restored-archived-v1': JSON.stringify({ [entry.id]: Date.now() }),
  });
  let gets = 0;
  let posts = 0;
  const fetch = async (_url, options = {}) => {
    if (options.method === 'POST') {
      posts += 1;
      return { ok: false, status: 503 };
    }
    gets += 1;
    return {
      ok: true,
      async json() {
        return { providers: {}, archivedSessions: [entry], archivedRevision: 9 };
      },
    };
  };
  const { api } = createArchiveContext(fakeIndexedDb(), storage, fetch);
  const initial = await api.readArchiveStateFresh();
  const result = await api.performArchiveIntentMutation([
    { id: entry.id, action: 'restore', entry },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.pending, true);
  assert.equal(posts, 1);
  assert.equal(api.readStoredArchivedEntries().some((item) => item.id === entry.id), true);

  const checked = await api.retryPendingArchiveIntents();
  const state = plain(await api.readArchiveStateFresh());
  assert.equal(checked.checked, true);
  assert.equal(gets, 2);
  assert.equal(posts, 1);
  assert.equal(api.readStoredArchivedEntries().some((item) => item.id === entry.id), true);
  assert.equal(state.operations.length, 1);
  assert.equal(state.operations[0].outcome, 'unknown');
  assert.equal(initial.snapshot.entries[0].id, entry.id);
});


test('unknown archive fence uses the same stable identity as the original POST and releases only its own intent', async () => {
  const db = fakeIndexedDb(); let original; const calls=[];
  const fetch = async (url, options={}) => {
    calls.push([url,options.method || 'GET']);
    if (url === '/api/models-config') return {ok:true, json:async()=>({providers:{},archivedSessions:[],archivedRevision:5})};
    if (url === '/api/archive-operations') { original=JSON.parse(options.body).operations[0]; return {ok:false,status:503}; }
    if (url === '/api/archive-intent-fence') { const body=JSON.parse(options.body); assert.equal(body.id,original.id); assert.equal(body.archivedAt,original.desired.archivedAt); return {ok:true,json:async()=>({ok:true,...body,current:null,revision:5})}; }
    throw Error('unexpected path');
  };
  const {api,indexedDB}=createArchiveContext(db,fakeStorage(),fetch);
  const attempted=await api.archiveSessions([{id:'session-a',name:'A',cwd:'/a',archivedAt:123}]);assert.equal(attempted.pending,true);
  let state=plain(await api.readArchiveStateFresh());const op=state.operations[0];assert.equal(op.entry.archivedAt,original.desired.archivedAt);
  // A second tab can hold a separate pending operation; preserve it byte-for-byte.
  const record=indexedDB.records.get('archive');record.sequence++;record.generation++;record.operations.push({...clone(record.operations[0]),id:'session-b',sessionId:'session-b',operationId:'archive-intent-'+record.sequence,version:record.sequence,entry:{id:'session-b',name:'B',cwd:'/b',archivedAt:456}});indexedDB.records.set('archive',record);
  state=plain(await api.readArchiveStateFresh());const other=clone(state.operations[1]);
  const result=await api.fencePendingArchiveIntent('session-a',op.operationId);assert.equal(result.ok,true);
  state=plain(await api.readArchiveStateFresh());assert.deepEqual(state.operations,[other]);
  assert.equal(calls.filter(x=>x[0]==='/api/archive-operations').length,1);
});

test('fence receipt cannot clear a changed generation or a different intent', async () => {
 const db=fakeIndexedDb();let api;
 const fetch=async(url,options={})=>{
  if(url==='/api/models-config')return {ok:true,json:async()=>({providers:{},archivedSessions:[],archivedRevision:0})};
  if(url==='/api/archive-operations')return {ok:false,status:503};
  if(url==='/api/archive-intent-fence'){const body=JSON.parse(options.body);const record=db.records.get('archive');record.generation++;db.records.set('archive',record);return {ok:true,json:async()=>({ok:true,...body,current:null,revision:0})};}
  throw Error('unexpected');
 };
 ({api}=createArchiveContext(db,fakeStorage(),fetch));await api.archiveSessions([{id:'session-a',name:'A',cwd:'',archivedAt:123}]);
 let state=plain(await api.readArchiveStateFresh());assert.equal((await api.fencePendingArchiveIntent('session-a','wrong-id')).ok,false);
 assert.equal((await api.fencePendingArchiveIntent('session-a',state.operations[0].operationId)).ok,false);
 state=plain(await api.readArchiveStateFresh());assert.equal(state.operations.length,1);assert.equal(state.operations[0].outcome,'unknown');
});

test('recovery capability is shown only for the identity the server confirms', async () => {
  const calls=[];
  const {window}=createArchiveContext(fakeIndexedDb(),fakeStorage(),async (url,options={})=>{
    calls.push({url,options});const u=new URL(url,'http://fixture');
    return {ok:true,json:async()=>({available:u.searchParams.get('id')==='target' && u.searchParams.get('archivedAt')==='123'})};
  });
  assert.equal(await window.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__('other',123),false);
  assert.equal(await window.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__('target',124),false);
  assert.equal(await window.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__('target',123),true);
  assert(calls.every(x=>x.options.cache==='no-store'));
});

test('a nonempty authoritative archive receipt preserves the unknown intent and snapshot', async () => {
  const entry={id:'session-a',name:'A',cwd:'',archivedAt:123};
  const fetch=async(url,options={})=>{
    if(url==='/api/models-config')return {ok:true,json:async()=>({providers:{},archivedSessions:[],archivedRevision:0})};
    if(url==='/api/archive-operations')return {ok:false,status:503};
    if(url==='/api/archive-intent-fence'){const body=JSON.parse(options.body);return {ok:true,json:async()=>({ok:true,...body,current:entry,revision:3})};}
    throw Error('unexpected');
  };
  const {api}=createArchiveContext(fakeIndexedDb(),fakeStorage(),fetch);
  await api.archiveSessions([entry]);const before=plain(await api.readArchiveStateFresh());
  const result=await api.fencePendingArchiveIntent(entry.id,before.operations[0].operationId);
  const after=plain(await api.readArchiveStateFresh());
  assert.equal(result.ok,false);assert.deepEqual(after.operations,before.operations);assert.deepEqual(after.snapshot,before.snapshot);assert.equal(after.generation,before.generation);
});
