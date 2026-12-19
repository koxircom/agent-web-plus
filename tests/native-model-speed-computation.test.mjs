import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const j=createJiti(import.meta.url,{jsx:{runtime:'automatic'},tsconfigPaths:true});
const {
  completedModelSpeed,
  buildNativeTurnSpeeds,
  buildActiveTurnLiveSpeed,
  estimateStreamingAssistantTokens,
}=await j.import('../lib/native-model-speed.ts');
const {buildSessionContext}=await j.import('../lib/session-context.ts');
const {processAgentSessionEvent}=await j.import('../hooks/use-agent-session/processAgentEvent.ts');
const {INITIAL_STREAMING_STATE}=await j.import('../lib/streaming-message.ts');

const base={role:'assistant',timestamp:1_700_000_000_000,completedAt:1_700_000_010_000,usage:{output:120}};
const user=(timestamp,content='run commands')=>({role:'user',timestamp,content});
const assistantStep=(timestamp,completedAt,output,stopReason='toolUse',extra={})=>({
  role:'assistant',
  provider:'gateway',
  model:'gemini-4-neon',
  timestamp,
  ...(completedAt==null?{}:{completedAt}),
  stopReason,
  content:stopReason==='toolUse'?[{type:'toolCall',toolCallId:`call-${timestamp}`,toolName:'bash',input:{command:'echo ok'}}]:[{type:'text',text:'done'}],
  ...(output==null?{}:{usage:{input:100,output,cacheRead:0,cacheWrite:0,totalTokens:100+output}}),
  ...extra,
});
const toolResult=(toolCallId,timestamp)=>({
  role:'toolResult',
  toolCallId,
  toolName:'bash',
  timestamp,
  content:[{type:'text',text:'ok'}],
  isError:false,
});

test('computes the completed step from provider output and its own persisted timestamps',()=>{
 assert.deepEqual(completedModelSpeed(base),{tps:12,output:120});
 assert.deepEqual(completedModelSpeed({...base,completedAt:'2023-11-14T22:13:30.000Z'}),{tps:12,output:120});
});
test('rejects partial, malformed and unreasonably short measurements',()=>{
 for(const patch of [{completedAt:undefined},{completedAt:base.timestamp+99},{completedAt:base.timestamp-1},{timestamp:0},{usage:{output:0}},{usage:{output:Infinity}},{usage:{output:-1}},{usage:{output:'not-a-number'}}])assert.equal(completedModelSpeed({...base,...patch}),null);
});
test('an assistant split retains the original source usage for speed even when a displayed segment omits it',async()=>{
 const {splitAssistantDisplayRuns}=await j.import('../lib/enhancement-chat-bridge.ts');const source={...base,provider:'pi',model:'test',content:[{type:'text',text:'before'},{type:'thinking',thinking:'step'},{type:'text',text:'after'}]};const parts=splitAssistantDisplayRuns(source);assert.ok(parts.length>=2);assert.equal(parts[0].message.usage,undefined);assert.deepEqual(completedModelSpeed(source),{tps:12,output:120});assert.equal(completedModelSpeed(parts[0].message),null);
});

