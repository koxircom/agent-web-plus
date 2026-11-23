'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../modules/05-composer-and-input-workflow.js'),'utf8');
const start=source.indexOf('  function deliverRecalledQueuePayload(ownerKey, keyRef, route, text, images) {');
const end=source.indexOf('\n  async function hydrateSessionQueueAttachments',start);
assert(start>=0&&end>start);
const code=source.slice(start,end);
function fixture({activeRoute='origin',currentKey='owner',sameRef=true,pending=0,images=[]}={}){
 const capturedRef={},actualRef=sameRef?capturedRef:{};let restored=0,merged=0,exported=0,saved=0,mergedText=null;
 const current={key:currentKey,keyRef:actualRef,pendingRef:{current:pending},imagesRef:{current:images},handle:{restoreSubmission(text){merged++;mergedText=text},persistDraftNow(){return true}},textarea:{focus(){}}};
 const sandbox={readNativeComposerDraft:()=>current,getEffectiveQueueSessionId:(v)=>v||activeRoute,restoreSubmittedComposerAttachments:()=>{restored++;return 'clean'},downloadQueueRecovery:()=>{exported++},saveRecalledToOwnerPersistedDraft:()=>{saved++;return true}};
 const deliver=vm.runInNewContext(code+'\ndeliverRecalledQueuePayload',sandbox);
 return {deliver,capturedRef,stats:()=>({restored,merged,exported,saved}),mergedText:()=>mergedText};
}
test('stale composer identity or in-flight upload exports recovery without touching draft',()=>{
 for(const options of [{sameRef:false},{pending:1},{images:Array(10).fill({})}]){
  const f=fixture(options);assert.equal(f.deliver('owner',f.capturedRef,'origin','payload',[{}]),false);assert.deepEqual(f.stats(),{restored:0,merged:0,exported:1,saved:0});
 }
});
test('valid origin merges once while an inactive distinct draft is saved to its owner',()=>{
 let f=fixture();assert.equal(f.deliver('owner',f.capturedRef,'origin','payload',[]),true);assert.deepEqual(f.stats(),{restored:0,merged:1,exported:0,saved:0});
 f=fixture({activeRoute:'other',currentKey:'other-owner'});assert.equal(f.deliver('owner',f.capturedRef,'origin','payload',[]),true);assert.deepEqual(f.stats(),{restored:0,merged:0,exported:0,saved:1});
});
test('inconsistent route that still owns visible draft exports without mutation',()=>{
 const f=fixture({activeRoute:'other'});assert.equal(f.deliver('owner',f.capturedRef,'origin','payload',[]),false);assert.deepEqual(f.stats(),{restored:0,merged:0,exported:1,saved:0});
});

test('queue recall keeps ordinary fenced code and inline attachment wire text unchanged',()=>{
 const f=fixture(),text='正文\n\n### `demo.txt`\n```text\nhello\n```\n\n[附件: x.pdf (@.pi-uploads/x.pdf)]';
 assert.equal(f.deliver('owner',f.capturedRef,'origin',text,[]),true);assert.equal(f.mergedText(),text);
});
