import { readFileSync } from "node:fs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildNativeTurnUsages, buildSingleStepTurnUsage, resolvePromptCacheExpiresAt, DEFAULT_PROMPT_CACHE_TTL_MS, EXTENDED_PROMPT_CACHE_TTL_MS } = await jiti.import('./native-turn-usage.ts');
const { buildSessionContext } = await jiti.import('./session-context.ts');
const user=(timestamp,content='synthetic request')=>({role:'user',timestamp,content});
const u=(input,output,cacheRead=0,cacheWrite=0,cost=0)=>({input,output,cacheRead,cacheWrite,...(cost==null?{}:{cost:{total:cost}})});
const assistant=(timestamp,usage,stopReason='stop',content=[{type:'text',text:'ok'}],model='model-a')=>({role:'assistant',timestamp,usage,stopReason,content,model,provider:'fixture'});
const tool=(id,name,details)=>({role:'toolResult',toolCallId:id,toolName:name,content:[],details});
const call=(id,name)=>({type:'toolCall',toolCallId:id,toolName:name,input:{}});
const run=(m,ids,opts={})=>buildNativeTurnUsages(m,ids,{hasEarlier:false,isRunning:false,...opts});

test('sums persisted steps including cache write and recorded cost',()=>{
 const m=[user(1000),assistant(2000,u(10,3,4,5,.2),'toolUse',[call('c','bash')]),tool('c','bash',{}),assistant(3000,u(8,2,1,2,.3))];
 const a=run(m,['u','a1','t','a2']).get('a2');assert.equal(a.input,18);assert.equal(a.output,5);assert.equal(a.cacheRead,5);assert.equal(a.cacheWrite,7);assert.equal(a.totalTokens,35);assert.equal(a.cost,.5);assert.equal(a.stepCount,2);assert.equal(a.toolStepCount,1);assert.equal(a.lastStep.output,2);
});
test('same entry id in independent session snapshots never shares data',()=>{
 const a=run([user(1),assistant(2,u(9,1))],['u','same']);const b=run([user(1),assistant(2,u(99,2))],['u','same']);assert.equal(a.get('same').input,9);assert.equal(b.get('same').input,99);
});
test('missing or duplicate identities do not establish an owner',()=>{
 const m=[user(1),assistant(2,u(1,1))];assert.equal(run(m,['u',null]).size,0);assert.equal(run(m,['same','same']).size,0);
});
test('incomplete earlier history and active final turn cannot be presented as complete',()=>{
 const m=[user(1),assistant(2,u(1,1))];assert.equal(run(m,['u','a'],{hasEarlier:true}).size,0);assert.equal(run(m,['u','a'],{isRunning:true}).size,0);
});
test('missing usage or malformed token counts cannot become a fabricated total',()=>{
 assert.equal(run([user(1),assistant(2,undefined)],['u','a']).size,0);assert.equal(run([user(1),assistant(2,u(-1,2))],['u','a']).size,0);
});
test('cost zero is valid but unknown cost stays unknown',()=>{
 assert.equal(run([user(1),assistant(2,u(1,1,0,0,0))],['u','a']).get('a').cost,0);assert.equal(run([user(1),assistant(2,u(1,1,0,0,null))],['u','a']).get('a').cost,null);
});
test('different models do not present a combined turn as one model',()=>{
 const m=[user(1),assistant(2,u(1,1),'toolUse',[call('c','bash')],'model-a'),tool('c','bash',{}),assistant(3,u(1,1),'stop',undefined,'model-b')];assert.equal(run(m,['u','a','r','b']).get('b').model,null);
});
test('an Agent result without usage is explicitly incomplete',()=>{
 const m=[user(1),assistant(2,u(1,1),'toolUse',[call('child','Agent')]),tool('child','Agent',{kind:'pi-web-subagent'}),assistant(3,u(1,1))];const v=run(m,['u','a','r','b']).get('b');assert.equal(v.subagentIncomplete,true);assert.equal(v.subagent,null);
});
test('unknown or duplicate child result identity is never double counted',()=>{
 const m=[user(1),assistant(2,u(1,1),'toolUse',[call('child','subagent')]),tool('child','subagent',{results:[{usage:u(4,2)}]}),tool('child','subagent',{results:[{usage:u(4,2)}]}),assistant(3,u(1,1))];const v=run(m,['u','a','r1','r2','b']).get('b');assert.equal(v.subagentIncomplete,true);assert.notEqual(v.subagent?.input,8);
});
test('an interrupted incomplete turn is not treated as a completed total',()=>{
 assert.equal(run([user(1),assistant(2,u(1,1),'aborted')],['u','a']).size,0);
});
test('a duplicate earlier assistant entry is not summed twice',()=>{
 const m=[user(1),assistant(2,u(1,1),'toolUse',[call('c','bash')]),assistant(3,u(1,1),'toolUse',[call('d','bash')]),assistant(4,u(1,1))];assert.equal(run(m,['u','dup','dup','last']).size,0);
});
test('a later aborted step cannot be attached to an earlier terminal message',()=>{
 const m=[user(1),assistant(2,u(1,1)),assistant(3,u(2,2),'aborted')];assert.equal(run(m,['u','a','b']).size,0);
});
test('an unmatched child result is disclosed rather than silently omitted',()=>{
 const m=[user(1),assistant(2,u(1,1),'toolUse',[call('c','bash')]),tool('unknown','Agent',{}),assistant(3,u(1,1))];assert.equal(run(m,['u','a','r','b']).get('b').subagentIncomplete,true);
});
test('validated legacy child usage is matched to its originating tool call and kept separate',()=>{
 const m=[user(1),assistant(2,u(1,1,0,0,.1),'toolUse',[call('child','subagent')]),tool('child','subagent',{results:[{agent:'synthetic-agent',model:'model-child',usage:u(4,2,1,1,.25)}]}),assistant(3,u(2,3,0,0,.2))];const v=run(m,['u','a','r','b']).get('b');assert.equal(v.input,3);assert.equal(v.subagent.input,4);assert.equal(v.subagent.totalTokens,8);assert.equal(v.subagent.cost,.25);assert.equal(v.subagent.items[0].agent,'synthetic-agent');assert.equal(v.subagent.items[0].model,'model-child');assert.equal(v.subagentIncomplete,false);
});
test('steering and resume match existing turn boundaries, with later independent turns separated',()=>{
 const m=[user(1000),assistant(2000,u(1,1),'toolUse',[call('c','bash')]),user(3000,'steer'),assistant(4000,u(2,2),'aborted'),user(5000,'继续'),assistant(6000,u(3,3)),user(7000),assistant(8000,u(9,9))];const v=run(m,['u','a','steer','b','resume','c','u2','d']);assert.equal(v.get('c').input,6);assert.equal(v.get('c').groupingInferred,true);assert.equal(v.get('d').input,9);assert.equal(v.get('d').groupingInferred,false);
});
test('fractional and overflowing token counts are not presented as exact',()=>{
 assert.equal(run([user(1),assistant(2,u(.5,1))],['u','a']).size,0);
 const m=[user(1),assistant(2,u(Number.MAX_SAFE_INTEGER,1),'toolUse',[call('c','bash')]),assistant(3,u(1,1))];assert.equal(run(m,['u','a','b']).size,0);
});
test('provider recorded total tokens are preserved when supplied',()=>{
 const recorded={...u(10,2,3,4,.1),totalTokens:25};const result=run([user(1),assistant(2,recorded)],['u','a']).get('a');assert.equal(result.totalTokens,25);
});
test('malformed recorded total tokens cannot silently become a computed total',()=>{
 const recorded={...u(10,2,3,4,.1),totalTokens:-1};assert.equal(run([user(1),assistant(2,recorded)],['u','a']).size,0);
});
test('contradictory recorded totals are not called exact',()=>{
 const recorded={...u(10,2,3,4,.1),totalTokens:0};assert.equal(run([user(1),assistant(2,recorded)],['u','a']).size,0);
});

