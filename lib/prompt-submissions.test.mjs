import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const jiti=createJiti(import.meta.url,{moduleCache:true});
const store=await jiti.import('./prompt-submissions.ts');
const client=await jiti.import('./agent-client.ts');
const entries=new Map();
const storage={getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v),removeItem:k=>entries.delete(k)};
const cleanup=()=>{for(const row of store.getPendingPromptSubmissions())store.releasePromptSubmission(row.requestId);};
const response=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
function setup(t){const oldFetch=globalThis.fetch,oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB;globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:storage};delete globalThis.indexedDB;t.after(()=>{cleanup();globalThis.fetch=oldFetch;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});}
test('lost acceptance response is recovered by read-only receipt without resending',async t=>{
 setup(t);let posts=0,reads=0;
 globalThis.fetch=async(url,init)=>{if(init?.method==='POST'){posts++;const sent=JSON.parse(init.body);assert.match(sent.requestId,/^[a-f0-9]{32}$/);assert.equal(store.getPendingPromptSubmissions().length,1);throw TypeError('reset after admission');}reads++;return response({status:'committed',entryId:'saved-user'});};
 await client.sendAgentCommand('A',{type:'prompt',message:'已被接收'});assert.equal(posts,1);assert.equal(reads,1);assert.equal(store.getPendingPromptSubmissions().length,0);
});
test('request never reaching server remains visible with images and survives a fresh module load',async t=>{
 setup(t);let posts=0;const images=[{data:'eA==',mimeType:'image/png'}];
 globalThis.fetch=async(url,init)=>{if(init?.method==='POST'){posts++;throw TypeError('offline before dispatch');}return response({status:'unknown'});};
 await assert.rejects(client.sendAgentCommand('A',{type:'prompt',message:'不能丢失的引导',images}),/offline/);
 const rows=store.getPendingPromptSubmissions();assert.equal(rows.length,1);assert.equal(rows[0].status,'uncertain');assert.deepEqual(rows[0].images,images);
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 assert.equal(fresh.getPendingPromptSubmissions()[0].message,'不能丢失的引导');assert.deepEqual(fresh.getPendingPromptSubmissions()[0].images,images);assert.equal(posts,1);
});
test('negative receipt after lost response retains the original without resending',async t=>{
 setup(t);let posts=0,reads=0;
 globalThis.fetch=async(url,init)=>{if(init?.method==='POST'){posts++;throw TypeError('lost rejection');}reads++;return response({status:'rejected',error:'model unavailable'});};
 await assert.rejects(client.sendAgentCommand('A',{type:'prompt',message:'退回输入框'}),e=>client.isPromptRejectedError(e)&&e.message==='model unavailable');
 const rows=store.getPendingPromptSubmissions();assert.equal(rows.length,1);assert.equal(rows[0].message,'退回输入框');assert.equal(rows[0].status,'uncertain');assert.equal(posts,1);assert.equal(reads,1);
});
test('HTML success response is not mistaken for acceptance',async t=>{
 setup(t);globalThis.fetch=async(url,init)=>init?.method==='POST'?new Response('<html>proxy</html>'):response({status:'unknown'});
 await assert.rejects(client.sendAgentCommand('A',{type:'prompt',message:'保留'}),/未确认/);assert.equal(store.getPendingPromptSubmissions().length,1);
});
test('failed local and server backups reject before any prompt dispatch',async t=>{
 setup(t);const types=[];const original=storage.setItem;storage.setItem=()=>{throw Error('QuotaExceededError');};t.after(()=>storage.setItem=original);
 globalThis.fetch=async(_url,init)=>{types.push(JSON.parse(init.body).type);throw Error('server unavailable');};
 await assert.rejects(client.sendAgentCommand('A',{type:'prompt',message:'大附件'}),e=>client.isPromptRejectedError(e));assert.deepEqual(types,['stage_prompt','stage_prompt']);assert.equal(store.getPendingPromptSubmissions().length,0);
});
test('more than 20 originals can be retained without evicting earlier entries',async t=>{
 setup(t);
 const rows=[];for(let index=0;index<30;index++){const row={requestId:`kept-${index}`,sessionId:'A',message:`original-${index}`,status:'uncertain',createdAt:index};await store.retainPromptSubmission(row);rows.push(row);}
 assert.deepEqual(store.getPendingPromptSubmissions().map(row=>row.requestId),rows.map(row=>row.requestId));
 assert.equal(store.getPendingPromptSubmissions()[19].message,'original-19');
});
test('queue preview hides only its requestId, retaining older sending and uncertain records',()=>{
 const rows=[
  {requestId:'older',sessionId:'A',message:'same text',status:'sending',streamingBehavior:'steer',createdAt:1},
  {requestId:'current',sessionId:'A',message:'same text',status:'sending',streamingBehavior:'steer',createdAt:2},
  {requestId:'uncertain',sessionId:'A',message:'same text',status:'uncertain',streamingBehavior:'steer',createdAt:3},
 ];
 const preview={requestId:'current',sessionId:'A',draftKey:'A'};
 assert.deepEqual(store.visiblePromptSubmissions(rows,preview,'A','A').map(r=>r.requestId),['older','uncertain']);
 assert.equal(rows.length,3,'presentation cannot mutate durable records');
 for(const wrong of [null,{...preview,requestId:'missing'},{...preview,sessionId:'B'},{...preview,draftKey:'B'}])
  assert.deepEqual(store.visiblePromptSubmissions(rows,wrong,'A','A'),rows);
 assert.deepEqual(store.visiblePromptSubmissions(rows,preview,'B','A'),rows);
 assert.deepEqual(store.visiblePromptSubmissions(rows,preview,'A','B'),rows);
 assert.deepEqual(store.visiblePromptSubmissions([{...rows[1],status:'uncertain'}],preview,'A','A').map(r=>r.requestId),['current']);
});
test('registered preview identity is the durable identity before dispatch, never inferred from text',async t=>{
 setup(t);let observed,posts=0;
 globalThis.fetch=async(url,init)=>{posts++;assert.equal(observed.requestId,JSON.parse(init.body).requestId);assert.equal(observed.sessionId,'A');assert.equal(store.getPendingPromptSubmissions()[0].requestId,observed.requestId);return response({success:true,receipt:{status:"committed"}});};
 await client.sendAgentCommand('A',{type:'prompt',message:'same text',streamingBehavior:'steer'},{onPromptRegistered:identity=>{observed=identity;}});
 assert.equal(posts,1);assert.equal(store.getPendingPromptSubmissions().length,0);
});
test('preview observer failure cannot interfere with delivery or replay',async t=>{
 setup(t);let posts=0;globalThis.fetch=async()=>{posts++;return response({success:true,receipt:{status:"committed"}});};
 await client.sendAgentCommand('A',{type:'prompt',message:'safe observer'},{onPromptRegistered:()=>{throw Error('presentation failed');}});
 assert.equal(posts,1);assert.equal(store.getPendingPromptSubmissions().length,0);
});
test('non-prompt commands do not create delivery records',async t=>{
 setup(t);globalThis.fetch=async()=>response({success:true,data:{model:'X'}});
 assert.deepEqual(await client.sendAgentCommand('A',{type:'get_state'}),{model:'X'});assert.equal(entries.size,0);
});

