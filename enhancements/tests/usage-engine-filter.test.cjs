'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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

function panelFixture(initialLedger, { connected = false, fetchLedgers = [] } = {}) {
  const storage = new Map();
  const timers = new Map();
  const fetchCalls = [];
  let timerId = 0;
  const engineSelect = { value: 'all', onchange: null };
  const panel = {
    dataset: {},
    innerHTML: '',
    isConnected: connected,
    querySelector(selector) { return selector === '[data-usage-engine-select]' ? engineSelect : null; },
    querySelectorAll() { return []; },
  };
  const context = {
    console,
    AbortController,
    Date,
    __PI_ENH_USAGE_LEDGER__: initialLedger,
    PiUsageLedger: core,
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    setTimeout(callback, delay) {
      const id = ++timerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    fetch: async url => {
      fetchCalls.push(url);
      const next = fetchLedgers.length ? fetchLedgers.shift() : initialLedger;
      return {
        ok: true,
        status: 200,
        headers: { get: name => name.toLowerCase() === 'x-pi-usage-mode' ? 'native-local' : null },
        text: async () => JSON.stringify(next),
      };
    },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../pi-usage-panel.js'), 'utf8'), context);
  return { context, panel, engineSelect, storage, timers, fetchCalls };
}

test('engine dropdown exposes Pi Agent (Codex stats retired), persists selection, and resets model cleanly', () => {
  const oldLedger = ledger([bucket({ model: 'gpt-6-sol' })]);
  const f = panelFixture(oldLedger);
  f.context.PiUsagePanel.setFilters({ model: 'gpt-6-sol' });
  f.context.PiUsagePanel.render(f.panel, {}, { enabled: () => true });
  assert.match(f.panel.innerHTML, /data-usage-engine-select/);
  assert.match(f.panel.innerHTML, /<option value="pi"[^>]*>Pi Agent<\/option>/);
  assert.doesNotMatch(f.panel.innerHTML, /<option value="codex"/);

  f.engineSelect.value = 'pi';
  f.engineSelect.onchange({ target: f.engineSelect });
  const filters = f.context.PiUsagePanel.getFilters();
  assert.equal(filters.engine, 'pi');
  assert.equal(filters.model, 'gpt-6-sol');
  assert.equal(filters.timeRange, 'all');
  assert.equal(filters.role, 'all');
  const saved = JSON.parse(f.storage.get('pi-enh-usage-filters'));
  assert.equal(saved.engine, 'pi');
  assert.equal(saved.model, 'gpt-6-sol');
  assert.equal(f.fetchCalls.length, 0, 'disconnected fixture does not start a request');

  // Retired engine values cannot leave Pi-only scope, and resetFilters restores model to 'all'
  f.context.PiUsagePanel.setFilters({ engine: 'codex' });
  assert.equal(f.context.PiUsagePanel.getFilters().engine, 'pi');
  f.context.PiUsagePanel.resetFilters();
  assert.equal(f.context.PiUsagePanel.getFilters().engine, 'pi');
  assert.equal(f.context.PiUsagePanel.getFilters().model, 'all');
});

test('Pi loading status polls the shared snapshot and stops when ready while Codex-only loading stays idle', async () => {
  const codexOnlyLoading = ledger([], {
    engineStatus: { pi: { status: 'ready' }, codex: { status: 'loading', message: 'Codex 快照生成中' } },
  });
  const fCodex = panelFixture(codexOnlyLoading, { connected: true });
  fCodex.context.PiUsagePanel.render(fCodex.panel, {}, { enabled: () => true });
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(fCodex.panel.innerHTML, /data-usage-engine-status/);
  assert.equal(fCodex.timers.size, 0, 'retired Codex status must not trigger polling in Pi-only dashboard');
  fCodex.context.PiUsagePanel.dispose(fCodex.panel);

  const loading = ledger([], {
    engineStatus: { pi: { status: 'loading', message: 'Pi 快照生成中' }, codex: { status: 'disabled' } },
  });
  const ready = ledger([], {
    snapshotId: 'engine-fixture-ready',
    generatedAt: '2026-10-18T04:00:02.000Z',
    engineStatus: { pi: { status: 'ready' }, codex: { status: 'disabled' } },
  });
  const f = panelFixture(loading, { connected: true, fetchLedgers: [loading, ready] });
  f.context.PiUsagePanel.render(f.panel, {}, { enabled: () => true });
  assert.match(f.panel.innerHTML, /Pi 快照生成中/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal([...f.timers.values()].filter(timer => timer.delay === 10000).length, 1);

  const [timerId, timer] = [...f.timers.entries()].find(([, item]) => item.delay === 10000);
  f.timers.delete(timerId);
  await timer.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(f.panel.innerHTML, /data-usage-engine-status/);
  assert.equal([...f.timers.values()].filter(item => item.delay === 10000).length, 0);
  f.context.PiUsagePanel.dispose(f.panel);
});

test('disposing a loading panel clears its per-panel poll timer', async () => {
  const loading = ledger([], {
    engineStatus: { pi: { status: 'loading' }, codex: { status: 'disabled' } },
  });
  const f = panelFixture(loading, { connected: true });
  f.context.PiUsagePanel.render(f.panel, {}, { enabled: () => true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal([...f.timers.values()].filter(timer => timer.delay === 10000).length, 1);
  f.context.PiUsagePanel.dispose(f.panel);
  assert.equal([...f.timers.values()].filter(timer => timer.delay === 10000).length, 0);
});

test('Pi background refresh is visible and updates the existing snapshot', async () => {
  const loading = ledger([bucket({ inputTokens: 10 })], {
    engineStatus: { pi: { status: 'loading', message: '正在后台更新 Pi Agent 用量' }, codex: { status: 'ready' } },
  });
  const ready = ledger([bucket({ inputTokens: 20 })], {
    snapshotId: 'pi-refresh-ready', generatedAt: '2026-10-18T04:00:02.000Z',
    engineStatus: { pi: { status: 'ready' }, codex: { status: 'ready' } },
  });
  const f = panelFixture(loading, { connected: true, fetchLedgers: [loading, ready] });
  f.context.PiUsagePanel.render(f.panel, {}, { enabled: () => true });
  assert.match(f.panel.innerHTML, /正在后台更新 Pi Agent 用量/);
  await new Promise(resolve => setImmediate(resolve));
  const [id, timer] = [...f.timers.entries()].find(([, item]) => item.delay === 10000);
  f.timers.delete(id);
  await timer.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.panel.dataset.totalTokens, 20);
  assert.doesNotMatch(f.panel.innerHTML, /正在后台更新 Pi Agent 用量/);
  f.context.PiUsagePanel.dispose(f.panel);
});

test('a successful background prefetch recovers an open panel after an earlier failure', async () => {
  const ready = ledger([bucket({ inputTokens: 42 })], {
    snapshotId: 'recovered', engineStatus: { pi: { status: 'ready' }, codex: { status: 'ready' } },
  });
  const f = panelFixture(null, { connected: true });
  let calls = 0;
  f.context.fetch = async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 503, headers: { get: () => null }, text: async () => '{}' };
    return { ok: true, headers: { get: () => null }, text: async () => JSON.stringify(ready) };
  };
  f.context.PiUsagePanel.render(f.panel, {}, { enabled: () => true });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(f.panel.innerHTML, /用量统计面板渲染遇到异常/);
  await f.context.PiUsagePanel.prefetch();
  assert.equal(f.panel.dataset.usageSnapshot, 'recovered');
  assert.equal(f.panel.dataset.totalTokens, 42);
  assert.doesNotMatch(f.panel.innerHTML, /用量统计面板渲染遇到异常/);
  f.context.PiUsagePanel.dispose(f.panel);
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
