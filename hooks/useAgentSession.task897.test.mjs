import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import ts from 'typescript';import {createJiti} from 'jiti';
const source=readFileSync(new URL('./useAgentSession.ts',import.meta.url),'utf8');const file=ts.createSourceFile('hook.ts',source,ts.ScriptTarget.Latest,true);
function callback(name,scope){let node;function walk(n){if(ts.isVariableDeclaration(n)&&n.name.getText(file)===name)node=n;ts.forEachChild(n,walk);}walk(file);assert(node);const js=ts.transpileModule('('+node.initializer.arguments[0].getText(file)+')',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText.trim().replace(/;$/,'');return new Function('scope','with(scope){return '+js+'}')(scope);}
for(const status of ['committed','cancelled','handoff'])for(const manual of [false,true])test('actual current receipt callback retains '+status+' manual='+manual,async()=>{
 const row={sessionId:'synthetic',requestId:'synthetic-request',message:'retained',images:[{data:'eA==',mimeType:'image/png'}]};let deleted=0,posts=0,refreshes=0;
 const scope={readPromptReceipt:async()=>({status}),getPendingPromptSubmissions:()=>[row],releasePromptSubmission:()=>deleted++,reconcileObservedPromptSubmission:()=>{},sessionHookMountedRef:{current:true},sessionIdRef:{current:'synthetic'},maintainEventsConnected:()=>{},promoteNewSession:()=>{},loadSession:async()=>refreshes++,reconcileAgentState:async()=>{},sendAgentCommand:()=>posts++,addNotice:()=>{},isPromptRejectedError:()=>false};
 await callback('confirmPendingSubmission',scope)(row,true,manual);assert.equal(deleted,0);assert.equal(posts,0);assert.equal(refreshes,status==='committed'?1:0);assert.equal(row.images[0].data,'eA==');
});
for(const status of ['rejected','recalled','staged','accepted','unknown'])test('conflicting '+status+' cannot restore or release after a terminal observation',async()=>{
 const row={sessionId:'synthetic',requestId:'synthetic-request',message:'retained',images:[{data:'eA==',mimeType:'image/png'}],status:'uncertain',terminalObserved:true};let effects=0,notices=0;
 const scope={readPromptReceipt:async()=>({status}),getPendingPromptSubmissions:()=>[row],releasePromptSubmission:()=>effects++,reconcilePromptSubmission:()=>effects++,markPromptSubmissionsRecalled:()=>effects++,sendAgentCommand:()=>effects++,handleRestoreRecall:()=>effects++,restoreRejectedIdentity:()=>effects++,sessionIdRef:{current:'synthetic'},addNotice:()=>notices++,isPromptRejectedError:()=>false};
 await callback('confirmPendingSubmission',scope)(row,true,true);assert.equal(effects,0);assert.equal(notices,1);assert.equal(row.images[0].data,'eA==');
});
test('event and cross-session observers use guarded helper; helper never deletes terminal originals',async()=>{
 assert(source.includes('reconcileObservedPromptSubmission(requestId, { status: receipt.status }, sid)'));
 assert(source.includes('reconcileObservedPromptSubmission(row.requestId, receipt, row.sessionId)'));
 const jiti=createJiti(import.meta.url,{alias:{'@':process.cwd()}});const store=await jiti.import('../lib/prompt-submissions.ts');const helper=await jiti.import('../lib/prompt-observer-reconciliation.ts');
 const old=globalThis.window;const data=new Map();globalThis.window={sessionStorage:{getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}};
 try {for(const status of ['committed','cancelled','handoff']){
  const id='synthetic-'+status;await store.retainPromptSubmission({sessionId:'S',requestId:id,message:'same',images:[{data:'eA==',mimeType:'image/png'}],status:'uncertain',createdAt:Date.now()});
  helper.reconcileObservedPromptSubmission(id,{status},'S');assert(store.getPendingPromptSubmissions().some(r=>r.requestId===id));store.releasePromptSubmission(id,'S');
 }}finally{globalThis.window=old;}
});