test('preflight acceptance retains original across refresh until a committed receipt',async t=>{
 setup(t);let posts=0;
 globalThis.fetch=async(_url,init)=>{assert.equal(init.method,'POST');posts++;return response({success:true,receipt:{status:'accepted'}})};
 await client.sendAgentCommand('A',{type:'prompt',message:'已接收但未写入记录'});
 assert.equal(store.getPendingPromptSubmissions()[0].status,'accepted');
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 assert.equal(fresh.getPendingPromptSubmissions()[0].message,'已接收但未写入记录');
 assert.equal(fresh.getPendingPromptSubmissions()[0].status,'accepted');assert.equal(posts,1);
});
test('server inbox restores a new tab without overwriting its local owner or sending',t=>{
 setup(t);
 const row={requestId:'server-pending-1',sessionId:'A',message:'server original',status:'accepted',createdAt:1};
 store.mergeServerPromptSubmissions([row]);store.mergeServerPromptSubmissions([{...row,message:'late response'}]);
 assert.equal(store.getPendingPromptSubmissions().length,1);assert.equal(store.getPendingPromptSubmissions()[0].message,'server original');
});

test('cross-client recalled receipts move existing queue backups into recovery without losing images',async t=>{
 setup(t);const row={requestId:'external-recall-event',sessionId:'A',message:'original user text',images:[{data:'eA==',mimeType:'image/png'}],status:'accepted',streamingBehavior:'followUp',createdAt:1};
 await store.retainPromptSubmission(row);store.reconcilePromptSubmission(row.requestId,{status:'recalled'});
 const [after]=store.getPendingPromptSubmissions();assert.equal(after.status,'recalled');assert.equal(after.message,row.message);assert.deepEqual(after.images,row.images);
 store.reconcilePromptSubmission(row.requestId,{status:'accepted'});assert.equal(store.getPendingPromptSubmissions()[0].status,'recalled');
});
test('server inbox upgrades an existing local queue backup to recalled without overwriting it',async t=>{
 setup(t);const row={requestId:'external-recall-inbox',sessionId:'A',message:'local original',images:[{data:'eA==',mimeType:'image/png'}],status:'accepted',streamingBehavior:'followUp',createdAt:1};
 await store.retainPromptSubmission(row);store.mergeServerPromptSubmissions([{...row,status:'recalled',message:'stale server copy',images:[]}]);
 const [after]=store.getPendingPromptSubmissions();assert.equal(after.status,'recalled');assert.equal(after.message,row.message);assert.deepEqual(after.images,row.images);
 store.mergeServerPromptSubmissions([{...row,status:'accepted'}]);assert.equal(store.getPendingPromptSubmissions()[0].status,'recalled');
});

test('only actual failures require recovery; normal admission and reload retain a silent backup',async t=>{
 setup(t);
 const row={requestId:'confirming',sessionId:'A',message:'durable original',status:'sending',createdAt:1};
 await store.retainPromptSubmission(row);store.reconcilePromptSubmission(row.requestId,{status:'accepted'});
 assert.equal(store.getPendingPromptSubmissions()[0].status,'accepted');
 assert.equal(store.needsPromptRecovery(store.getPendingPromptSubmissions()[0]),false);
 assert.equal(JSON.parse(entries.get('pi-web:unconfirmed-prompts-v1'))[0].message,row.message);
 for(const status of ['unconfirmed','uncertain','recalled'])assert.equal(store.needsPromptRecovery({...row,status}),true);
 store.reconcilePromptSubmission(row.requestId,{status:'unconfirmed'});assert.equal(store.needsPromptRecovery(store.getPendingPromptSubmissions()[0]),true);
 store.reconcilePromptSubmission(row.requestId,{status:'accepted'});assert.equal(store.getPendingPromptSubmissions()[0].status,'unconfirmed','late admission cannot erase an earlier durability failure');
 store.markPromptSubmissionsRecalled([row.requestId]);store.reconcilePromptSubmission(row.requestId,{status:'accepted'});
 assert.equal(store.getPendingPromptSubmissions()[0].status,'recalled','late admission cannot erase recall recovery');
 store.releasePromptSubmission(row.requestId);store.reconcilePromptSubmission(row.requestId,{status:'accepted'});
 assert.equal(store.getPendingPromptSubmissions().length,0,'a delayed admission cannot resurrect a committed push');
});

