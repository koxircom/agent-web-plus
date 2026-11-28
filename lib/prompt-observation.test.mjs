import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const { observedPromptRequestIds } = await createJiti(import.meta.url, { tsconfigPaths:true }).import('./prompt-observation.ts');

test('a persisted Pi event identity hides only the exact delivered original in its own session',()=>{
 const row={sessionId:'session-a',requestId:'request-a',message:'合成原文',images:[{data:'eA==',mimeType:'image/png'}],status:'unconfirmed',createdAt:1,streamingBehavior:'followUp',observedEntryId:'entry-a'};
 const message={role:'user',content:[{type:'text',text:row.message},{type:'image',...row.images[0]}]};
 const snapshot={sessionId:'session-a',observedPromptEntryIds:{},context:{messages:[message],entryIds:['entry-a']}};
 assert.deepEqual(observedPromptRequestIds([row],snapshot,'session-a'),['request-a']);
 assert.deepEqual(observedPromptRequestIds([row],snapshot,'session-b'),[]);
 assert.deepEqual(observedPromptRequestIds([{...row,images:[{data:'eQ==',mimeType:'image/png'}]}],snapshot,'session-a'),[]);
 assert.deepEqual(observedPromptRequestIds([{...row,status:'staged'}],snapshot,'session-a'),[]);
 assert.deepEqual(observedPromptRequestIds([row,{...row,requestId:'request-b'}],snapshot,'session-a'),[]);
 assert.deepEqual(observedPromptRequestIds([row],{...snapshot,context:{messages:[message,message],entryIds:['entry-a','entry-a']}},'session-a'),[]);
 assert.deepEqual(observedPromptRequestIds([row],{...snapshot,observedPromptEntryIds:{'request-a':'different-entry'}},'session-a'),[]);
 assert.deepEqual(observedPromptRequestIds([{...row,observedEntryConflict:true}],snapshot,'session-a'),[]);
});

test('live Pi event requires a unique session, request, entry and matching original', async () => {
 const { observedLivePiPromptRequestIds } = await createJiti(import.meta.url,{tsconfigPaths:true}).import('./prompt-observation.ts');
 const { bindUserMessageIdentity } = await createJiti(import.meta.url,{tsconfigPaths:true}).import('./prompt-recovery.ts');
 const row={sessionId:'session-a',requestId:'request-a',message:'合成原文',images:[{data:'eA==',mimeType:'image/png'}],status:'unconfirmed',createdAt:1,streamingBehavior:'followUp'};
 const make=(identity,content=[{type:'text',text:row.message},{type:'image',...row.images[0]}])=>{const message={role:'user',content};bindUserMessageIdentity(message,identity);return message};
 const valid={sessionId:row.sessionId,requestId:row.requestId,entryId:'entry-a'};
 assert.deepEqual(observedLivePiPromptRequestIds([row],[make({sessionId:row.sessionId,requestId:row.requestId})],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([row],[make(valid)],row.sessionId),[row.requestId]);
 // Pi submits prompt text and ordered images as separate fields.
 assert.deepEqual(observedLivePiPromptRequestIds([row],[make(valid,[{type:'image',...row.images[0]},{type:'text',text:row.message}])],row.sessionId),[row.requestId]);
 assert.deepEqual(observedLivePiPromptRequestIds([row],[make({...valid,sessionId:'session-b'})],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([row],[make(valid,[{type:'text',text:row.message},{type:'image',data:'eQ==',mimeType:'image/png'}])],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([row],[make(valid),make({...valid,requestId:'other'})],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([{...row,observedEntryConflict:true}],[make(valid)],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([{...row,composerRecoveryMemoryOnly:true}],[make(valid)],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([{...row,composerRecovery:{text:'',files:[{id:'file-a'}]}}],[make(valid)],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([{...row,observedEntryId:'entry-b'}],[make(valid)],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([row],[make(valid)],row.sessionId,{'request-a':'entry-b'}),[]);
 const split={...row,message:'a\nb',images:[]};
 assert.deepEqual(observedLivePiPromptRequestIds([split],[make(valid,[{type:'text',text:'a'},{type:'text',text:'b'}])],row.sessionId),[]);
 assert.deepEqual(observedLivePiPromptRequestIds([split],[make(valid,'a\nb')],row.sessionId),[row.requestId]);
});