test('computes duration-weighted average speed across 16 tool-calling steps + final step, excluding tool execution time',()=>{
 const t0=1_700_000_000_000;
 const messages=[user(t0,'run 16 checks')];
 const entryIds=['u-1'];
 let cursor=t0+500;
 let expectedOutput=0;
 let expectedDurationMs=0;
 for(let i=1;i<=16;i++){
   const modelStart=cursor;
   const modelDur=2000; // 2s model generation
   const modelEnd=modelStart+modelDur;
   const stepOut=i%2===0?120:100; // 55 t/s average across tool steps
   messages.push(assistantStep(modelStart,modelEnd,stepOut,'toolUse'));
   entryIds.push(`a-${i}`);
   messages.push(toolResult(`call-${modelStart}`,modelEnd+10_000)); // 10s tool execution excluded!
   entryIds.push(`tr-${i}`);
   expectedOutput+=stepOut;
   expectedDurationMs+=modelDur;
   cursor=modelEnd+10_000;
 }
 // Final step alone is slower (33.4 t/s), which previously masked the earlier 16 steps
 const finalStart=cursor;
 const finalDur=10_000;
 const finalOut=334;
 messages.push(assistantStep(finalStart,finalStart+finalDur,finalOut,'stop'));
 entryIds.push('a-17');
 expectedOutput+=finalOut;
 expectedDurationMs+=finalDur;

 const speeds=buildNativeTurnSpeeds(messages,entryIds,{isRunning:false});
 assert.equal(speeds.size,1);
 const turnMetric=speeds.get('a-17');
 assert.ok(turnMetric);
 assert.equal(turnMetric.stepCount,17);
 assert.equal(turnMetric.output,expectedOutput);
 assert.equal(turnMetric.durationMs,expectedDurationMs);
 assert.equal(turnMetric.live,false);
 const expectedTps=expectedOutput/(expectedDurationMs/1000);
 assert.ok(Math.abs(turnMetric.tps-expectedTps)<1e-9);
 assert.notEqual(Number(turnMetric.tps.toFixed(1)),33.4);
});

test('excludes failed retry attempts and untimed steps from both numerator and denominator, and handles steering/resume',()=>{
 const t0=1_700_000_000_000;
 const messages=[
   user(t0,'task'),
   assistantStep(t0+100,t0+2100,100,'toolUse'), // 2s, 100 tok
   assistantStep(t0+2200,t0+2700,50,'error',{retryAttempt:true}), // superseded retry: excluded
   assistantStep(t0+3000,null,999,'toolUse'), // untimed: excluded from both numerator and denominator
   toolResult(`call-${t0+100}`,t0+15000),
   user(t0+15500,'steer note'),
   assistantStep(t0+16000,t0+17000,30,'aborted'), // 1s, 30 tok
   user(t0+25000,'继续'), // 8s pause excluded
   assistantStep(t0+25500,t0+27500,70,'stop'), // 2s, 70 tok
   user(t0+40000,'next turn'),
   assistantStep(t0+40500,t0+42500,80,'stop'), // 2s, 80 tok -> 40 t/s
 ];
 const entryIds=['u1','a1','a-retry','a-untimed','tr1','u2','a2','u3','a3','u4','a4'];
 const runningMap=buildNativeTurnSpeeds(messages,entryIds,{isRunning:true});
 assert.equal(runningMap.has('a3'),true);
 assert.equal(runningMap.has('a4'),false);

 const settledMap=buildNativeTurnSpeeds(messages,entryIds,{isRunning:false});
 const t1=settledMap.get('a3');
 assert.ok(t1);
 assert.equal(t1.stepCount,3);
 assert.equal(t1.output,200);
 assert.equal(t1.durationMs,5000);
 assert.equal(t1.tps,40);

 const t2=settledMap.get('a4');
 assert.ok(t2);
 assert.equal(t2.stepCount,1);
 assert.equal(t2.tps,40);
});

test('buildSessionContext attaches full-branch turnSpeeds when tail pagination omits earlier steps of a multi-step turn',()=>{
 const t0=1_700_000_000_000;
 const iso=(ms)=>new Date(ms).toISOString();
 const entries=[
   {type:'session',version:3,id:'s1',timestamp:iso(t0),cwd:'/tmp'},
   {type:'message',id:'u-1',parentId:null,timestamp:iso(t0+100),message:{role:'user',content:'go',timestamp:t0}},
   {type:'message',id:'a-1',parentId:'u-1',timestamp:iso(t0+3000),message:assistantStep(t0+1000,null,100,'toolUse')},
   {type:'message',id:'tr-1',parentId:'a-1',timestamp:iso(t0+15000),message:toolResult(`call-${t0+1000}`,t0+15000)},
   {type:'message',id:'a-2',parentId:'tr-1',timestamp:iso(t0+20000),message:assistantStep(t0+16000,null,100,'stop')},
 ];
 const ctx=buildSessionContext(entries,'a-2',{tail:2});
 assert.equal(ctx.hasMore,true);
 assert.ok(ctx.turnSpeeds?.['a-2']);
 assert.equal(ctx.turnSpeeds['a-2'].stepCount,2);
 assert.equal(ctx.turnSpeeds['a-2'].output,200);
 assert.equal(ctx.turnSpeeds['a-2'].durationMs,6000);
 assert.ok(Math.abs(ctx.turnSpeeds['a-2'].tps-(200/6))<1e-9);
});

