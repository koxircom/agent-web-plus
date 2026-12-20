import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createJiti } from 'jiti';
import { IDBFactory } from '../../test-tools/node_modules/fake-indexeddb/build/esm/index.js';

const createStore = () => createJiti(import.meta.url, { moduleCache: false }).import('./prompt-submissions.ts');
function makeRow(index) {
  return { requestId: randomUUID(), clientAttemptId: randomUUID().replaceAll('-', ''), sessionId: 'codex:isolated-session', message: `original ${index}`,
    images: [{ data: 'eA==', mimeType: 'image/png' }], streamingBehavior: 'followUp',
    status: 'accepted', createdAt: index };
}
function fixture(t) {
  const before = { indexedDB: globalThis.indexedDB, window: globalThis.window, fetch: globalThis.fetch };
  const values = new Map();
  globalThis.indexedDB = new IDBFactory();
  globalThis.window = { addEventListener() {}, removeEventListener() {}, sessionStorage: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key),
  } };
  t.after(() => { for (const key of Object.keys(before)) {
    if (before[key] === undefined) delete globalThis[key]; else globalThis[key] = before[key];
  } });
  return values;
}
function verifyFixture(rows) {
  const originals = new Map(rows.map(row => [row.requestId, row]));
  return async (url, init) => {
    const command = JSON.parse(init.body), row = originals.get(command.requestId);
    const verified = Boolean(row && url === `/api/agent/${encodeURIComponent(row.sessionId)}`
      && command.type === 'verify_delivered_original' && command.original.message === row.message
      && command.original.clientAttemptId === row.clientAttemptId
      && JSON.stringify(command.original.images) === JSON.stringify(row.images)
      && command.original.streamingBehavior === row.streamingBehavior);
    return new Response(JSON.stringify({ verified }), { headers: { 'content-type': 'application/json' } });
  };
}
async function overwriteDisk(tabId, row) {
  await new Promise((resolve, reject) => {
    const open = indexedDB.open('pi-web-prompt-submissions-v1');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => { const db = open.result, tx = db.transaction('submissions', 'readwrite');
      tx.objectStore('submissions').put({ ...row, key: JSON.stringify([tabId, row.sessionId, row.requestId]), tabId });
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

test('exact delivery proof retains all originals and new admission remains available after reload', async t => {
  fixture(t); const rows = Array.from({ length: 20 }, (_, i) => makeRow(i)); globalThis.fetch = verifyFixture(rows);
  const store = await createStore();
  for (const row of rows) { await store.retainPromptSubmission(row); store.markObservedPromptTerminal(row.requestId, row.sessionId, row.clientAttemptId); }
  const next = { ...makeRow(21), status: 'sending' };
  globalThis.fetch = async () => { throw Error('offline'); };
  assert.deepEqual(await store.certifyDeliveredPromptCapacity(rows[0]), { verified: false, capacityCertified: false });
  globalThis.fetch = verifyFixture(rows);
  assert.equal((await store.certifyDeliveredPromptCapacity({ ...rows[0], message: 'different original' })).capacityCertified, false);
  assert.equal((await store.certifyDeliveredPromptCapacity({ ...rows[0], images: [{ data:'eQ==', mimeType:'image/png' }] })).capacityCertified, false);
  assert.equal((await store.certifyDeliveredPromptCapacity({ ...rows[0], status: 'staged' })).capacityCertified, false);
  assert.equal((await store.certifyDeliveredPromptCapacity(rows[0])).capacityCertified, true);
  await store.retainPromptSubmission(next);
  assert.equal(store.getPendingPromptSubmissions().length, 21);
  assert.deepEqual(store.getPendingPromptSubmissions().find(row => row.requestId === rows[0].requestId).images, rows[0].images);
  const fresh = await createStore(); await fresh.waitForPromptSubmissionRestore();
  assert.equal((await fresh.certifyDeliveredPromptCapacity(rows[0])).capacityCertified, true);
  assert.equal((await fresh.certifyDeliveredPromptCapacity(rows[1])).capacityCertified, true);
  await fresh.retainPromptSubmission({ ...next, requestId: randomUUID() });
  assert.equal(fresh.getPendingPromptSubmissions().length, 22);
});

test('changed durable original during proof cannot borrow a delivery certificate', async t => {
  const values = fixture(t), row = makeRow(1), store = await createStore(); await store.retainPromptSubmission(row);
  let finish; const response = new Promise(resolve => { finish = resolve; });
  globalThis.fetch = async () => response;
  const pending = store.certifyDeliveredPromptCapacity(row);
  await new Promise(resolve => setTimeout(resolve, 10));
  await overwriteDisk(values.get('pi-web:prompt-submissions-tab-v1'), { ...row, images: [{ data:'eQ==', mimeType:'image/png' }] });
  finish(new Response(JSON.stringify({ verified: true }), { headers: { 'content-type':'application/json' } }));
  assert.deepEqual(await pending, { verified: true, capacityCertified: false });
});

test('release while the proof is pending cannot grant admission capacity', async t => {
  fixture(t); const row = makeRow(1), store = await createStore(); await store.retainPromptSubmission(row);
  let finish; globalThis.fetch = async () => new Promise(resolve => { finish = resolve; });
  const pending = store.certifyDeliveredPromptCapacity(row);
  while (!finish) await new Promise(resolve => setTimeout(resolve, 1));
  store.releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId);
  finish(new Response(JSON.stringify({ verified: true }), { headers: { 'content-type': 'application/json' } }));
  assert.deepEqual(await pending, { verified: true, capacityCertified: false });
});

test('legacy Codex original uses read-only content proof and remains stored', async t => {
  fixture(t);const row=makeRow(1);delete row.clientAttemptId;const store=await createStore();await store.retainPromptSubmission(row);
  let calls=0;globalThis.fetch=async(_url,init)=>{calls++;assert.equal(JSON.parse(init.body).original.clientAttemptId,undefined);return new Response(JSON.stringify({verified:true}),{headers:{'content-type':'application/json'}})};
  assert.deepEqual(await store.certifyDeliveredPromptCapacity(row),{verified:true,capacityCertified:true});
  assert.equal(calls,1);
  store.releasePromptSubmission(row.requestId,row.sessionId);
  assert.equal(store.getPendingPromptSubmissions().some(item=>item.requestId===row.requestId),true);
});

test('two concurrent submissions retain both originals', async t => {
  fixture(t); const rows = Array.from({ length: 20 }, (_, i) => makeRow(i)); globalThis.fetch = verifyFixture(rows);
  const store = await createStore(); for (const row of rows) await store.retainPromptSubmission(row);
  assert.equal((await store.certifyDeliveredPromptCapacity(rows[0])).capacityCertified, true);
  const result = await Promise.allSettled([21, 22].map(i => store.retainPromptSubmission({ ...makeRow(i), status: 'sending' })));
  assert.equal(result.filter(item => item.status === 'fulfilled').length, 2);
  assert.equal(store.getPendingPromptSubmissions().length, 22);
});

test('a verified Pi original frees one slot without deleting or replaying any retained backup', async t => {
  fixture(t);
  const rows=Array.from({length:20},(_,i)=>({...makeRow(i),sessionId:'pi-isolated-session',clientAttemptId:undefined,status:'uncertain'}));
  const store=await createStore();for(const row of rows)await store.retainPromptSubmission(row);
  const next={...makeRow(21),sessionId:'pi-isolated-session',clientAttemptId:undefined,status:'sending'};
  let proofs=0;globalThis.fetch=async(_url,init)=>{proofs++;const body=JSON.parse(init.body);return Response.json({verified:body.original.message===rows[0].message&&JSON.stringify(body.original.images)===JSON.stringify(rows[0].images)})};
  assert.equal((await store.certifyDeliveredPromptCapacity({...rows[0],images:[{data:'eQ==',mimeType:'image/png'}]})).capacityCertified,false);
  assert.equal((await store.certifyDeliveredPromptCapacity(rows[0])).capacityCertified,true);
  await store.retainPromptSubmission(next);
  assert.equal(store.getPendingPromptSubmissions().length,21);
  assert.deepEqual(store.getPendingPromptSubmissions().find(row=>row.requestId===rows[0].requestId).images,rows[0].images);
  assert.equal(proofs,2);
  const fresh=await createStore();await fresh.waitForPromptSubmissionRestore();
  await fresh.retainPromptSubmission({...next,requestId:randomUUID()});
  assert.equal(fresh.getPendingPromptSubmissions().length,22);
});

test('Pi recalled or unverifiable file attachments never qualify for the delivered slot', async t => {
  fixture(t);const store=await createStore();let calls=0;globalThis.fetch=async()=>{calls++;return Response.json({verified:true})};
  const base={...makeRow(1),sessionId:'pi-isolated-session',clientAttemptId:undefined,status:'uncertain'};
  for(const row of [ {...base,status:'recalled'}, {...base,requestId:randomUUID(),composerRecoveryMemoryOnly:true},
    {...base,requestId:randomUUID(),composerRecovery:{text:'file',files:[{id:'f',name:'file',size:1,type:'text/plain',status:'uploaded'}]}} ]) {
    await store.retainPromptSubmission(row);
    assert.equal((await store.certifyDeliveredPromptCapacity(row)).capacityCertified,false);
  }
  assert.equal(calls,0);
});

test('Pi recall during a delayed proof cannot grant a delivered slot', async t => {
  fixture(t);const row={...makeRow(1),sessionId:'pi-isolated-session',clientAttemptId:undefined,status:'uncertain'};
  const store=await createStore();await store.retainPromptSubmission(row);
  let finish;globalThis.fetch=async()=>new Promise(resolve=>{finish=resolve});
  const pending=store.certifyDeliveredPromptCapacity(row);
  while(!finish)await new Promise(resolve=>setTimeout(resolve,1));
  store.markPromptSubmissionsRecalled([row.requestId],false,row.sessionId);
  finish(Response.json({verified:true}));
  assert.equal((await pending).capacityCertified,false);
  assert.equal(store.getPendingPromptSubmissions().find(item=>item.requestId===row.requestId)?.status,'recalled');
});