test('late inbox snapshots cannot resurrect terminal submissions; identical new text remains valid',t=>{
 setup(t);const row={requestId:'late-snapshot',sessionId:'A',message:'same original',status:'accepted',createdAt:1};
 store.reconcilePromptSubmission(row.requestId,{status:'committed'},row.sessionId);
 store.mergeServerPromptSubmissions([row]);assert.deepEqual(store.getPendingPromptSubmissions(),[]);
 store.mergeServerPromptSubmissions([{...row,requestId:'different-request'}]);
 assert.equal(store.getPendingPromptSubmissions().length,1);
});
test('legacy confirming backups migrate to normal admission without a recovery alert',async t=>{
 setup(t);entries.set('pi-web:unconfirmed-prompts-v1',JSON.stringify([{requestId:'legacy-normal',sessionId:'A',message:'preserved legacy original',status:'confirming',createdAt:1}]));
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 await fresh.waitForPromptSubmissionRestore();
 const [row]=fresh.getPendingPromptSubmissions();assert.equal(row.status,'accepted');assert.equal(row.message,'preserved legacy original');assert.equal(fresh.needsPromptRecovery(row),false);
 entries.delete('pi-web:unconfirmed-prompts-v1');
});
test('pending receipt cannot turn an active POST into a recovery or release its backup',async t=>{
 setup(t);let requestId;globalThis.fetch=async(url,init)=>{requestId=JSON.parse(init.body).requestId;assert.equal(client.isPromptSubmissionDispatching(requestId),true);return response({success:true,receipt:{status:'accepted'}})};
 await client.sendAgentCommand('A',{type:'prompt',message:'live'});assert.equal(client.isPromptSubmissionDispatching(requestId),false);
 assert.equal(store.getPendingPromptSubmissions()[0].status,'accepted');
 store.reconcilePromptSubmission(requestId,{status:'accepted',inFlight:false});assert.equal(store.getPendingPromptSubmissions()[0].status,'uncertain');
 store.reconcilePromptSubmission(requestId,{status:'accepted',inFlight:true});assert.equal(store.getPendingPromptSubmissions()[0].status,'accepted');
 store.reconcilePromptSubmission(requestId,{status:'unconfirmed'});store.reconcilePromptSubmission(requestId,{status:'accepted',inFlight:true});
 assert.equal(store.getPendingPromptSubmissions()[0].status,'unconfirmed');
});