test('buildActiveTurnLiveSpeed tracks streaming generation, holds steady across tool execution, and converges to final average',()=>{
 const t0=1_700_000_000_000;
 const messages=[user(t0,'check files')];
 const streaming1={
   role:'assistant',
   provider:'gateway',
   model:'gemini-4-neon',
   timestamp:t0+500,
   content:[{type:'text',text:'1234567890123456789012345678901234567890'}], // 40 ascii chars => 10 est tokens
 };
 assert.equal(estimateStreamingAssistantTokens(streaming1),10);

 // During step 1 streaming (1.0s elapsed)
 const live1=buildActiveTurnLiveSpeed(messages,streaming1,{now:t0+1500,isRunning:true});
 assert.ok(live1);
 assert.equal(live1.live,true);
 assert.equal(live1.estimated,true);
 assert.equal(live1.stepCount,1);
 assert.equal(live1.output,10);
 assert.equal(live1.durationMs,1000);
 assert.equal(live1.tps,10);

 // Step 1 finishes (authoritative 80 tokens in 2.0s), then tool executes for 12s (streamingMessage=null)
 messages.push(assistantStep(t0+500,t0+2500,80,'toolUse'));
 messages.push(toolResult(`call-${t0+500}`,t0+14500));
 const duringTool=buildActiveTurnLiveSpeed(messages,null,{now:t0+12500,isRunning:true});
 assert.ok(duringTool);
 assert.equal(duringTool.live,true);
 assert.equal(duringTool.stepCount,1);
 assert.equal(duringTool.output,80);
 assert.equal(duringTool.durationMs,2000);
 assert.equal(duringTool.tps,40); // unchanged during 12s tool wait!

 // Step 2 begins streaming (1.5s elapsed, 40 est tokens) -> weighted average (80+40)/(2.0+1.5)
 const streaming2={
   role:'assistant',
   provider:'gateway',
   model:'gemini-4-neon',
   timestamp:t0+14500,
   content:[{type:'text',text:'x'.repeat(160)}],
 };
 const live2=buildActiveTurnLiveSpeed(messages,streaming2,{now:t0+16000,isRunning:true});
 assert.ok(live2);
 assert.equal(live2.live,true);
 assert.equal(live2.stepCount,2);
 assert.equal(live2.output,120);
 assert.equal(live2.durationMs,3500);
 assert.ok(Math.abs(live2.tps-(120/3.5))<1e-9);
});

