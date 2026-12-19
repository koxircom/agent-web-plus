import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { userMessageKey, preservePendingUserMessage, bindUserMessageIdentity, bindUserHistoryIdentities, reconcileDeliveredUserEntry, reconcileUserReceipt, preserveLiveUserMessages, userMessageRenderKey, bindLiveAssistantMessage, preserveLiveAssistantMessages } = await createJiti(import.meta.url).import("./prompt-recovery.ts");

function textMessage(content) {
  return { role: "user", content, timestamp: 1 };
}

test("builds stable keys for matching optimistic text messages", () => {
  assert.equal(userMessageKey(textMessage("repeat this")), userMessageKey(textMessage("repeat this")));
  assert.notEqual(userMessageKey(textMessage("first")), userMessageKey(textMessage("second")));
});

test('history arriving before SSE replaces an image echo by request/entry identity despite SDK transformations',()=>{
 const echo={role:'user',content:[{type:'text',text:'inspect'},{type:'image',data:'original',mimeType:'image/png'}],timestamp:1};
 const history={role:'user',content:[{type:'text',text:'inspect\n[Image: original 1140x2616, displayed at 872x2000.]'},{type:'image',data:'resized',mimeType:'image/png'}],timestamp:2};
 const pending={sessionId:'s',message:echo,precedingEntryIds:[],requestId:'request-a'};
 bindUserMessageIdentity(echo,{requestId:'request-a'});bindUserHistoryIdentities([history],['entry-a'],{'request-a':'entry-a'});
 assert.notEqual(userMessageKey(echo),userMessageKey(history));
 const view=preservePendingUserMessage([history],['entry-a'],'s',pending);assert.deepEqual(view,[history]);
 const delivered={...history};bindUserMessageIdentity(delivered,{requestId:'request-a'});
 assert.equal(reconcileDeliveredUserEntry(view,delivered,pending),view);
});

test('SSE first consumes only its own echo and a replay cannot append across intervening assistant messages',()=>{
 const echo=textMessage('same'),pending={sessionId:'s',message:echo,precedingEntryIds:[],requestId:'request-a'};
 bindUserMessageIdentity(echo,{requestId:'request-a'});
 const first={...echo,timestamp:2};bindUserMessageIdentity(first,{requestId:'request-a'});
 const once=reconcileDeliveredUserEntry([echo],first,pending);assert.deepEqual(once,[first]);
 const assistant={role:'assistant',content:[],timestamp:3},replay={...first};bindUserMessageIdentity(replay,{requestId:'request-a'});
 const withAnswer=[...once,assistant];assert.equal(reconcileDeliveredUserEntry(withAnswer,replay,null),withAnswer);
});

test('distinct identical submissions remain distinct even at the same timestamp',()=>{
 const a=textMessage('same'),b=textMessage('same');bindUserMessageIdentity(a,{requestId:'a',entryId:'1'});bindUserMessageIdentity(b,{requestId:'b',entryId:'2'});
 assert.deepEqual(reconcileDeliveredUserEntry([a],b,null),[a,b]);
 assert.deepEqual(reconcileUserReceipt([a,b],'a','1'),[a,b]);
});

test('a committed receipt removes only the exact echo already present in authoritative history',()=>{
 const history=textMessage('same'),echo=textMessage('same'),other=textMessage('same');
 bindUserHistoryIdentities([history,other],['entry-a','entry-b']);bindUserMessageIdentity(echo,{requestId:'request-a'});
 const assistant={role:'assistant',content:[],timestamp:2};
 assert.deepEqual(reconcileUserReceipt([history,echo,other,assistant],'request-a','entry-a'),[history,other,assistant]);
});

test('receipt transfers exact identity to history before later event replay',()=>{
 const history=textMessage('same'),echo=textMessage('same'),other=textMessage('same');
 bindUserHistoryIdentities([history,other],['entry-a','entry-b'],{'request-b':'entry-b'});
 bindUserMessageIdentity(echo,{requestId:'request-a'});
 const reconciled=reconcileUserReceipt([history,other,echo],'request-a','entry-a');
 assert.deepEqual(reconciled,[history,other]);
 const replay=textMessage('same');bindUserMessageIdentity(replay,{requestId:'request-a'});
 assert.equal(reconcileDeliveredUserEntry(reconciled,replay,null),reconciled);
 const distinct=textMessage('same');bindUserMessageIdentity(distinct,{requestId:'request-c'});
 assert.deepEqual(reconcileDeliveredUserEntry(reconciled,distinct,null),[history,other,distinct]);
});