const nativeIndexedDB=globalThis.indexedDB;
function readTabRows(id){return new Promise((resolve,reject)=>{const req=nativeIndexedDB.open('pi-web-prompt-submissions-v1');req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result;const tx=db.transaction('submissions','readonly'),read=tx.objectStore('submissions').index('tabId').getAll(id);read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error);tx.oncomplete=()=>db.close();};});}
async function seedTabRows(id,rows){await new Promise((resolve,reject)=>{const req=nativeIndexedDB.open('pi-web-prompt-submissions-v1');req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result,tx=db.transaction('submissions','readwrite'),store=tx.objectStore('submissions');for(const row of rows)store.put({...row,key:JSON.stringify([id,row.sessionId,row.requestId]),tabId:id});tx.oncomplete=()=>{db.close();resolve();};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error);};};});}
async function waitForIdbRows(id,requestId,expected){for(let i=0;i<50;i++){const rows=await readTabRows(id);if(rows.some(r=>r.requestId===requestId)===expected)return rows;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('IndexedDB receipt transition did not settle');}
function failNextIndexedDbPut(source){let fail=true;return {open(name,version){const request=source.open(name,version);return new Proxy(request,{get(target,key){if(key==='result'&&target.result){const db=target.result;return new Proxy(db,{get(dbTarget,dbKey){if(dbKey==='transaction')return(storeName,mode)=>{const tx=dbTarget.transaction(storeName,mode);if(mode!=='readwrite')return tx;return new Proxy(tx,{get(txTarget,txKey){if(txKey==='objectStore')return name=>{const objectStore=txTarget.objectStore(name);return new Proxy(objectStore,{get(storeTarget,storeKey){if((storeKey==='put'||storeKey==='add')&&fail)return()=>{fail=false;txTarget.abort();return undefined;};const value=Reflect.get(storeTarget,storeKey,storeTarget);return typeof value==='function'?value.bind(storeTarget):value;}});};const value=Reflect.get(txTarget,txKey,txTarget);return typeof value==='function'?value.bind(txTarget):value;},set(txTarget,txKey,value){return Reflect.set(txTarget,txKey,value,txTarget);}});};const value=Reflect.get(dbTarget,dbKey,dbTarget);return typeof value==='function'?value.bind(dbTarget):value;}});}return Reflect.get(target,key,target);},set(target,key,value){return Reflect.set(target,key,value,target);}});}};}
test('persisted accepted originals survive while a new original is admitted after reload',async t=>{
 if(!nativeIndexedDB){t.skip('Node runtime does not expose IndexedDB');return;}
 const oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB,scope='accepted-reload-cap-scope',entries=new Map([['pi-web:prompt-submissions-tab-v1',scope]]);
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:key=>entries.get(key)??null,setItem:(key,value)=>entries.set(key,value),removeItem:key=>entries.delete(key)}};globalThis.indexedDB=nativeIndexedDB;
 const accepted=Array.from({length:20},(_,i)=>({requestId:'accepted-'+i,sessionId:'prior-session-'+i,message:'server accepted original '+i,status:'accepted',createdAt:i}));
 await seedTabRows(scope,accepted);
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');await fresh.waitForPromptSubmissionRestore();
 t.after(async()=>{const retained=fresh.getPendingPromptSubmissions();for(const row of retained)fresh.releasePromptSubmission(row.requestId,row.sessionId);await Promise.all(retained.map(row=>waitForIdbRows(scope,row.requestId,false)));if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});
 await fresh.retainPromptSubmission({requestId:'new-after-reload',sessionId:'current-session',message:'new current prompt',status:'sending',createdAt:100});
 assert.equal(fresh.getPendingPromptSubmissions().length,21);
 assert.equal(fresh.getPendingPromptSubmissions().find(item=>item.requestId==='accepted-0').message,'server accepted original 0');
 const disk=await readTabRows(scope);assert.equal(disk.length,21);assert.equal(disk.find(item=>item.requestId==='accepted-0').status,'accepted');
});
test('uncertain, unconfirmed, and recalled originals survive new admission after reload',async t=>{
 if(!nativeIndexedDB){t.skip('Node runtime does not expose IndexedDB');return;}
 const oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB;globalThis.indexedDB=nativeIndexedDB;
 const runs=[];
 t.after(async()=>{for(const run of runs){const retained=run.store.getPendingPromptSubmissions();for(const row of retained)run.store.releasePromptSubmission(row.requestId,row.sessionId);await Promise.all(run.rows.map(row=>waitForIdbRows(run.scope,row.requestId,false)));}if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});
 for(const status of ['uncertain','unconfirmed','recalled']){
  const scope='nonaccepted-'+status+'-cap-scope',entries=new Map([['pi-web:prompt-submissions-tab-v1',scope]]);globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:key=>entries.get(key)??null,setItem:(key,value)=>entries.set(key,value),removeItem:key=>entries.delete(key)}};
  const rows=Array.from({length:20},(_,i)=>({requestId:status+'-'+i,sessionId:'prior-'+i,message:status+' original '+i,status,createdAt:i}));await seedTabRows(scope,rows);
  const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');await fresh.waitForPromptSubmissionRestore();runs.push({scope,rows,store:fresh});
  await fresh.retainPromptSubmission({requestId:'new-'+status,sessionId:'current-session',message:'new original',status:'sending',createdAt:100});
  assert.equal(fresh.getPendingPromptSubmissions().length,21);
  assert.equal((await readTabRows(scope)).length,21);
 }
});
test('large image is durably in IndexedDB before one POST and survives refresh until receipt',async t=>{
 if(!nativeIndexedDB){t.skip('Node runtime does not expose IndexedDB');return;}
 const oldFetch=globalThis.fetch,oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB,entries=new Map();
 const sessionStorage={getItem:key=>entries.get(key)??null,setItem:(key,value)=>{if(key==='pi-web:unconfirmed-prompts-v1'&&value.length>100_000)throw Error('quota');entries.set(key,value);},removeItem:key=>entries.delete(key)};
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage};globalThis.indexedDB=nativeIndexedDB;
 const isolated=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 const isolatedClient=await createJiti(import.meta.url,{moduleCache:false}).import('./agent-client.ts');
 await isolated.waitForPromptSubmissionRestore();
 const imageData='x'.repeat(6*1024*1024),images=[{data:imageData,mimeType:'image/png'}];let posts=0;
 globalThis.fetch=async(_url,init)=>{assert.equal(init.method,'POST');posts++;const body=JSON.parse(init.body);const tabId=entries.get('pi-web:prompt-submissions-tab-v1');const rows=await readTabRows(tabId);const saved=rows.find(row=>row.requestId===body.requestId);assert.ok(saved,'IndexedDB transaction must complete before POST');assert.equal(saved.images[0].data.length,imageData.length);return response({success:true,receipt:{status:'accepted'}});};
 t.after(()=>{globalThis.fetch=oldFetch;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});
 await isolatedClient.sendAgentCommand('large-image-session',{type:'prompt',message:'keep this image',images});
 assert.equal(posts,1);assert.equal(entries.has('pi-web:unconfirmed-prompts-v1'),false,'large payload used IndexedDB, not Web Storage');
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');await fresh.waitForPromptSubmissionRestore();
 const [restored]=fresh.getPendingPromptSubmissions();assert.equal(restored.message,'keep this image');assert.equal(restored.images[0].data.length,imageData.length);
 fresh.reconcilePromptSubmission(restored.requestId,{status:'committed'});
 const rows=await waitForIdbRows(entries.get('pi-web:prompt-submissions-tab-v1'),restored.requestId,false);assert.equal(rows.length,0,'committed receipt deletes the exact row');
});
test('concurrent IDB retains merge into the latest snapshot without dropping either original',async t=>{
 if(!nativeIndexedDB){t.skip('Node runtime does not expose IndexedDB');return;}
 const oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB,entries=new Map();
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:key=>entries.get(key)??null,setItem:(key,value)=>entries.set(key,value),removeItem:key=>entries.delete(key)}};globalThis.indexedDB=nativeIndexedDB;
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');await fresh.waitForPromptSubmissionRestore();
 const rows=[0,1].map(index=>({requestId:`parallel-${index}`,sessionId:'A',message:`parallel original ${index}`,status:'sending',createdAt:index}));
 t.after(()=>{globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});
 await Promise.all(rows.map(row=>fresh.retainPromptSubmission(row)));
 assert.deepEqual(fresh.getPendingPromptSubmissions().map(row=>row.requestId).sort(),rows.map(row=>row.requestId).sort());
 const disk=await readTabRows(entries.get('pi-web:prompt-submissions-tab-v1'));assert.equal(disk.length,2);
 for(const row of rows)fresh.releasePromptSubmission(row.requestId);
 await Promise.all(rows.map(row=>waitForIdbRows(entries.get('pi-web:prompt-submissions-tab-v1'),row.requestId,false)));
});
test('failed IndexedDB transaction and failed fallback block POST while prior original remains recoverable',async t=>{
 if(!nativeIndexedDB){t.skip('Node runtime does not expose IndexedDB');return;}
 const oldFetch=globalThis.fetch,oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB,scope='transaction-failure-scope',entries=new Map([['pi-web:prompt-submissions-tab-v1',scope]]);
 const sessionStorage={getItem:key=>entries.get(key)??null,setItem:(key,value)=>{if(key==='pi-web:unconfirmed-prompts-v1')throw Error('quota');entries.set(key,value);},removeItem:key=>entries.delete(key)};
 await new Promise((resolve,reject)=>{const request=nativeIndexedDB.open('pi-web-prompt-submissions-v1');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('submissions','readwrite');tx.objectStore('submissions').put({key:JSON.stringify([scope,'A','previous']),tabId:scope,requestId:'previous',sessionId:'A',message:'previous durable original',status:'uncertain',createdAt:1});tx.oncomplete=()=>{db.close();resolve();};tx.onerror=tx.onabort=()=>reject(tx.error);};});
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage};globalThis.indexedDB=failNextIndexedDbPut(nativeIndexedDB);let posts=0;const staged=[];globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(body.type==='prompt')posts++;staged.push(body.type);throw Error('synthetic backup unavailable');};
 const client=await createJiti(import.meta.url,{moduleCache:false}).import('./agent-client.ts');
 const command={type:'prompt',message:'failed message remains with caller'};
 t.after(()=>{globalThis.fetch=oldFetch;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});
 await assert.rejects(client.sendAgentCommand('A',command),error=>error.code==='prompt_rejected'&&error.accepted===false);
 assert.equal(posts,0);assert.deepEqual(staged,['stage_prompt','stage_prompt']);assert.equal(command.message,'failed message remains with caller');
 globalThis.indexedDB=nativeIndexedDB;
 const recovered=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');await recovered.waitForPromptSubmissionRestore();
 assert.deepEqual(recovered.getPendingPromptSubmissions().map(row=>row.message),['previous durable original']);
});


