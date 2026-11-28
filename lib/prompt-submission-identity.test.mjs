import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';

test('same requestId remains independent across session identities in the storage fallback',async t=>{
 const oldWindow=globalThis.window,oldDB=globalThis.indexedDB,disk=new Map();
 globalThis.window={sessionStorage:{getItem:k=>disk.get(k)??null,setItem:(k,v)=>disk.set(k,v),removeItem:k=>disk.delete(k)}};
 delete globalThis.indexedDB;
 t.after(()=>{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldDB});
 const store=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 const a={sessionId:'A',requestId:'same-id',message:'A original',images:[{data:'QQ==',mimeType:'image/png'}],status:'sending',createdAt:1};
 const b={sessionId:'B',requestId:'same-id',message:'B original',images:[{data:'Qg==',mimeType:'image/png'}],status:'sending',createdAt:2};
 await store.retainPromptSubmission(a);await store.retainPromptSubmission(b);
 assert.deepEqual(store.getPendingPromptSubmissions().map(x=>x.sessionId),['A','B']);
 store.releasePromptSubmission('same-id');store.markPromptSubmissionUncertain('same-id');
 assert.deepEqual(store.getPendingPromptSubmissions().map(x=>x.status),['sending','sending'],'unscoped ambiguous update must fail closed');
 store.reconcilePromptSubmission('same-id',{status:'accepted'},'A');
 assert.deepEqual(store.getPendingPromptSubmissions().map(x=>x.status),['accepted','sending']);
 await assert.rejects(store.retainPromptSubmission({...b,message:'new conflicting B'}),/identity already exists/);
 assert.equal(store.getPendingPromptSubmissions()[1].message,'B original');
 store.markPromptSubmissionsRecalled(['same-id'],true,'B');
 assert.deepEqual(store.getPendingPromptSubmissions().map(x=>x.status),['accepted','recalled']);
 store.reconcilePromptSubmission('same-id',{status:'committed'},'A');
 store.mergeServerPromptSubmissions([a,b]);
 assert.deepEqual(store.getPendingPromptSubmissions().map(x=>[x.sessionId,x.status,x.message,x.images[0].data]),[['B','recalled','B original','Qg==']]);
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 assert.deepEqual(fresh.getPendingPromptSubmissions().map(x=>[x.sessionId,x.message,x.images[0].data]),[['B','B original','Qg==']]);
});

test('an unscoped early terminal receipt cannot suppress a later original',async t=>{
 const oldWindow=globalThis.window,oldDB=globalThis.indexedDB,disk=new Map();globalThis.window={sessionStorage:{getItem:k=>disk.get(k)??null,setItem:(k,v)=>disk.set(k,v),removeItem:k=>disk.delete(k)}};delete globalThis.indexedDB;t.after(()=>{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldDB});
 const store=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 store.reconcilePromptSubmission('equal-id',{status:'committed'});
 store.mergeServerPromptSubmissions([{sessionId:'B',requestId:'equal-id',message:'must remain',status:'accepted',createdAt:1}]);
 assert.equal(store.getPendingPromptSubmissions()[0].message,'must remain');
});

test('Codex terminal receipt must match the local client attempt before releasing its original',async t=>{
 const oldWindow=globalThis.window,oldDB=globalThis.indexedDB,disk=new Map();globalThis.window={sessionStorage:{getItem:k=>disk.get(k)??null,setItem:(k,v)=>disk.set(k,v),removeItem:k=>disk.delete(k)}};delete globalThis.indexedDB;t.after(()=>{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldDB});
 const store=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 const requestId='reused-request-id',clientAttemptId='a'.repeat(32),otherAttemptId='b'.repeat(32),sessionId='codex:owner';
 const row={sessionId,requestId,clientAttemptId,message:'current generation original',status:'sending',createdAt:1};
 await store.retainPromptSubmission(row);
 store.reconcilePromptSubmission(requestId,{status:'committed'},sessionId);
 assert.equal(store.getPendingPromptSubmissions()[0].status,'uncertain','identity-less legacy receipt cannot converge the Codex row');
 store.reconcilePromptSubmission(requestId,{status:'committed',clientAttemptId:otherAttemptId},sessionId);
 assert.equal(store.getPendingPromptSubmissions()[0].clientAttemptId,clientAttemptId,'another generation cannot release the backup');
 store.releasePromptSubmission(requestId,sessionId,otherAttemptId);
 assert.equal(store.getPendingPromptSubmissions().length,1,'explicit release also requires the exact attempt');
 store.reconcilePromptSubmission(requestId,{status:'committed',clientAttemptId},sessionId);
 assert.equal(store.getPendingPromptSubmissions().length,0,'the exact receipt can retire its own generation');
});

test('legacy Codex backups without client attempt identity remain compatible but cannot auto-delete',async t=>{
 const oldWindow=globalThis.window,oldDB=globalThis.indexedDB,disk=new Map();globalThis.window={sessionStorage:{getItem:k=>disk.get(k)??null,setItem:(k,v)=>disk.set(k,v),removeItem:k=>disk.delete(k)}};delete globalThis.indexedDB;t.after(()=>{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldDB});
 const store=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 const row={sessionId:'codex:legacy',requestId:'old-request',message:'legacy original retained',status:'accepted',createdAt:1};
 await store.retainPromptSubmission(row);
 store.reconcilePromptSubmission(row.requestId,{status:'committed'},row.sessionId);
 store.releasePromptSubmission(row.requestId,row.sessionId);
 assert.equal(store.getPendingPromptSubmissions()[0].message,row.message);
 assert.equal(store.getPendingPromptSubmissions()[0].status,'uncertain');
});
