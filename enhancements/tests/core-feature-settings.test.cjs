'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const prepaint = require('../pi-web-settings-prepaint.cjs');

const source = fs.readFileSync(path.join(__dirname, '../modules/02-plugin-registry-and-settings-schema.js'), 'utf8');
const registry = source.slice(0, source.indexOf('  function onPluginStateChanged('));
const metadata = prepaint.extractEnhancementMetadata(source);

function setup(saved) {
  const data = new Map(Object.entries(saved));
  const localStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
  const sandbox = {
    window: {},
    localStorage,
    Map, Set, Object, JSON, Number, String, Boolean,
    syncEnhancementPanelControls() {},
    onPluginStateChanged() {},
  };
  const runtime = vm.runInNewContext(
    `(()=>{${registry}\nreturn {ENHANCEMENT_PLUGINS,ENHANCEMENT_MODULES,getEnhancementConfig,getModuleState,isPluginEnabled,setPluginEnabled,setModuleEnabled,getPluginSetting,toggleModuleFromPanel};})()`,
    sandbox,
  );
  return { runtime, data, fast: prepaint.createFastPluginReader((key) => localStorage.getItem(key), metadata) };
}

test('reading stored settings preserves unknown keys and custom settings while fast prepaint matches runtime', () => {
  const old = {
    modules: { 'background-attention': { enabled: false } },
    features: { 'session-attention-desktop': { enabled: false }, 'turn-number-indicator': { enabled: true } },
    settings: { 'minimap-full-nav': { initialTurns: 12, stepTurns: 7 } },
    unknown: { preserved: true },
  };
  const { runtime, data, fast } = setup({ 'pi-enh-settings-v1': JSON.stringify(old) });
  assert.ok(runtime.ENHANCEMENT_PLUGINS.length >= 70);
  assert.equal(runtime.isPluginEnabled('session-attention-desktop'), false);
  assert.equal(fast('session-attention-desktop'), false);
  assert.equal(runtime.isPluginEnabled('turn-number-indicator'), true);
  assert.equal(fast('turn-number-indicator'), true);
  assert.equal(runtime.getPluginSetting('minimap-full-nav', 'initialTurns'), 12);
  assert.equal(runtime.getPluginSetting('minimap-full-nav', 'stepTurns'), 7);
  assert.equal(data.get('pi-enh-settings-v1'), JSON.stringify(old), 'reading does not rewrite existing preferences');
});

test('module and feature toggles stay consistent across runtime, prepaint reader, and getModuleState', () => {
  const { runtime, fast } = setup({});
  assert.ok(runtime.ENHANCEMENT_MODULES.some((m) => m.id === 'conversation-navigation'));
  const navBefore = runtime.getModuleState('conversation-navigation');
  assert.ok(navBefore && navBefore.total > 0);

  runtime.setPluginEnabled('session-attention-desktop', true);
  assert.equal(runtime.isPluginEnabled('session-attention-desktop'), true);
  assert.equal(fast('session-attention-desktop'), true);

  runtime.setModuleEnabled('background-attention', false);
  assert.equal(runtime.isPluginEnabled('session-attention-desktop'), false);
  assert.equal(fast('session-attention-desktop'), false);
  assert.equal(runtime.getModuleState('background-attention').state, 'off');

  runtime.toggleModuleFromPanel('background-attention');
  assert.equal(runtime.isPluginEnabled('session-attention-desktop'), true);
  assert.equal(fast('session-attention-desktop'), true);
});