test('unverified server inbox retains originals when a new prompt is admitted',async t=>{
 setup(t);
 const old=Array.from({length:21},(_,i)=>({requestId:`server-history-${i}`,sessionId:'A',message:`preserve old ${i}`,status:i<19?'unconfirmed':'recalled',createdAt:i}));
 store.mergeServerPromptSubmissions(old);
 const row={requestId:'new-after-server-history',sessionId:'A',message:'new current turn',status:'sending',createdAt:100};
 await store.retainPromptSubmission(row);
 assert.equal(store.getPendingPromptSubmissions().length,22);
 assert.deepEqual(store.getPendingPromptSubmissions().slice(0,21),old);
});
test('status-only accepted receipt does not discard the original while admitting new prompts',async t=>{
 setup(t);
 for(let i=0;i<20;i++)await store.retainPromptSubmission({requestId:`local-slot-${i}`,sessionId:'A',message:`original ${i}`,status:'sending',createdAt:i});
 await store.retainPromptSubmission({requestId:'before-ack',sessionId:'A',message:'new before ack',status:'sending',createdAt:30});
 store.reconcilePromptSubmission('local-slot-0',{status:'accepted'});
 await store.retainPromptSubmission({requestId:'after-ack',sessionId:'A',message:'admitted',status:'sending',createdAt:31});
 assert.equal(store.getPendingPromptSubmissions().length,22);
 assert.equal(store.getPendingPromptSubmissions()[0].message,'original 0');
 assert.equal(store.getPendingPromptSubmissions()[0].status,'accepted');
});
test('refresh never treats persisted inbox metadata as ownership authority',async t=>{
 setup(t);
 const rows=Array.from({length:21},(_,i)=>({requestId:`refresh-server-${i}`,sessionId:'A',message:`kept ${i}`,status:'unconfirmed',createdAt:i}));
 store.mergeServerPromptSubmissions(rows);
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 await fresh.waitForPromptSubmissionRestore();fresh.mergeServerPromptSubmissions(rows);
 await fresh.retainPromptSubmission({requestId:'after-refresh',sessionId:'A',message:'new',status:'sending',createdAt:100});
 assert.equal(fresh.getPendingPromptSubmissions().length,22);
 for(const row of fresh.getPendingPromptSubmissions())fresh.releasePromptSubmission(row.requestId);
});

test('client identifies handoff receipt and releases queue backup preventing auto-recall to draft',async t=>{
 setup(t);
 const row={requestId:'handoff-retire-test',sessionId:'A',message:'交办内容不回填草稿',images:[{data:'eA==',mimeType:'image/png'}],status:'accepted',streamingBehavior:'followUp',createdAt:Date.now()};
 await store.retainPromptSubmission(row);
 assert.equal(store.getPendingPromptSubmissions().length,1);

 // 收到 handoff receipt
 store.reconcilePromptSubmission(row.requestId,{status:'handoff'});

 // 本地备份已被 release 退役
 const remaining=store.getPendingPromptSubmissions();
 assert.equal(remaining.length,0);
 // 确保不需要也不可能触发 prompt recovery 进草稿
 assert.equal(store.needsPromptRecovery({...row,status:'recalled'}),true); // 对比旧 recalled 仍有恢复能力
 assert.deepEqual(store.getPendingPromptSubmissions().filter(r=>r.requestId===row.requestId),[]);
});

