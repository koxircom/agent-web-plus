'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const core = require('../usage-ledger-core.js');

const NOW = Date.parse('2026-10-18T04:00:00.000Z');
const TODAY = core.day(NOW);
const YESTERDAY = core.day(NOW - 86400000);

function bucket({ engine, model = 'gpt-6-sol', role = 'main', day = TODAY, sessionId = 'pi-session', inputTokens = 1000000, outputTokens = 0, costNano = 0, unpricedTokens = 0 } = {}) {
  const value = {
    sessionId,
    provider: 'openai',
    model,
    role,
    day,
    inputTokens,
    outputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: inputTokens + outputTokens,
    messageCount: 1,
    calls: role === 'subagent' ? 1 : 0,
    records: 1,
    costNano,
    unpricedTokens,
    missingUsage: 0,
  };
  if (engine !== undefined) value.engine = engine;
  return value;
}

function ledger(buckets, extra = {}) {
  return {
    version: 2,
    snapshotId: 'engine-fixture',
    generatedAt: '2026-10-18T04:00:00.000Z',
    buckets,
    sessions: {},
    ...extra,
  };
}

test('engine filter runs before models and composes with Beijing date, role, and model filters', () => {
  const pi = bucket({ engine: undefined, sessionId: 'pi-today', model: 'gpt-6-sol' });
  const codexToday = bucket({ engine: 'codex', role: 'subagent', sessionId: 'codex-today', unpricedTokens: 120 });
  const codexYesterday = bucket({ engine: 'codex', day: YESTERDAY, sessionId: 'codex-yesterday', model: 'gpt-6.1-sol' });
  const data = ledger([pi, codexToday, codexYesterday]);

  const combined = core.aggregate(data, { now: NOW });
  assert.equal(combined.totalTokens, pi.totalTokens + codexToday.totalTokens + codexYesterday.totalTokens);
  assert.equal(combined.modelBreakdowns.find(item => item.key === 'gpt-6-sol').totalTokens, pi.totalTokens + codexToday.totalTokens);

  const codex = core.aggregate(data, { engine: 'codex', now: NOW });
  assert.equal(codex.totalTokens, codexToday.totalTokens + codexYesterday.totalTokens);
  assert.deepEqual(codex.allModels.map(([key]) => key).sort(), ['gpt-6-sol', 'gpt-6.1-sol']);

  const crossFiltered = core.aggregate(data, {
    engine: 'codex', timeRange: 'today', role: 'subagent', model: 'gpt-6-sol', now: NOW,
  });
  assert.equal(crossFiltered.totalTokens, codexToday.totalTokens);
  assert.equal(crossFiltered.sessionCount, 1);
  assert.equal(crossFiltered.roles.subagent.totalTokens, codexToday.totalTokens);
  assert.equal(core.aggregate(data, { engine: 'pi', now: NOW }).totalTokens, pi.totalTokens);
});

test('missing engine remains Pi-compatible; unknown explicit engines are rejected', () => {
  const oldBucket = bucket({ sessionId: 'old-pi' });
  const codexBucket = bucket({ engine: 'codex', sessionId: 'codex' });
  const data = ledger([oldBucket, codexBucket]);
  assert.equal(core.aggregate(data, { engine: 'pi' }).totalTokens, oldBucket.totalTokens);
  assert.equal(core.aggregate(data, { engine: 'all' }).totalTokens, oldBucket.totalTokens + codexBucket.totalTokens);
  assert.throws(() => core.aggregate(data, { engine: 'other' }), /Invalid engine/);
  assert.throws(() => core.validate(ledger([bucket({ engine: 'other' })])), /Invalid bucket engine/);
});

test('Codex keeps its unpriced count and zero cost while Pi retains SDK reference pricing', () => {
  const pi = bucket({ sessionId: 'pi-priced' });
  const codex = bucket({ engine: 'codex', sessionId: 'codex-unpriced', costNano: 9000000000, unpricedTokens: 100 });
  const data = ledger([pi, codex]);

  const piStats = core.aggregate(data, { engine: 'pi' });
  const codexStats = core.aggregate(data, { engine: 'codex' });
  assert.ok(piStats.costNano > 0);
  assert.equal(codexStats.costNano, 0);
  assert.equal(codexStats.unpricedTokens, 100);
  assert.equal(codexStats.codexTokens, codex.totalTokens);
  assert.equal(codexStats.modelBreakdowns[0].costNano, 0);
});

test('Codex nested workers count as one conversation while physical totals/date/role filters stay exact',()=>{
 const root='codex:root',child='codex:child',nested='codex:nested';
 const data=ledger([bucket({engine:'codex',sessionId:root,inputTokens:100}),bucket({engine:'codex',sessionId:child,role:'subagent',inputTokens:20}),bucket({engine:'codex',sessionId:nested,role:'subagent',inputTokens:30}),bucket({engine:'codex',sessionId:child,role:'subagent',day:YESTERDAY,inputTokens:40}),bucket({sessionId:'pi',inputTokens:5})],{sessions:{[root]:{title:'真实主会话'},[child]:{parentSessionId:root,title:'子任务甲'},[nested]:{parentSessionId:child,title:'子任务乙'},pi:{title:'Pi会话'}}});
 const today=core.aggregate(data,{engine:'codex',timeRange:'today',now:NOW});
 assert.equal(today.sessionCount,1);assert.equal(today.physicalSessionCount,3);assert.equal(today.totalTokens,150);assert.equal(today.topSessions[0].id,root);assert.equal(today.topSessions[0].title,'真实主会话');assert.equal(today.topSessions[0].subagentCount,2);assert.equal(today.topSessions[0].subagentTokens,50);assert.equal(today.modelBreakdowns[0].sessionCount,1);
 const children=core.aggregate(data,{engine:'codex',role:'subagent',timeRange:'today',now:NOW});assert.equal(children.totalTokens,50);assert.equal(children.sessionCount,1);
 const main=core.aggregate(data,{engine:'codex',role:'main',timeRange:'today',now:NOW});assert.equal(main.totalTokens,100);assert.equal(main.topSessions[0].subagentCount,0);
 assert.equal(core.aggregate(data,{engine:'codex',timeRange:'yesterday',now:NOW}).totalTokens,40);
 const combined=core.aggregate(data,{timeRange:'today',now:NOW});assert.equal(combined.totalTokens,155);assert.equal(combined.sessionCount,2);
 assert.equal(core.aggregate(data,{engine:'pi',timeRange:'today',now:NOW}).sessionCount,1);
});
test('missing parents, malformed values and cycles cannot hide or merge independent execution records',()=>{
 for(const sessions of [{'codex:a':{parentSessionId:'codex:missing'}},{'codex:a':{parentSessionId:42}},{'codex:a':{parentSessionId:'codex:b'},'codex:b':{parentSessionId:'codex:a'}}]){
  const data=ledger([bucket({engine:'codex',sessionId:'codex:a'}),bucket({engine:'codex',sessionId:'codex:b'})],{sessions});const stats=core.aggregate(data,{engine:'codex'});assert.equal(stats.sessionCount,2);assert.equal(stats.totalTokens,2000000);
 }
});
test('server and browser use the identical accounting source',()=>{
 assert.equal(fs.readFileSync(path.join(__dirname,'../usage-ledger-core.js'),'utf8'),fs.readFileSync(path.join(__dirname,'../../bin/usage-guard/usage-ledger-core.js'),'utf8'));
});
