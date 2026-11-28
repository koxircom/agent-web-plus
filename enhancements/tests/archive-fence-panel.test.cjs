'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../modules/08-settings-panels-and-lifecycle.js'),'utf8');
const start=source.indexOf('    const fenceControls = panel.querySelector("[data-archive-fence-controls]");');
const end=source.indexOf('    panel.querySelector(\'[data-action="check-archive-snapshots"]\')',start);
assert(start>=0&&end>start);const code=source.slice(start,end);
const op=(id,n)=>({sessionId:id,operationId:'archive-intent-'+n,action:'archive',outcome:'unknown',entry:{id,name:id,archivedAt:n}});
function run(operations,capability){
 const archiveStore={available:true,blocked:false,generation:7,operations};let current=archiveStore;let children=[];
 const panel={isConnected:true,style:{display:'block'},classList:{contains:()=>true},querySelector:s=>s==='[data-archive-fence-controls]'?{appendChild:b=>children.push(b)}:null};const calls=[];
 const window={__PI_ENH_ARCHIVE_FENCE_CAPABILITY__:capability,__PI_ENH_GET_ARCHIVE_STATE_STATUS__:()=>current,__PI_ENH_FENCE_PENDING_ARCHIVE_INTENT__:async(...args)=>{calls.push(args);return {ok:true,current:null}}};
 const document={createElement:()=>({dataset:{},addEventListener(_name,fn){this.click=fn}})};
 const ctx=vm.createContext({panel,nav:{},window,document,archiveStore,pendingArchiveOps:operations,archiveFenceCapabilities:new WeakMap(),renderArchivedPanel(){render()},showToast(){},sessionArchiveIcon:''});
 function render(){children=[];ctx.archiveStore=current;ctx.pendingArchiveOps=current.operations;vm.runInContext('{\n'+code+'\n}',ctx)}
 render();return {get children(){return children},calls,render,setCurrent:s=>current=s,unmount:()=>{ctx.archiveFenceCapabilities.delete(panel);panel.isConnected=false},mount:()=>{panel.isConnected=true;render()}};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('panel exposes only the confirmed target, and defaults to no controls',async()=>{
 const ops=[op('target',123),op('other',124)];const denied=run(ops,async()=>false);await settle();assert.equal(denied.children.length,0);
 const shown=run(ops,async(id,at)=>id==='target'&&at===123);await settle();assert.equal(shown.children.length,1);assert.match(shown.children[0].textContent,/target/);await shown.children[0].click();assert.deepEqual(shown.calls,[['target','archive-intent-123']]);
});
test('late capability response cannot create a button for a changed local generation',async()=>{
 let resolve;const response=new Promise(r=>{resolve=r});const original=[op('target',123)];const result=run(original,()=>response);
 result.setCurrent({available:true,blocked:false,generation:8,operations:original});resolve(true);await settle();assert.equal(result.children.length,0);
});
test('continuous redraw shares one request and restores the target button',async()=>{
 let resolve,requests=0;const response=new Promise(r=>{resolve=r});const result=run([op('target',123)],()=>{requests++;return response});
 for(let i=0;i<20;i++)result.render();assert.equal(requests,1);resolve(true);await settle();
 assert.equal(result.children.length,1);for(let i=0;i<20;i++){result.render();assert.equal(result.children.length,1)}assert.equal(requests,1);
});
test('unmounted panel discards a late capability response',async()=>{
 let resolve;const result=run([op('target',123)],()=>new Promise(r=>{resolve=r}));result.unmount();resolve(true);await settle();assert.equal(result.children.length,0);
});
test('remount rechecks a denied capability and ignores responses from the previous mount',async()=>{
 const resolvers=[];const result=run([op('target',123)],()=>new Promise(r=>resolvers.push(r)));
 result.unmount();result.mount();assert.equal(resolvers.length,2);resolvers[0](true);await settle();assert.equal(result.children.length,0);
 resolvers[1](true);await settle();assert.equal(result.children.length,1);
});
test('generation change discards stale capability and requests the new identity once',async()=>{
 const resolvers=[];const result=run([op('target',123)],()=>new Promise(r=>resolvers.push(r)));
 result.setCurrent({available:true,blocked:false,generation:8,operations:[op('other',124)]});result.render();assert.equal(resolvers.length,2);
 resolvers[0](true);await settle();assert.equal(result.children.length,0);resolvers[1](true);await settle();assert.equal(result.children.length,1);assert.match(result.children[0].textContent,/other/);
});