test('a recalled snapshot for another session does not mark the existing same-ID row recalled',async t=>{
 setup(t);
 const sharedRequestId='shared-request-id-1234';
 const rowA={requestId:sharedRequestId,sessionId:'sess-alpha',message:'alpha text',status:'accepted',streamingBehavior:'followUp',createdAt:10};
 const rowB={requestId:sharedRequestId,sessionId:'sess-beta',message:'beta text',status:'recalled',streamingBehavior:'followUp',createdAt:20};
 await store.retainPromptSubmission(rowA);
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 fresh.mergeServerPromptSubmissions([rowB]);
 await fresh.waitForPromptSubmissionRestore();
 const alpha=fresh.getPendingPromptSubmissions().find(r=>r.sessionId==='sess-alpha'&&r.requestId===sharedRequestId);
 assert.ok(alpha,'sess-alpha row must remain');
 assert.equal(alpha.status,'accepted','another session must not change this row to recalled');
 // The legacy store is still keyed globally by requestId; this is not proof
 // that two same-ID originals can both coexist in a single tab.
 fresh.releasePromptSubmission(sharedRequestId);
});

test('durable registration precedes slow event preparation and survives refresh without a POST',async t=>{
 setup(t);let entered=false,finish,posts=0;
 const gate=new Promise(r=>finish=r);
 globalThis.fetch=async()=>{posts++;return response({success:true,receipt:{status:'accepted'}})};
 const sending=client.sendAgentCommand('A',{type:'prompt',message:'弱网排队原文',streamingBehavior:'followUp',images:[{data:'eA==',mimeType:'image/png'}]}, {
  beforeDispatch:async()=>{entered=true;assert.equal(store.getPendingPromptSubmissions()[0].message,'弱网排队原文');await gate;},
 });
 for(let i=0;i<20&&!entered;i++)await new Promise(r=>setTimeout(r,5));
 try {assert.equal(entered,true);assert.equal(posts,0);const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');await fresh.waitForPromptSubmissionRestore();assert.equal(fresh.getPendingPromptSubmissions()[0].images[0].data,'eA==');}
 finally {finish();await sending;}
 assert.equal(posts,1);
});

test('server unconfirmed state exposes an existing accepted backup without replacing the original',async t=>{
 setup(t);const row={requestId:'legacy-unverified-existing-backup',sessionId:'legacy-session',message:'本地原文',images:[{data:'eA==',mimeType:'image/png'}],status:'accepted',createdAt:1};
 await store.retainPromptSubmission(row);store.mergeServerPromptSubmissions([{...row,status:'unconfirmed',message:'过时副本',images:[]}]);
 const after=store.getPendingPromptSubmissions().find(x=>x.requestId===row.requestId);assert.equal(after.status,'unconfirmed');assert.equal(after.message,row.message);assert.deepEqual(after.images,row.images);assert.equal(store.needsPromptRecovery(after),true);
});

test('an unconfirmed server snapshot cannot undo an already recalled local original',async t=>{
 setup(t);const row={requestId:'legacy-unconfirmed-after-recall',sessionId:'legacy-session',message:'保留原文',status:'accepted',createdAt:1};
 await store.retainPromptSubmission(row);store.markPromptSubmissionsRecalled([row.requestId],false,row.sessionId);
 store.mergeServerPromptSubmissions([{...row,status:'unconfirmed'}]);assert.equal(store.getPendingPromptSubmissions().find(x=>x.requestId===row.requestId).status,'recalled');
});

test('discardPromptSubmission removes Pi and legacy Codex records explicitly and blocks server resurrection',async t=>{
 setup(t);
 const piRow={requestId:'discard-pi-1',sessionId:'sess-discard-pi',message:'卡住的 Pi 记录',status:'uncertain',createdAt:10,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}};
 const legacyCodexRow={requestId:'discard-codex-legacy',sessionId:'codex:sess-discard',message:'无 attemptId 的旧 Codex 记录',status:'uncertain',createdAt:20,sessionRecovery:{cwd:'/repo',executionEngine:'codex'}};
 const keepRow={requestId:'keep-pi-2',sessionId:'sess-keep-pi',message:'其他正常待核记录',status:'uncertain',createdAt:30};
 await store.retainPromptSubmission(piRow);
 await store.retainPromptSubmission(legacyCodexRow);
 await store.retainPromptSubmission(keepRow);

 // Automatic release refuses legacy Codex without clientAttemptId, but explicit discard removes it cleanly.
 store.releasePromptSubmission(legacyCodexRow.requestId,legacyCodexRow.sessionId);
 assert.ok(store.getPendingPromptSubmissions().some(r=>r.requestId===legacyCodexRow.requestId));
 assert.equal(store.discardPromptSubmission(legacyCodexRow.requestId,legacyCodexRow.sessionId),true);
 assert.equal(store.discardPromptSubmission(piRow.requestId,piRow.sessionId),true);
 assert.equal(store.getPendingPromptSubmissions().length,1);
 assert.equal(store.getPendingPromptSubmissions()[0].requestId,keepRow.requestId);

 // Server inbox snapshots cannot resurrect explicitly discarded records in the same session tab.
 store.mergeServerPromptSubmissions([piRow,legacyCodexRow]);
 assert.deepEqual(store.getPendingPromptSubmissions().map(r=>r.requestId),[keepRow.requestId]);

 // Persisted fallback copy also excludes discarded items on fresh reload.
 const fresh=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 await fresh.waitForPromptSubmissionRestore();
 assert.deepEqual(fresh.getPendingPromptSubmissions().map(r=>r.requestId),[keepRow.requestId]);
});

