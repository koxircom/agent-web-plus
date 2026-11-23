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
