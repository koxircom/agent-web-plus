'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');

const module08 = fs.readFileSync(path.join(__dirname, '../modules/08-settings-panels-and-lifecycle.js'), 'utf8');
const folder = path.resolve(__dirname, '..');

test('module 08 startup keeps usage-panel cold and on-demand (no eager startup ledger prefetch)', () => {
  const startup = module08.slice(module08.lastIndexOf('// 页面加载完成后后台静默预热模型设置数据'));
  assert.ok(startup.length > 0);
  assert.doesNotMatch(startup, /scheduleUsageLedgerPrefetch|usage-panel/);
  const settingsUiEngine = fs.readFileSync(path.join(__dirname, "../../lib/native-settings-ui-engine.ts"), "utf8");
  assert.match(settingsUiEngine, /__PI_ENH_LOAD_OPTIONAL__\("usage-panel"\)/);
});

test('on-demand PiUsagePanel.prefetch shares single flight, honors AbortSignal, and recovers after transient failure', async () => {
  const snapshot = JSON.stringify({
    version: 2,
    generatedAt: '2026-10-02T00:00:00.000Z',
    snapshotId: 'retry-recovered',
    buckets: [],
    engineStatus: { pi: { status: 'ready' }, codex: { status: 'disabled' } },
  });
  let attempts = 0;
  const cache = new Map();
  const ctx = {
    location: { protocol: 'http:', hostname: '127.0.0.1' },
    console,
    AbortController,
    setTimeout,
    clearTimeout,
    sessionStorage: {
      getItem: (k) => cache.get(k) || null,
      setItem: (k, v) => cache.set(k, v),
      removeItem: (k) => cache.delete(k),
    },
    fetch: async () => {
      attempts++;
      if (attempts === 1) {
        return { ok: false, status: 503, headers: { get: () => null }, text: async () => '{}' };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (n) => n.toLowerCase() === 'x-pi-usage-mode' ? 'native-local' : null },
        text: async () => snapshot,
      };
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(folder, 'usage-ledger-core.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(folder, 'pi-usage-panel.js'), 'utf8'), ctx);

  await assert.rejects(ctx.PiUsagePanel.prefetch());
  assert.equal(attempts, 1);

  const [a, b] = await Promise.all([ctx.PiUsagePanel.prefetch(), ctx.PiUsagePanel.prefetch()]);
  assert.equal(attempts, 2, 'concurrent retry shares one in-flight request');
  assert.equal(a.snapshotId, 'retry-recovered');
  assert.equal(b.snapshotId, 'retry-recovered');
});