test('conflicting receipt identity leaves both existing entries untouched',()=>{
 const a=textMessage('same'),b=textMessage('same');
 bindUserMessageIdentity(a,{entryId:'entry-a',requestId:'request-a'});
 bindUserMessageIdentity(b,{entryId:'entry-b',requestId:'request-b'});
 const history=[a,b];
 assert.equal(reconcileUserReceipt(history,'request-a','entry-b'),history);
 const replay=textMessage('same');bindUserMessageIdentity(replay,{requestId:'request-b'});
 assert.equal(reconcileDeliveredUserEntry(history,replay,null),history);
});

test('another request cannot consume the local echo and unresolved history never certifies it by text',()=>{
 const echo=textMessage('same'),other=textMessage('same'),pending={sessionId:'s',message:echo,precedingEntryIds:[],requestId:'own'};
 bindUserMessageIdentity(echo,{requestId:'own'});bindUserHistoryIdentities([other],['entry-other'],{other:'entry-other'});
 assert.deepEqual(preservePendingUserMessage([other],['entry-other'],'s',pending),[other,echo]);
 assert.deepEqual(reconcileDeliveredUserEntry([echo],other,pending),[echo,other]);
});

test('identity annotations do not mutate frozen wire payloads or serialized cache bytes',()=>{
 const message=Object.freeze(textMessage('same')),before=JSON.stringify(message);
 bindUserMessageIdentity(message,{requestId:'a',entryId:'1'});assert.equal(JSON.stringify(message),before);
 const replay=textMessage('same');bindUserMessageIdentity(replay,{requestId:'a',entryId:'1'});
 const history=[message];assert.equal(reconcileDeliveredUserEntry(history,replay,null),history);
});

test("includes attached images in optimistic message keys", () => {
  const submitted = {
    role: "user",
    content: [
      { type: "text", text: "inspect" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
    ],
    timestamp: 1,
  };
  const differentImage = {
    ...submitted,
    content: [
      { type: "text", text: "inspect" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "BAUG" } },
    ],
  };
  assert.notEqual(userMessageKey(submitted), userMessageKey(differentImage));
});

test('unconfirmed text and image echoes survive old history without changing it',()=>{
 for(const message of [textMessage('same'),{role:'user',content:[{type:'image',data:'AQID',mimeType:'image/png'}],timestamp:1}]){
  const history=[{...message,timestamp:0}],pending={sessionId:'s',message,precedingEntryIds:['old']};
  const result=preservePendingUserMessage(history,['old'],'s',pending);
  assert.equal(result.length,2);assert.equal(result[1],message);assert.equal(history.length,1);
  assert.equal(preservePendingUserMessage(history,['new'],'s',pending),history);
  assert.equal(preservePendingUserMessage(history,['old'],'other',pending),history);
  assert.equal(preservePendingUserMessage(history,['old'],'s',null),history);
 }
});

 test('live user entries survive stale history until exact history identity takes over without remount',()=>{
 const live=textMessage('quote body');bindUserMessageIdentity(live,{sessionId:'s',requestId:'r',entryId:'e',awaitingHistory:true});
 const key=userMessageRenderKey(live);
 assert.deepEqual(preserveLiveUserMessages([], [live], 's'),[live]);
 assert.deepEqual(preserveLiveUserMessages([], [live], 'other'),[]);
 const saved=textMessage('quote body');bindUserHistoryIdentities([saved],['e'],{r:'e'});
 assert.deepEqual(preserveLiveUserMessages([saved],[live],'s'),[saved]);
 assert.equal(userMessageRenderKey(saved),key);
 assert.deepEqual(preserveLiveUserMessages([], [saved], 's'),[]);
 });
 test('optimistic to delivered identity preserves the rendered quote node',()=>{
 const echo=textMessage('same');bindUserMessageIdentity(echo,{requestId:'r'});const key=userMessageRenderKey(echo);
 const delivered=textMessage('same');bindUserMessageIdentity(delivered,{requestId:'r',entryId:'e'});
 reconcileDeliveredUserEntry([echo],delivered,{sessionId:'s',message:echo,requestId:'r',precedingEntryIds:[]});
 assert.equal(userMessageRenderKey(delivered),key);
 });