test('processAgentSessionEvent stamps completedAt on live assistant message_end when omitted by wire event',()=>{
 const messages=[];
 const nowBefore=Date.now();
 const ctx={
   sessionIdRef:{current:'s1'},
   nativeTaskClockRef:{current:null},
   executionEngine:'pi',
   optimisticUserMessageRef:{current:null},
   extensionUiRevisionRef:{current:0},
   agentStateRevisionRef:{current:0},
   rememberConsumedQueueRequest:()=>{},
   sessionPropIdRef:{current:'s1'},
   displayModelSnapshotRef:{current:null},
   lastThinkingRestoreRef:{current:null},
   lastPromptAttemptIdRef:{current:null},
   lastPromptRequestIdRef:{current:null},
   activeLeafIdRef:{current:null},
   promptRunIdRef:{current:1},
   assistantRunIdentityRef:{current:null},
   agentRunningRef:{current:true},
   messagesRef:{current:messages},
   setMessages:(updater)=>{
     const next=typeof updater==='function'?updater(messages):updater;
     messages.splice(0,messages.length,...next);
   },
   setActiveToolResults:()=>{},
   dispatch:()=>{},
   setAgentPhase:()=>{},
   recordNativeTaskTiming:()=>{},
   observeNativeTaskStart:()=>{},
   setQueuedMessages:()=>{},
   setRetryInfo:()=>{},
   setIsCompacting:()=>{},
   setCompactError:()=>{},
   setCompactResult:()=>{},
   setAgentRunning:()=>{},
   reconcileAgentState:async()=>{},
   stopRequestedRef:{current:false},
   settleUiStage:()=>false,
   scheduleEventStreamClose:()=>{},
   notifyPromptStage:()=>{},
   notifiedPromptRunIdRef:{current:0},
   addNotice:()=>{},
   pendingScrollToUserRef:{current:false},
   isNearBottomRef:{current:true},
   liveFollowFrameRef:{current:null},
   scrollContainerRef:{current:null},
   previousScrollTopRef:{current:0},
   scrollToBottom:()=>{},
   idleMessageReadsRef:{current:null},
   setPromptAnchorActive:()=>{},
   setPromptScrollRevision:()=>{},
   dispatchNotice:()=>{},
   handleExtensionUiRequest:()=>{},
   syncLiveModel:()=>{},
   loadSession:async()=>{},
   refreshPromptInbox:async()=>{},
   dataRef:{current:null},
   setData:()=>{},
   cancelEventStreamGrace:()=>{},
   sdkAgentActiveRef:{current:false},
   rpcPromptPendingRef:{current:false},
   setWebCardsRevision:()=>{},
   setExtensionDialogs:()=>{},
   setExtensionCustomUis:()=>{},
 };
 const startedAt=nowBefore-1200;
 processAgentSessionEvent({
   type:'message_end',
   entryId:'e-1',
   message:{role:'assistant',provider:'gateway',model:'gemini',timestamp:startedAt,stopReason:'toolUse',content:[{type:'toolCall',toolCallId:'c1',toolName:'bash',input:{}}],usage:{input:10,output:60,cacheRead:0,cacheWrite:0,totalTokens:70,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}},
 },ctx);
 assert.equal(messages.length,1);
 assert.equal(typeof messages[0].completedAt,'number');
 assert.ok(messages[0].completedAt>=nowBefore);
 const live=buildActiveTurnLiveSpeed([user(startedAt-100),messages[0]],null,{now:Date.now(),isRunning:true});
 assert.ok(live);
 assert.equal(live.output,60);
 assert.ok(live.tps>0);
});

test('prevents 100x explosion when turn-level cumulative output is placed only on the final assistant step (ACP multi-tool regression)',()=>{
 const t0=1_700_000_000_000;
 // Case A: 10 earlier timed steps (output=0) + final step carrying whole turn output (5000 tok in 2s).
 // Must sum all 11 step durations (10*4s + 2s = 42s) instead of 5000 / 2s = 2500 t/s!
 const msgsA=[user(t0,'fix odoo')];
 const idsA=['u-1'];
 let cursor=t0+500;
 for(let i=1;i<=10;i++){
   msgsA.push(assistantStep(cursor,cursor+4000,0,'toolUse'));
   idsA.push(`a-${i}`);
   msgsA.push(toolResult(`call-${cursor}`,cursor+14000));
   idsA.push(`tr-${i}`);
   cursor+=14000;
 }
 msgsA.push(assistantStep(cursor,cursor+2000,5000,'stop'));
 idsA.push('a-final');
 const speedsA=buildNativeTurnSpeeds(msgsA,idsA,{isRunning:false});
 const mA=speedsA.get('a-final');
 assert.ok(mA);
 assert.equal(mA.stepCount,11);
 assert.equal(mA.durationMs,42_000);
 assert.ok(Math.abs(mA.tps-(5000/42))<1e-6);

 // Case B: Earlier content steps are untimed and no authoritative generationDurationMs exists -> omit rather than fake 11132 t/s.
 const msgsB=[
   user(t0,'fix odoo'),
   assistantStep(0,null,0,'toolUse'),
   toolResult('call-0',0),
   assistantStep(t0+100_000,t0+108_739,97_284,'stop'),
 ];
 const speedsB=buildNativeTurnSpeeds(msgsB,['u-1','a-1','tr-1','a-final'],{isRunning:false});
 assert.equal(speedsB.has('a-final'),false);

 // Case C: Authoritative ACP SQLite DB turn metrics (decode excluding TTFT + E2E companion) stay exact live & after reload.
 const msgsC=[
   user(t0,'fix odoo'),
   assistantStep(t0+100,null,0,'toolUse'),
   toolResult(`call-${t0+100}`,t0+5000),
   assistantStep(t0,t0+1_662_568,97_284,'stop',{
     generationDurationMs:831_506,
     decodeDurationMs:305_000,
     decodeOutputTokens:92_354,
     ttftMs:4_950,
     generationStepCount:106,
   }),
 ];
 const speedsC=buildNativeTurnSpeeds(msgsC,['u-1','a-1','tr-1','a-final'],{isRunning:false});
 const mC=speedsC.get('a-final');
 assert.ok(mC);
 assert.equal(mC.mode,'decode');
 assert.equal(mC.stepCount,106);
 assert.equal(mC.ttftMs,4_950);
 assert.equal(mC.totalOutput,97_284);
 assert.ok(Math.abs(mC.tps-(92_354/305))<1e-6);
 assert.ok(Math.abs((mC.e2eTps??0)-(97_284/831.506))<1e-6);
});

