import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const idbModule = process.env.AWP_TEST_FAKE_INDEXEDDB ?? '../../test-tools/node_modules/fake-indexeddb/build/esm/index.js';
const { IDBFactory } = await import(idbModule);
const createStore = () => createJiti(import.meta.url,{moduleCache:false,tsconfigPaths:true}).import('./prompt-submissions.ts');
const { observedPromptRequestIds } = await createJiti(import.meta.url,{tsconfigPaths:true}).import('./prompt-observation.ts');

test('Pi observed entry survives refresh and never deletes the retained original',async t=>{
 const before={indexedDB:globalThis.indexedDB,window:globalThis.window};const values=new Map();
 globalThis.indexedDB=new IDBFactory();
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)}};
 t.after(()=>{for(const key of Object.keys(before)){if(before[key]===undefined)delete globalThis[key];else globalThis[key]=before[key]}});
 const original={sessionId:'pi-session-a',requestId:'pi-request-a',message:'合成原文',images:[{data:'eA==',mimeType:'image/png'}],status:'unconfirmed',createdAt:1,streamingBehavior:'followUp'};
 const message={role:'user',content:[{type:'text',text:original.message},{type:'image',...original.images[0]}]};
 const store=await createStore();await store.retainPromptSubmission(original);
 await store.recordObservedPiUserEntry('another-session',original.requestId,'entry-a',message);
 await store.recordObservedPiUserEntry(original.sessionId,original.requestId,'entry-a',{role:'user',content:'错误内容'});
 assert.equal(store.getPendingPromptSubmissions()[0].observedEntryId,undefined);
 await store.recordObservedPiUserEntry(original.sessionId,original.requestId,'entry-a',message);
 // Simulate an old v3 tab writing the original row from its older schema.
 const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('pi-web-prompt-submissions-v1',3);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
 const oldWrite=async change=>new Promise((resolve,reject)=>{const tx=db.transaction('submissions','readwrite'),os=tx.objectStore('submissions'),all=os.getAll();all.onsuccess=()=>{const originalRow=all.result.find(x=>x.message===original.message);assert.ok(originalRow);delete originalRow.observedEntryId;delete originalRow.observedEntryConflict;os.put(change(originalRow))};tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)});
 await oldWrite(row=>row);
 const reloaded=await createStore();await reloaded.waitForPromptSubmissionRestore();
 const row=reloaded.getPendingPromptSubmissions()[0];
 assert.equal(row.observedEntryId,'entry-a');assert.equal(row.status,'unconfirmed');assert.deepEqual(row.images,original.images);
 const snapshot={sessionId:original.sessionId,context:{messages:[message],entryIds:['entry-a']}};
 assert.deepEqual(observedPromptRequestIds([row],snapshot,original.sessionId),[original.requestId]);
 await reloaded.recordObservedPiUserEntry(original.sessionId,original.requestId,'entry-b',message);
 const conflict=await createStore();await conflict.waitForPromptSubmissionRestore();
 const retained=conflict.getPendingPromptSubmissions()[0];
 assert.equal(retained.observedEntryConflict,true);
 assert.deepEqual(observedPromptRequestIds([retained],snapshot,original.sessionId),[]);
 // A damaged proof cannot turn a conflict into successful observation.
 await new Promise((resolve,reject)=>{const tx=db.transaction('submissions','readwrite'),os=tx.objectStore('submissions'),all=os.getAll();all.onsuccess=()=>{const proof=all.result.find(x=>x.fingerprint);assert.ok(proof);os.put({...proof,conflict:'true'})};tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)});
 const damaged=await createStore();await damaged.waitForPromptSubmissionRestore();
 assert.equal(damaged.getPendingPromptSubmissions()[0].observedEntryId,undefined);
 await damaged.recordObservedPiUserEntry(original.sessionId,original.requestId,'entry-a',message);
 const damagedWrite=await createStore();await damagedWrite.waitForPromptSubmissionRestore();
 assert.equal(damagedWrite.getPendingPromptSubmissions()[0].observedEntryConflict,true);
 // An orphan proof must not attach to another original with reused identifiers.
 await oldWrite(row=>({...row,message:'另一条原文'}));
 const replaced=await createStore();await replaced.waitForPromptSubmissionRestore();
 assert.equal(replaced.getPendingPromptSubmissions()[0].observedEntryId,undefined);
 db.close();
});