test('discardPromptSubmissionsForSession removes all retained entries owned by a stuck session',async t=>{
 setup(t);
 await store.retainPromptSubmission({requestId:'stuck-1',sessionId:'stuck-sess',message:'第一条',status:'uncertain',createdAt:1,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}});
 await store.retainPromptSubmission({requestId:'stuck-2',sessionId:'stuck-sess',message:'第二条',status:'unconfirmed',createdAt:2,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}});
 await store.retainPromptSubmission({requestId:'other-1',sessionId:'other-sess',message:'保留条',status:'uncertain',createdAt:3});
 assert.equal(store.discardPromptSubmissionsForSession('stuck-sess'),2);
 assert.deepEqual(store.getPendingPromptSubmissions().map(r=>r.requestId),['other-1']);
 assert.equal(store.discardPromptSubmissionsForSession('missing-sess'),0);
});

test('BroadcastChannel syncs discard, release, and same-tab retain across tabs and degrades when unavailable',async t=>{
 const oldBC=globalThis.BroadcastChannel;
 const channels=new Map();
 class MockBroadcastChannel{
  constructor(name){this.name=name;this.onmessage=null;let set=channels.get(name);if(!set){set=new Set();channels.set(name,set);}set.add(this);}
  postMessage(data){for(const peer of channels.get(this.name)??[]){if(peer!==this)peer.onmessage?.({data:structuredClone(data)});}}
  close(){channels.get(this.name)?.delete(this);}
 }
 setup(t);
 globalThis.BroadcastChannel=MockBroadcastChannel;
 t.after(()=>{if(oldBC===undefined)delete globalThis.BroadcastChannel;else globalThis.BroadcastChannel=oldBC;});

 const tab1Entries=new Map([['pi-web:prompt-submissions-tab-v1','shared-dup-tab']]);
 const tab2Entries=new Map([['pi-web:prompt-submissions-tab-v1','shared-dup-tab']]);
 const makeStorage=map=>({getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)});

 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:makeStorage(tab1Entries)};
 const tab1=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 await tab1.waitForPromptSubmissionRestore();

 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:makeStorage(tab2Entries)};
 const tab2=await createJiti(import.meta.url,{moduleCache:false}).import('./prompt-submissions.ts');
 await tab2.waitForPromptSubmissionRestore();

 let tab2Notifications=0;
 const unsub=tab2.subscribePendingPromptSubmissions(()=>{tab2Notifications++;});
 t.after(()=>unsub());

 const row1={requestId:'bc-retain-1',sessionId:'bc-sess-1',message:'同步新建消息',status:'accepted',createdAt:10,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}};
 const row2={requestId:'bc-retain-2',sessionId:'bc-sess-2',message:'待释放消息',status:'accepted',createdAt:20,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}};
 await tab1.retainPromptSubmission(row1);
 await tab1.retainPromptSubmission(row2);
 assert.deepEqual(tab2.getPendingPromptSubmissions().map(r=>r.requestId),['bc-retain-1','bc-retain-2']);
 assert.ok(tab2Notifications>=2);

 tab1.releasePromptSubmission('bc-retain-2','bc-sess-2');
 assert.deepEqual(tab2.getPendingPromptSubmissions().map(r=>r.requestId),['bc-retain-1']);

 tab1.discardPromptSubmissionsForSession('bc-sess-1');
 assert.deepEqual(tab2.getPendingPromptSubmissions(),[]);
});

test('reconcileObservedPromptSubmission releases verified committed submissions instead of leaving terminalObserved backups',async t=>{
 const oldFetch=globalThis.fetch,oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB;
 const map=new Map();
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}};
 delete globalThis.indexedDB;
 const j=createJiti(import.meta.url,{alias:{'@':process.cwd()},moduleCache:true});
 const isolatedStore=await j.import('@/lib/prompt-submissions');
 const recon=await j.import('@/lib/prompt-observer-reconciliation');
 t.after(()=>{globalThis.fetch=oldFetch;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});

 globalThis.fetch=async(_url,init)=>{
  const body=JSON.parse(init.body);
  assert.equal(body.type,'verify_delivered_original');
  return response({verified:true});
 };
 await isolatedStore.retainPromptSubmission({requestId:'obs-commit-1',sessionId:'obs-sess',message:'已提交并核验落盘',status:'accepted',createdAt:1,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}});
 recon.reconcileObservedPromptSubmission('obs-commit-1',{status:'committed'},'obs-sess');
 for(let i=0;i<30&&isolatedStore.getPendingPromptSubmissions().length>0;i++){await new Promise(r=>setTimeout(r,10));}
 assert.deepEqual(isolatedStore.getPendingPromptSubmissions(),[]);
});

test('reconcileObservedPromptSubmission releases committed submission with durable uploaded file attachment after proof',async t=>{
 const oldFetch=globalThis.fetch,oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB;
 const map=new Map();
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}};
 delete globalThis.indexedDB;
 const j=createJiti(import.meta.url,{alias:{'@':process.cwd()},moduleCache:true});
 const isolatedStore=await j.import('@/lib/prompt-submissions');
 const recon=await j.import('@/lib/prompt-observer-reconciliation');
 t.after(()=>{globalThis.fetch=oldFetch;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});

 globalThis.fetch=async(_url,init)=>{
  const body=JSON.parse(init.body);
  assert.equal(body.type,'verify_delivered_original');
  return response({verified:true});
 };
 await isolatedStore.retainPromptSubmission({
  requestId:'obs-file-commit-1',
  sessionId:'obs-file-sess',
  message:'带附件消息\n\n[附件: demo.mp4 (@.pi-uploads/demo.mp4)]',
  streamingBehavior:'followUp',
  composerRecovery:{text:'带附件消息',files:[{id:'f-1',name:'demo.mp4',size:1024,type:'video/mp4',status:'uploaded'}]},
  status:'accepted',
  createdAt:1,
  sessionRecovery:{cwd:'/repo',executionEngine:'pi'}
 });
 // Capacity slot check still stays false for file attachments
 assert.equal((await isolatedStore.certifyDeliveredPromptCapacity(isolatedStore.getPendingPromptSubmissions()[0])).capacityCertified,false);
 recon.reconcileObservedPromptSubmission('obs-file-commit-1',{status:'committed'},'obs-file-sess');
 for(let i=0;i<30&&isolatedStore.getPendingPromptSubmissions().length>0;i++){await new Promise(r=>setTimeout(r,10));}
 assert.deepEqual(isolatedStore.getPendingPromptSubmissions(),[]);
});

