import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const j=createJiti(import.meta.url);const {parseNativeQuickReply,sameNativeQuickReply}=await j.import('../lib/native-quick-reply.ts');
const a={id:'a',label:'选 A',message:'执行 A',mode:'send',sessionId:'session-1',assistantEntryId:'entry-1',revision:3};
test('accepts only complete native quick-reply identity and supported modes',()=>{
 assert.deepEqual(parseNativeQuickReply(a),a);assert.deepEqual(parseNativeQuickReply({...a,mode:'fill'}),{...a,mode:'fill'});
 for(const change of [{id:''},{label:''},{message:''},{sessionId:''},{assistantEntryId:''},{revision:-1},{revision:1.5},{mode:'other'}])assert.equal(parseNativeQuickReply({...a,...change}),null);
});
test('a click remains bound to the exact action, content, session, entry and revision shown',()=>{
 assert.equal(sameNativeQuickReply(a,{...a}),true);for(const change of [{id:'b'},{label:'选 B'},{message:'执行 B'},{mode:'fill'},{sessionId:'session-2'},{assistantEntryId:'entry-2'},{revision:4}])assert.equal(sameNativeQuickReply(a,{...a,...change}),false);assert.equal(sameNativeQuickReply(a,null),false);
});

test('an action targets only the latest assistant after the newest user message',async()=>{
 const {latestQuickReplyEntryId}=await j.import('../lib/native-quick-reply.ts');
 assert.equal(latestQuickReplyEntryId([{role:'user'},{role:'assistant'},{role:'custom'}],['u','a','c']),'a');
 assert.equal(latestQuickReplyEntryId([{role:'assistant'},{role:'user'}],['a','u']),null);
 assert.equal(latestQuickReplyEntryId([{role:'user'},{role:'assistant'},{role:'assistant'}],['u','a','']),null);
 assert.equal(latestQuickReplyEntryId([{role:'assistant'},{role:'toolResult'},{role:'assistant'}],['a','t','b']),'b');
});

test('an action is usable only for the visible idle session with an empty composer and matching live snapshot',async()=>{
 const {validNativeQuickReply}=await j.import('../lib/native-quick-reply.ts');const context={sessionId:'session-1',assistantEntryId:'entry-1',isStreaming:false,hasText:false,hasAttachments:false,hasAnnotations:false,suppressed:false};
 assert.equal(validNativeQuickReply(a,{...a},context),true);
 for(const change of [{sessionId:'session-2'},{assistantEntryId:'entry-2'},{isStreaming:true},{hasText:true},{hasAttachments:true},{hasAnnotations:true},{suppressed:true}])assert.equal(validNativeQuickReply(a,{...a},{...context,...change}),false);
 assert.equal(validNativeQuickReply(a,{...a,message:'later action'},context),false);
});