test('left inline usage summary delegates clicks cleanly to NativeTurnUsage popover handle', () => {
  const mv = readFileSync(new URL('../components/MessageView.tsx', import.meta.url), 'utf8');
  const ntu = readFileSync(new URL('../components/NativeTurnUsage.tsx', import.meta.url), 'utf8');
  assert.match(mv, /data-pi-inline-usage-trigger="true"/);
  assert.match(mv, /turnUsageRef\.current\?\.toggleFromElement\(/);
  assert.match(mv, /buildSingleStepTurnUsage\(/);
  assert.match(ntu, /forwardRef<NativeTurnUsageHandle/);
  assert.match(ntu, /toggleFromElement\(element: HTMLElement \| null\)/);
  assert.match(ntu, /单步用量明细/);
});

test('buildSingleStepTurnUsage validates step metrics, defaults omitted cache fields, and rejects invalid/empty usage', () => {
  const full = buildSingleStepTurnUsage({
    role: 'assistant',
    timestamp: 1000,
    model: 'gpt-test',
    provider: 'fixture',
    stopReason: 'stop',
    content: [{ type: 'text', text: 'ok' }],
    usage: { input: 239, output: 1100, cacheRead: 97408, cacheWrite: 0, totalTokens: 98747, cost: { total: 0.012 } },
  });
  assert.equal(full?.input, 239);
  assert.equal(full?.output, 1100);
  assert.equal(full?.cacheRead, 97408);
  assert.equal(full?.totalTokens, 98747);
  assert.equal(full?.cost, 0.012);
  assert.equal(full?.stepCount, 1);
  assert.equal(full?.singleStepOnly, true);
  assert.equal(full?.lastStep, null);
  assert.equal(full?.model, 'gpt-test');

  const omittedCache = buildSingleStepTurnUsage({
    role: 'assistant',
    timestamp: 1000,
    model: ' ',
    provider: 'fixture',
    stopReason: 'stop',
    content: [{ type: 'text', text: 'ok' }],
    usage: { input: 120, output: 30 },
  });
  assert.equal(omittedCache?.cacheRead, 0);
  assert.equal(omittedCache?.cacheWrite, 0);
  assert.equal(omittedCache?.totalTokens, 150);
  assert.equal(omittedCache?.cost, null);
  assert.equal(omittedCache?.model, null);

  assert.equal(buildSingleStepTurnUsage({
    role: 'assistant', timestamp: 1, model: 'm', provider: 'p', stopReason: 'stop', content: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
  }), null);
  assert.equal(buildSingleStepTurnUsage({
    role: 'assistant', timestamp: 1, model: 'm', provider: 'p', stopReason: 'stop', content: [],
    usage: { input: 10, output: 2, cacheRead: null },
  }), null);
  assert.equal(buildSingleStepTurnUsage({
    role: 'assistant', timestamp: 1, model: 'm', provider: 'p', stopReason: 'stop', content: [],
    usage: { input: -1, output: 2 },
  }), null);
});

test('buildSessionContext attaches full-branch turnUsages and turnDurations when tail clipping omits the opening user prompt', () => {
  const entries = [];
  let parentId = null;
  const userId = 'u-1';
  const baseTime = Date.parse('2026-12-08T00:00:00.000Z');
  entries.push({
    type: 'message',
    id: userId,
    parentId,
    timestamp: new Date(baseTime).toISOString(),
    message: { role: 'user', content: 'long multi-step task', timestamp: baseTime },
  });
  parentId = userId;

  const totalSteps = 65;
  for (let step = 1; step <= totalSteps; step++) {
    const isFinal = step === totalSteps;
    const stepTime = baseTime + step * 1000;
    const assistantId = `a-${step}`;
    const callId = `call-${step}`;
    entries.push({
      type: 'message',
      id: assistantId,
      parentId,
      timestamp: new Date(stepTime).toISOString(),
      message: {
        role: 'assistant',
        timestamp: stepTime,
        model: 'gpt-6-test',
        provider: 'fixture',
        stopReason: isFinal ? 'stop' : 'toolUse',
        content: isFinal
          ? [{ type: 'text', text: 'final answer' }]
          : [{ type: 'toolCall', id: callId, name: 'bash', arguments: { command: 'echo ok' } }],
        usage: { input: 100, output: 20, cacheRead: 1000, cacheWrite: 0, cost: { total: 0.01 } },
      },
    });
    parentId = assistantId;
    if (!isFinal) {
      const toolTime = stepTime + 500;
      const toolId = `t-${step}`;
      entries.push({
        type: 'message',
        id: toolId,
        parentId,
        timestamp: new Date(toolTime).toISOString(),
        message: { role: 'toolResult', toolCallId: callId, toolName: 'bash', content: [{ type: 'text', text: 'ok' }], timestamp: toolTime },
      });
      parentId = toolId;
    }
  }

  const context = buildSessionContext(entries, `a-${totalSteps}`, { tail: 50, sessionId: 'long-turn-sess' });
  assert.equal(context.hasMore, true);
  assert.equal(context.messages.some((m) => m.role === 'user'), false);
  const leafUsage = context.turnUsages?.[`a-${totalSteps}`];
  assert.ok(leafUsage, 'expected server turnUsages for tail-clipped leaf');
  assert.equal(leafUsage.stepCount, totalSteps);
  assert.equal(leafUsage.toolStepCount, totalSteps - 1);
  assert.equal(leafUsage.input, totalSteps * 100);
  assert.equal(leafUsage.output, totalSteps * 20);
  assert.equal(leafUsage.cacheRead, totalSteps * 1000);
  assert.equal(leafUsage.totalTokens, totalSteps * 1120);
  const leafDuration = context.turnDurations?.[`a-${totalSteps}`];
  assert.ok(leafDuration, 'expected server turnDurations for tail-clipped leaf');
  assert.equal(leafDuration.totalSec, totalSteps);
  assert.ok(leafDuration.activeSec > 0);
});

test('estimates cost from resolveRate when recorded cost is zero',()=>{
 const m=[user(1),assistant(2,u(1000000,100000,0,0,0),'stop',[{type:'text',text:'ok'}],'gemini-4-hydrogen')];
 const out=run(m,['u','a'],{resolveRate:()=>({input:1.5,output:7.5,cacheRead:0.075,cacheWrite:0})});
 const v=out.get('a');
 assert.ok(Math.abs(v.cost-2.25)<1e-6);
 assert.equal(v.costEstimated,true);
});

test('persists promptCacheExpiresAt for 5m/1h/explicit cache windows and nulls when unavailable', () => {
  const baseTs = 1_700_000_000_000;
  // Standard 5m window when cacheRead > 0
  const m5 = [user(baseTs - 1000), assistant(baseTs, u(100, 20, 500, 0, 0.01))];
  assert.equal(run(m5, ['u', 'a']).get('a').promptCacheExpiresAt, baseTs + DEFAULT_PROMPT_CACHE_TTL_MS);

  // Extended 1h window when cache_creation.ephemeral_1h_input_tokens > 0
  const m1h = [user(baseTs - 1000), assistant(baseTs, { ...u(100, 20, 0, 300, 0.02), cache_creation: { ephemeral_1h_input_tokens: 300 } })];
  assert.equal(run(m1h, ['u', 'a']).get('a').promptCacheExpiresAt, baseTs + EXTENDED_PROMPT_CACHE_TTL_MS);

  // Explicit promptCacheExpiresAt wins
  const explicitTs = baseTs + 90_000;
  const mExplicit = [user(baseTs - 1000), assistant(baseTs, { ...u(100, 20, 500, 0, 0.01), promptCacheExpiresAt: explicitTs })];
  assert.equal(run(mExplicit, ['u', 'a']).get('a').promptCacheExpiresAt, explicitTs);

  // No cache activity => null
  const mNone = [user(baseTs - 1000), assistant(baseTs, u(100, 20, 0, 0, 0.01))];
  assert.equal(run(mNone, ['u', 'a']).get('a').promptCacheExpiresAt, null);

  // Single-step helper also resolves promptCacheExpiresAt
  const single = buildSingleStepTurnUsage(assistant(baseTs, u(10, 5, 200, 0, 0.01)));
  assert.equal(single?.promptCacheExpiresAt, baseTs + DEFAULT_PROMPT_CACHE_TTL_MS);
  assert.equal(resolvePromptCacheExpiresAt(assistant(0, u(10, 5, 200, 0, 0.01))), null);
});