test('late exact identity joins the native row and optimistic preview without leaving a second bubble',async()=>{
 const {userMessageRequestId}=await createJiti(import.meta.url).import('./prompt-recovery.ts');
 const echo=textMessage('same'),pending={sessionId:'s',message:echo,precedingEntryIds:[],requestId:'own'};bindUserMessageIdentity(echo,{requestId:'own'});
 const native=textMessage('same');bindUserMessageIdentity(native,{entryId:'native-row',sessionId:'s',awaitingHistory:true});
 const before=reconcileDeliveredUserEntry([echo],native,pending);assert.equal(before.length,2);
 const enriched=textMessage('same');bindUserMessageIdentity(enriched,{entryId:'native-row',requestId:'own',sessionId:'s'});
 const after=reconcileDeliveredUserEntry(before,enriched,pending);assert.deepEqual(after,[native]);assert.equal(userMessageRequestId(after[0]),'own');
});

test('late live identity cannot turn an already loaded history entry back into an unconfirmed handover',()=>{
 const saved=textMessage('same');bindUserMessageIdentity(saved,{entryId:'native-row',sessionId:'s',awaitingHistory:false});
 const echo=textMessage('same');bindUserMessageIdentity(echo,{requestId:'own'});const pending={sessionId:'s',message:echo,precedingEntryIds:[],requestId:'own'};
 const live=textMessage('same');bindUserMessageIdentity(live,{entryId:'native-row',requestId:'own',sessionId:'s',awaitingHistory:true});
 const view=reconcileDeliveredUserEntry([saved,echo],live,pending);assert.deepEqual(view,[saved]);
 assert.deepEqual(preserveLiveUserMessages([],view,'s'),[],'an older window must not resurrect the certified entry as an unconfirmed live handover');
});

test('a stale history window retains only this session leaf and run exact pending assistant entries', () => {
  const user = { role: 'user', content: 'prompt', timestamp: 1 };
  const assistant = { role: 'assistant', content: [{ type: 'text', text: 'seen reply' }], timestamp: 2 };
  const staleHistory = [user];
  const entryIds = ['user-entry'];
  const owner = { sessionId: 's', leafId: 'leaf-a', runId: 7 };
  bindLiveAssistantMessage(assistant, { ...owner, entryId: 'assistant-entry:0' });

  assert.deepEqual(
    preserveLiveAssistantMessages(staleHistory, [user, assistant], entryIds, owner),
    [user, assistant],
    'an exact assistant entry already seen in this run survives a stale history response',
  );
  assert.deepEqual(
    preserveLiveAssistantMessages([user, { ...assistant }], [user, assistant], ['user-entry', 'other-assistant-entry'], owner),
    [user, { ...assistant }, assistant],
    'matching text under another entry ID does not consume this assistant entry',
  );
  assert.deepEqual(preserveLiveAssistantMessages(staleHistory, [assistant], entryIds, { ...owner, sessionId: 'other' }), staleHistory);
  assert.deepEqual(preserveLiveAssistantMessages(staleHistory, [assistant], entryIds, { ...owner, leafId: 'leaf-b' }), staleHistory);
  assert.deepEqual(preserveLiveAssistantMessages(staleHistory, [assistant], entryIds, { ...owner, runId: 8 }), staleHistory);

  const confirmed = { role: 'assistant', content: [{ type: 'text', text: 'seen reply' }], timestamp: 3 };
  assert.deepEqual(
    preserveLiveAssistantMessages([user, confirmed], [user, assistant], ['user-entry', 'assistant-entry:0'], owner),
    [user, confirmed],
    'the authoritative exact entry takes ownership without a duplicate',
  );
  const exactHistory = [user, confirmed];
  const handedOff = preserveLiveAssistantMessages(exactHistory, [user, assistant], ['user-entry', 'assistant-entry:0'], owner);
  assert.equal(handedOff, exactHistory, 'the exact history window remains the display owner');
  assert.deepEqual(
    preserveLiveAssistantMessages(staleHistory, handedOff, entryIds, owner),
    [user, confirmed],
    'a later stale window must retain the exact entry after history took ownership',
  );
});

// Windows can expose native history without the request-to-entry receipt map.
test('receipt identity retires preview when history omits request mapping',()=>{
 const echo=textMessage('synthetic question');
 bindUserMessageIdentity(echo,{requestId:'own',entryId:'native-1'});
 const pending={sessionId:'s',message:echo,requestId:'own',precedingEntryIds:[]};
 const native=textMessage('synthetic question');
 bindUserHistoryIdentities([native],['native-1']);
 assert.deepEqual(preservePendingUserMessage([native],['native-1'],'s',pending),[native]);
 const another=textMessage('synthetic question');
 bindUserHistoryIdentities([another],['different']);
 assert.equal(preservePendingUserMessage([another],['different'],'s',pending).length,2);
});

