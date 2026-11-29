'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const source = fs.readFileSync(path.join(__dirname, '../modules/08-settings-panels-and-lifecycle.js'), 'utf8');
const start = source.indexOf('function renderUsagePanel(panel, nav) {');
const end = source.indexOf('\nfunction openUsageDashboard()', start);
assert.ok(start >= 0 && end > start, 'renderUsagePanel must exist in module 08');
const renderFnCode = source.slice(start, end) + '\nthis.renderUsagePanel = renderUsagePanel;';

function makeEl() {
  return {
    style: {},
    className: '',
    textContent: '',
    children: [],
    setAttribute() {},
    addEventListener() {},
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
    closest() { return null; },
  };
}

test('deferred usage render completes for visible and hidden hosts, skips disposed hosts, and forwards enabled state', async () => {
  let resolveLoader;
  const rendered = [];
  const disposed = [];
  let pluginEnabled = true;
  const ctx = {
    Promise,
    console: { error() {} },
    knownSessionsMap: new Map(),
    isPluginEnabled: () => pluginEnabled,
    showToast() {},
    document: { createElement: makeEl, querySelector: () => null },
    window: {
      __PI_ENH_LOAD_OPTIONAL__: () => new Promise((resolve) => { resolveLoader = resolve; }),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(renderFnCode, ctx);

  // 1. Hidden connected host still completes deferred render
  const hiddenPanel = Object.assign(makeEl(), { isConnected: true, hidden: true });
  const cleanupHidden = ctx.renderUsagePanel(hiddenPanel, {});
  await Promise.resolve();
  resolveLoader({
    render(panel, _nav, opts) { rendered.push({ panel, enabled: opts.enabled() }); },
    dispose(panel) { disposed.push(panel); },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].panel, hiddenPanel);
  assert.equal(rendered[0].enabled, true);
  cleanupHidden();
  assert.deepEqual(disposed, [hiddenPanel]);

  // 2. Disposed host ignores late async loader completion
  const stalePanel = Object.assign(makeEl(), { isConnected: true });
  const cleanupStale = ctx.renderUsagePanel(stalePanel, {});
  await Promise.resolve();
  cleanupStale();
  resolveLoader({
    render(panel) { rendered.push({ panel }); },
    dispose() {},
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(rendered.length, 1, 'disposed host must not render after cleanup');

  // 3. Disabled plugin reports enabled() === false
  pluginEnabled = false;
  const disabledPanel = Object.assign(makeEl(), { isConnected: true });
  ctx.renderUsagePanel(disabledPanel, {});
  await Promise.resolve();
  resolveLoader({
    render(panel, _nav, opts) { rendered.push({ panel, enabled: opts.enabled() }); },
    dispose() {},
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(rendered.at(-1).enabled, false);
});
