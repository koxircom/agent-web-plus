import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJiti } from 'jiti';
const { createPromptDeliveryStore } = await createJiti(import.meta.url, { alias: { '@': process.cwd(), 'server-only': 'next/dist/compiled/server-only/empty.js' } }).import('../lib/prompt-delivery.ts');
const hash = x => createHash('sha256').update(x).digest('hex');
const command = { type: 'prompt', clientAttemptId: randomUUID().replaceAll('-', ''), message: 'synthetic', images: [{ type: 'image', data: 'eA==', mimeType: 'image/png' }] };
const make = t => { const dir = mkdtempSync(join(tmpdir(), 'awp-attempt-')); t.after(() => rmSync(dir, { recursive: true, force: true })); const sid = 'codex:' + randomUUID(), requestId = randomUUID(); return { dir, sid, requestId, store: createPromptDeliveryStore(dir), path: join(dir, 'state', 'prompt-deliveries-v1', hash(sid), hash(requestId) + '.json') }; };
test('attempt is stored before dispatch, reused on HTTP retry and retained after commit', async t => {
 const { sid, requestId, store } = make(t); store.stage(sid, requestId, command); const attempt = store.nativeAttempt(sid, requestId); assert.match(attempt, /^[a-f0-9-]{36}$/); let calls=0;
 await store.run(sid, requestId, command, async actual => { calls++; assert.equal(actual, attempt); });
 await store.run(sid, requestId, command, async () => { calls++; }); assert.equal(calls,1); assert.equal(store.nativeAttempt(sid, requestId),attempt);
 await store.commit(sid, requestId, { handled:true, nativeAttemptId:attempt, clientAttemptId:command.clientAttemptId }); assert.equal(store.receipt(sid, requestId).status,'committed'); assert.equal(store.nativeAttempt(sid, requestId),attempt);
});
test('a stale native attempt cannot commit another row and legacy staged records do not dispatch', async t => {
 const { sid, requestId, store, path } = make(t); store.stage(sid, requestId, command); const first=store.nativeAttempt(sid,requestId); await store.run(sid,requestId,command,async()=>{});
 const row=JSON.parse(readFileSync(path,'utf8')); row.nativeAttemptId=randomUUID(); writeFileSync(path,JSON.stringify(row)); await assert.rejects(store.commit(sid,requestId,{handled:true,nativeAttemptId:first,clientAttemptId:command.clientAttemptId}),/not bound/);assert.equal(store.pending(sid).length,1);
 row.receipt={status:'staged'}; delete row.nativeAttemptId; writeFileSync(path,JSON.stringify(row));let calls=0;await store.run(sid,requestId,command,async()=>{calls++});assert.equal(calls,0);assert.equal(store.receipt(sid,requestId).status,'staged');
});
test('late accept, unknown, recall and cancellation cannot mutate a replacement attempt', async t => {
 const { sid, requestId, store, path }=make(t);await store.run(sid,requestId,command,async()=>{});const first=store.nativeAttempt(sid,requestId);
 const row=JSON.parse(readFileSync(path,'utf8'));row.nativeAttemptId=randomUUID();row.receipt={status:'pending'};writeFileSync(path,JSON.stringify(row));
 for(const mutate of [()=>store.accept(sid,requestId,first),()=>store.unconfirmed(sid,requestId,first),()=>store.recall(sid,requestId,undefined,first),()=>store.cancel(sid,requestId,first)])assert.throws(mutate,/not bound/);
 assert.equal(store.receipt(sid,requestId).status,'pending');assert.equal(store.pending(sid)[0].message,command.message);assert.deepEqual(store.pending(sid)[0].images,command.images);
});
test('a failed old execution cannot overwrite a replacement attempt', async t => {
 const { sid, requestId, store, path }=make(t);let release, started;const ready=new Promise(r=>{started=r});const gate=new Promise(r=>{release=r});const running=store.run(sid,requestId,command,async()=>{started();await gate;throw Error('old execution failed')});await ready;
 const row=JSON.parse(readFileSync(path,'utf8'));row.nativeAttemptId=randomUUID();writeFileSync(path,JSON.stringify(row));release();await assert.rejects(running,/ownership changed/);assert.equal(store.receipt(sid,requestId).status,'pending');assert.equal(store.pending(sid)[0].message,command.message);
});
test('a replacement attempt cannot join an older in-flight promise with the same request ID', async t => {
 const { sid, requestId, store, path }=make(t);let release, started;const ready=new Promise(r=>{started=r});const gate=new Promise(r=>{release=r});const running=store.run(sid,requestId,command,async()=>{started();await gate;return 'old'});await ready;
 const row=JSON.parse(readFileSync(path,'utf8'));row.nativeAttemptId=randomUUID();writeFileSync(path,JSON.stringify(row));let duplicateCalls=0;await assert.rejects(store.run(sid,requestId,command,async()=>{duplicateCalls++}),/ownership changed/);release();await assert.rejects(running,/ownership changed/);assert.equal(duplicateCalls,0);assert.equal(store.receipt(sid,requestId).status,'pending');assert.equal(store.pending(sid)[0].message,command.message);
});
test('same request and content with a different browser attempt is not a retry', async t => {
 const {sid,requestId,store}=make(t);let calls=0;await store.run(sid,requestId,command,async()=>{calls++});const other={...command,clientAttemptId:randomUUID().replaceAll('-','')};await assert.rejects(store.run(sid,requestId,other,async()=>{calls++}),/belongs/);assert.equal(calls,1);assert.equal(store.pending(sid)[0].clientAttemptId,command.clientAttemptId);
});
test('Codex clients without a browser attempt cannot stage or dispatch', async t => {
 const {sid,requestId,store}=make(t);const old={...command};delete old.clientAttemptId;assert.throws(()=>store.stage(sid,requestId,old),/刷新/);let called=false;await assert.rejects(store.run(sid,requestId,old,async()=>{called=true}),/刷新/);assert.equal(called,false);assert.equal(store.receipt(sid,requestId).status,'unknown');
});
test('staged recall and restored-draft acknowledgement require the owning browser attempt', t => {
 const {sid,requestId,store}=make(t);store.stage(sid,requestId,command);const other=randomUUID().replaceAll('-','');assert.throws(()=>store.recallStaged(sid,requestId,other),/not bound/);assert.equal(store.receipt(sid,requestId).status,'staged');assert.equal(store.recallStaged(sid,requestId,command.clientAttemptId).status,'recalled');assert.throws(()=>store.acknowledgeRecall(sid,requestId,other),/not bound/);assert.equal(store.receipt(sid,requestId).status,'recalled');store.acknowledgeRecall(sid,requestId,command.clientAttemptId);assert.equal(store.receipt(sid,requestId).status,'cancelled');assert.equal(store.clientAttempt(sid,requestId),command.clientAttemptId);
});
test('status transitions require both identities and accept the matching owner', async t => {
 const {sid,requestId,store,path}=make(t);let release,started;const ready=new Promise(r=>{started=r}),gate=new Promise(r=>{release=r});const pending=store.run(sid,requestId,command,async()=>{started();await gate});await ready;const native=store.nativeAttempt(sid,requestId),other=randomUUID().replaceAll('-','');
 for(const mutate of [()=>store.accept(sid,requestId,native,other),()=>store.unconfirmed(sid,requestId,native,other),()=>store.cancel(sid,requestId,native,other),()=>store.recall(sid,requestId,undefined,native,other)])assert.throws(mutate,/not bound/);assert.equal(store.receipt(sid,requestId).status,'pending');store.accept(sid,requestId,native,command.clientAttemptId);assert.equal(store.receipt(sid,requestId).status,'accepted');release();await pending;store.unconfirmed(sid,requestId,native,command.clientAttemptId);assert.equal(store.receipt(sid,requestId).status,'unconfirmed');assert.equal(JSON.parse(readFileSync(path,'utf8')).command.message,command.message);
});
test('a mismatched stored command identity cannot authenticate the original', async t => {
 const {sid,requestId,store,path}=make(t);await store.run(sid,requestId,command,async()=>{});assert.equal(store.matchesDurableOriginal(sid,requestId,command),true);const row=JSON.parse(readFileSync(path,'utf8'));row.command.clientAttemptId=randomUUID().replaceAll('-','');writeFileSync(path,JSON.stringify(row));assert.equal(store.matchesDurableOriginal(sid,requestId,command),false);assert.equal(store.pending(sid).length,1);
});