test('receipt then history then repeated prompt_done refresh never resurrects own echo',()=>{
 const echo=textMessage('same');bindUserMessageIdentity(echo,{requestId:'own'});
 const pending={sessionId:'s',message:echo,requestId:'own',precedingEntryIds:[]};
 let view=reconcileUserReceipt([echo],'own','native-1');
 for(let turn=0;turn<3;turn++){
  const native=textMessage('same');const reply={role:'assistant',content:[],timestamp:2};
  const history=[native,reply];bindUserHistoryIdentities(history,['native-1','answer']);
  const live=preserveLiveUserMessages(history,view,'s');
  view=preservePendingUserMessage(live,['native-1','answer'],'s',pending);
  assert.equal(view.filter(m=>m.role==='user').length,1);
  assert.deepEqual(view,history);
 }
});

test('history before receipt hands native identity back to optimistic owner',()=>{
 const echo=textMessage('synthetic');bindUserMessageIdentity(echo,{requestId:'own'});
 const pending={sessionId:'s',message:echo,requestId:'own',precedingEntryIds:[]};
 const native=textMessage('synthetic'), answer={role:'assistant',content:[],timestamp:2};
 bindUserHistoryIdentities([native,answer],['native','answer'],{own:'native'});
 let view=preservePendingUserMessage([native,answer],['native','answer'],'s',pending);
 view=reconcileUserReceipt(view,'own','native');
 const reloaded=textMessage('synthetic');
 bindUserHistoryIdentities([reloaded,answer],['native','answer']);
 view=preservePendingUserMessage([reloaded,answer],['native','answer'],'s',pending);
 assert.deepEqual(view,[reloaded,answer]);
 const different=textMessage('synthetic');
 bindUserHistoryIdentities([different],['different']);
 assert.deepEqual(preservePendingUserMessage([different],['different'],'s',pending),[different,echo]);
});
test('long-turn tail window never teleports already-committed older user/assistant entries after the final reply', () => {
  const oldUser = textMessage('long turn prompt');
  bindUserMessageIdentity(oldUser, { sessionId: 's', requestId: 'req-old', entryId: 'entry-old-user', awaitingHistory: true });
  const oldAssistant = { role: 'assistant', content: [{ type: 'text', text: 'step 1' }], timestamp: 2 };
  const owner = { sessionId: 's', leafId: 'leaf-tail', runId: 9 };
  bindLiveAssistantMessage(oldAssistant, { ...owner, entryId: 'entry-old-asst' });
  const pendingEcho = textMessage('long turn prompt');
  bindUserMessageIdentity(pendingEcho, { requestId: 'req-old' });
  const pending = { sessionId: 's', message: pendingEcho, precedingEntryIds: [], requestId: 'req-old' };

  const finalReply = { role: 'assistant', content: [{ type: 'text', text: 'final answer' }], timestamp: 99 };
  const tailWindow = [finalReply];
  const tailEntryIds = ['entry-final'];
  const summaryTree = [
    {
      entry: { id: 'entry-root', parentId: null, type: 'message', timestamp: '' },
      children: [
        {
          entry: { id: 'entry-final', parentId: 'entry-old-asst', type: 'message', timestamp: '' },
          compressedEntryIds: ['entry-old-user', 'entry-old-asst'],
          children: [],
        },
      ],
    },
  ];
  const windowCtx = { hasMore: true, tree: summaryTree, promptEntryIds: { 'req-old': 'entry-old-user' } };

  const afterLiveUser = preserveLiveUserMessages(tailWindow, [oldUser, oldAssistant, finalReply], 's', windowCtx);
  assert.deepEqual(afterLiveUser, [finalReply], 'old user prompt above tail window must not be appended after finalReply');

  const afterLiveAsst = preserveLiveAssistantMessages(afterLiveUser, [oldUser, oldAssistant, finalReply], tailEntryIds, owner, windowCtx);
  assert.deepEqual(afterLiveAsst, [finalReply], 'old assistant step above tail window must not be appended after finalReply');

  const afterPending = preservePendingUserMessage(afterLiveAsst, tailEntryIds, 's', pending, windowCtx);
  assert.deepEqual(afterPending, [finalReply], 'pending echo committed above tail window must not be appended after finalReply');
});