test('readPromptReceipt throws session_deleted on 410 and handleConfirmPendingSubmissionError discards local records',async t=>{
 const oldFetch=globalThis.fetch,oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB;
 const map=new Map();
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}};
 delete globalThis.indexedDB;
 const j=createJiti(import.meta.url,{alias:{'@':process.cwd()},moduleCache:true});
 const isolatedStore=await j.import('@/lib/prompt-submissions');
 const isolatedClient=await j.import('@/lib/agent-client');
 const recovery=await j.import('../hooks/use-agent-session/usePendingSubmissionRecovery.ts');
 t.after(()=>{globalThis.fetch=oldFetch;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});

 const row={requestId:'deleted-req-1',sessionId:'deleted-sess-1',message:'桌面已删会话的平板滞留原文',status:'uncertain',createdAt:1,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}};
 await isolatedStore.retainPromptSubmission(row);
 globalThis.fetch=async()=>new Response(JSON.stringify({error:'Session deleted',code:'session_deleted',deletedAt:'2026-12-08T00:00:00.000Z'}),{status:410,headers:{'Content-Type':'application/json'}});

 let caught;
 try{await isolatedClient.readPromptReceipt(row.sessionId,row.requestId);}catch(err){caught=err;}
 assert.equal(isolatedClient.isSessionDeletedError(caught),true);

 const exited=[];
 await recovery.handleConfirmPendingSubmissionError({
  error:caught,
  row,
  manualCheck:true,
  sessionIdRef:{current:row.sessionId},
  restoreRejectedIdentity:async()=>true,
  onSessionDeleted:sid=>exited.push(sid),
  addNotice:()=>{},
 });
 assert.deepEqual(isolatedStore.getPendingPromptSubmissions(),[]);
 assert.deepEqual(exited,[row.sessionId]);
});

test('handleConfirmPendingSubmissionError returns orphaned local-only pending session to new draft on 404 prompt_rejected',async t=>{
 const oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB;
 const map=new Map();
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}};
 delete globalThis.indexedDB;
 const j=createJiti(import.meta.url,{alias:{'@':process.cwd()},moduleCache:true});
 const isolatedStore=await j.import('@/lib/prompt-submissions');
 const isolatedClient=await j.import('@/lib/agent-client');
 const recovery=await j.import('../hooks/use-agent-session/usePendingSubmissionRecovery.ts');
 t.after(()=>{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});

 const row={requestId:'orphan-req-1',sessionId:'orphan-sess-1',message:'重启中断的新会话消息',status:'uncertain',createdAt:1,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}};
 await isolatedStore.retainPromptSubmission(row);
 const rejected=[];
 await recovery.handleConfirmPendingSubmissionError({
  error:new isolatedClient.AgentCommandError('Session not found',404,'prompt_rejected',false),
  row,
  manualCheck:false,
  sessionIdRef:{current:row.sessionId},
  restoreRejectedIdentity:async()=>true,
  isPendingLocalOnly:true,
  onPendingSessionRejected:sid=>rejected.push(sid),
  addNotice:()=>{},
 });
 assert.deepEqual(isolatedStore.getPendingPromptSubmissions(),[]);
 assert.deepEqual(rejected,[row.sessionId]);
});

test('settleNonUnknownPendingReceipt exits local-only pending session when rejected and drained',async t=>{
 const oldWindow=globalThis.window,oldIndexedDB=globalThis.indexedDB;
 const map=new Map();
 globalThis.window={addEventListener(){},removeEventListener(){},sessionStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}};
 delete globalThis.indexedDB;
 const j=createJiti(import.meta.url,{alias:{'@':process.cwd()},moduleCache:true});
 const isolatedStore=await j.import('@/lib/prompt-submissions');
 const recovery=await j.import('../hooks/use-agent-session/usePendingSubmissionRecovery.ts');
 t.after(()=>{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldIndexedDB===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=oldIndexedDB;});

 const row={requestId:'rej-local-1',sessionId:'rej-local-sess-1',message:'被拒绝的本地待核实提交',status:'uncertain',createdAt:1,sessionRecovery:{cwd:'/repo',executionEngine:'pi'}};
 await isolatedStore.retainPromptSubmission(row);
 const rejected=[];
 const handled=await recovery.settleNonUnknownPendingReceipt({
  row,
  current:row,
  receipt:{status:'rejected',error:'Session not found'},
  recoverRecall:false,
  manualCheck:true,
  sessionIdRef:{current:row.sessionId},
  sessionHookMountedRef:{current:true},
  mountTimeMs:0,
  isNew:false,
  isPendingLocalOnly:true,
  newSessionDraftKey:null,
  onPendingSessionRejected:sid=>rejected.push(sid),
  observePersistedDelivery:async()=>false,
  restoreRejectedIdentity:async()=>true,
  handleRestoreRecall:async()=>false,
  maintainEventsConnected:()=>{},
  promoteNewSession:()=>{},
  loadSession:async()=>{},
  reconcileAgentState:async()=>{},
  addNotice:()=>{},
 });
 assert.equal(handled,true);
 assert.deepEqual(isolatedStore.getPendingPromptSubmissions(),[]);
 assert.deepEqual(rejected,[row.sessionId]);
});