test('uses pure decode speed excluding TTFT when streamed >= 250ms, and falls back to E2E on single-chunk micro-bursts (LobeChat #7845)',()=>{
 const t0=1_700_000_000_000;
 // Streamed response: 5s TTFT + 8.702s decode for 2397 tokens -> pure decode ~275.5 t/s
 const streamed={
   ...assistantStep(t0,t0+13_702,2397,'stop'),
   firstTokenAt:t0+5_000,
 };
 const dec=buildNativeTurnSpeeds([user(t0-100,'hi'),streamed],['u-1','a-1'],{isRunning:false}).get('a-1');
 assert.ok(dec);
 assert.equal(dec.mode,'decode');
 assert.equal(dec.ttftMs,5_000);
 assert.ok(Math.abs(dec.tps-(2397/8.702))<1e-6);
 assert.ok(Math.abs((dec.e2eTps??0)-(2397/13.702))<1e-6);

 // Single-chunk burst: 2.788s TTFT + 2ms decode for 125 tokens -> must NOT explode to 62,500 t/s!
 const burst={
   ...assistantStep(t0,t0+2_790,125,'stop'),
   firstTokenAt:t0+2_788,
 };
 const fb=buildNativeTurnSpeeds([user(t0-100,'hi'),burst],['u-1','a-1'],{isRunning:false}).get('a-1');
 assert.ok(fb);
 assert.equal(fb.mode,'e2e');
 assert.equal(fb.ttftMs,2_788);
 assert.ok(Math.abs(fb.tps-(125/2.79))<1e-6);
});

test('ACP multi-step live speed: authoritative SQLite metrics override char estimates and hold through tool waits',()=>{
 const t0=1_700_000_000_000;
 const messages=[user(t0,'fix odoo')];
 // sealed ACP steps without provider usage (live turn)
 messages.push(assistantStep(t0+100,t0+4100,null,'toolUse'));
 messages.push(toolResult('call-1',t0+60_000));
 messages.push(assistantStep(t0+60_100,t0+63_100,null,'toolUse'));
 messages.push(toolResult('call-2',t0+120_000));
 // streaming step with lastTokenAt frozen 10s ago (tool wait)
 const streaming={
   role:'assistant',provider:'antigravity-acp',model:'gemini-4-hydrogen',
   timestamp:t0+120_100,firstTokenAt:t0+120_600,lastTokenAt:t0+130_600,
   content:[{type:'text',text:'x'.repeat(200)}],
 };
 // Without authoritative metrics: duration must be capped at lastTokenAt (no decay during wait)
 const estimated=buildActiveTurnLiveSpeed(messages,streaming,{now:t0+180_000,isRunning:true});
 assert.ok(estimated);
 assert.equal(estimated.estimated,true);
 assert.equal(estimated.durationMs,(130_600-120_600)+(4100-100)+(63_100-60_100));
 // With authoritative DB metrics (real decode 18228 tok / 81470 ms): exact real decode speed
 const live=buildActiveTurnLiveSpeed(messages,streaming,{now:t0+180_000,isRunning:true,liveTurnMetrics:{
   outputTokens:18_727,generationDurationMs:158_211,decodeDurationMs:81_470,decodeOutputTokens:18_228,ttftMs:3_488,generationStepCount:22,
 }});
 assert.ok(live);
 assert.equal(live.live,true);
 assert.equal(live.mode,'decode');
 assert.equal(live.estimated,undefined);
 assert.equal(live.output,18_228);
 assert.equal(live.durationMs,81_470);
 assert.equal(live.stepCount,22);
 assert.ok(Math.abs(live.tps-18_228/81.47)<1e-6);
 // During tool wait with no streaming message the authoritative metric still holds steady
 const duringTool=buildActiveTurnLiveSpeed(messages,null,{now:t0+200_000,isRunning:true,liveTurnMetrics:{
   outputTokens:18_727,generationDurationMs:158_211,decodeDurationMs:81_470,decodeOutputTokens:18_228,ttftMs:3_488,generationStepCount:22,
 }});
 assert.ok(duringTool);
 assert.ok(Math.abs(duringTool.tps-18_228/81.47)<1e-6);
});

test('ACP live estimate calibration: scales char-estimated tokens by the last completed turn real/estimate ratio',()=>{
 const t0=1_700_000_000_000;
 // Completed turn: 10 est tokens of visible text but 240 real provider output tokens -> scale 24x
 const doneStep={...assistantStep(t0,t0+5000,240,'stop'),content:[{type:'text',text:'x'.repeat(40)}]};
 const messages=[user(t0-100,'hi'),doneStep,user(t0+10_000,'next')];
 const streaming={role:'assistant',provider:'antigravity-acp',model:'gemini-4-hydrogen',
   timestamp:t0+10_100,firstTokenAt:t0+10_600,lastTokenAt:t0+12_600,content:[{type:'text',text:'y'.repeat(40)}]}; // 10 est tokens
 const live=buildActiveTurnLiveSpeed(messages,streaming,{now:t0+60_000,isRunning:true});
 assert.ok(live);
 assert.equal(live.estimated,true);
 assert.equal(live.output,240); // 10 est * 24
 assert.equal(live.durationMs,2_000); // pure decode window capped at lastTokenAt (TTFT excluded)
 assert.ok(Math.abs(live.tps-240/2)<1e-6);
});

test('streamReducer stamps lastTokenAt on deltas and keeps turn-scoped live metrics across step end',async()=>{
 const {streamReducer,INITIAL_STREAMING_STATE}=await j.import('../lib/streaming-message.ts');
 let state=streamReducer(INITIAL_STREAMING_STATE,{type:'start'});
 state=streamReducer(state,{type:'snapshot',message:{role:'assistant',provider:'antigravity-acp',model:'gemini-4-hydrogen',content:[]}});
 state=streamReducer(state,{type:'delta',event:{type:'text_start',contentIndex:0}});
 const before=Date.now();
 state=streamReducer(state,{type:'delta',event:{type:'text_delta',delta:'hello',contentIndex:0}});
 assert.equal(typeof state.streamingMessage.lastTokenAt,'number');
 assert.ok(state.streamingMessage.lastTokenAt>=before);
 const stamped=state.streamingMessage.lastTokenAt;
 state=streamReducer(state,{type:'turn_speed_metrics',metrics:{decodeDurationMs:1000,decodeOutputTokens:200,generationStepCount:2}});
 assert.equal(state.liveTurnMetrics.decodeOutputTokens,200);
 state=streamReducer(state,{type:'end'});
 assert.equal(state.streamingMessage,null);
 assert.equal(state.liveTurnMetrics.decodeOutputTokens,200);
 state=streamReducer(state,{type:'turn_speed_metrics',metrics:null});
 assert.equal(state.liveTurnMetrics,null);
 state=streamReducer(state,{type:'end'});
 assert.strictEqual(state,INITIAL_STREAMING_STATE);
 void stamped;
});
