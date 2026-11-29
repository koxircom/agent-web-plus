'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '../..');
const mod07Path = path.join(repoRoot, 'enhancements/modules/07-kernel-scheduler-and-observers.js');
const mod06Path = path.join(repoRoot, 'enhancements/modules/06-chat-view-and-tool-cards.js');
const mod07Source = fs.readFileSync(mod07Path, 'utf8');
const mod06Source = fs.readFileSync(mod06Path, 'utf8');

function extractSnippet(source, startNeedle, endNeedle) {
  const s = source.indexOf(startNeedle);
  assert.ok(s >= 0, `Missing start marker: ${startNeedle}`);
  const e = source.indexOf(endNeedle, s);
  assert.ok(e >= 0, `Missing end marker: ${endNeedle}`);
  return source.slice(s, e + endNeedle.length);
}

function makeDomNode({ tag = 'DIV', attrs = {}, parent = null, style = {}, classes = [] } = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const classSet = new Set(classes);
  const children = [];
  const node = {
    nodeType: 1,
    tagName: tag,
    nodeName: tag,
    parentElement: parent,
    parentNode: parent,
    children,
    childNodes: children,
    style: { ...style },
    get className() { return [...classSet].join(' '); },
    classList: { contains: (c) => classSet.has(c) },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    hasAttribute(k) { return attrMap.has(k); },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    closest(selector) {
      const parts = String(selector).split(',').map((p) => p.trim()).filter(Boolean);
      let cur = node;
      while (cur) {
        if (cur.nodeType === 1 && parts.some((sel) => matchesSingleSelector(cur, sel))) {
          return cur;
        }
        cur = cur.parentElement || null;
      }
      return null;
    },
    matches(selector) {
      return String(selector).split(',').map((p) => p.trim()).some((sel) => matchesSingleSelector(node, sel));
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  if (parent) parent.children.push(node);
  return node;
}

function matchesSingleSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  const attrOnly = sel.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
  if (attrOnly) {
    const [, key, val] = attrOnly;
    if (!el.hasAttribute(key)) return false;
    return val === undefined ? true : el.getAttribute(key) === val;
  }
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  const clsAttr = sel.match(/^([a-z0-9-]+)?\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/i);
  if (clsAttr) {
    const [, tag, key, val] = clsAttr;
    if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    if (!el.hasAttribute(key)) return false;
    return val === undefined ? true : el.getAttribute(key) === val;
  }
  if (sel === 'textarea.chat-input-textarea') {
    return el.tagName === 'TEXTAREA' && el.classList.contains('chat-input-textarea');
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

function loadObserverClassifierHelpers() {
  const classifierPart = extractSnippet(
    mod07Source,
    '  const NATIVE_REACT_HARD_IGNORE_SELECTOR =',
    '  function getMutationSyncScope(mutations) {\n    return classifyChatMutations(mutations).scope;\n  }'
  );
  const sidebarStart = mod07Source.indexOf('  function hasRelevantSidebarStructureChange(mutations) {');
  assert.ok(sidebarStart >= 0, 'Missing hasRelevantSidebarStructureChange');
  const sidebarEnd = mod07Source.indexOf('\n  function ', sidebarStart + 10);
  const sidebarPart = mod07Source.slice(sidebarStart, sidebarEnd);

  const ctx = {
    window: {},
    document: {},
    Date,
    Set,
    Array,
    Number,
    String,
    Boolean,
    getChatContentContainer: () => null,
    isChatSessionRunning: () => false,
    wasRunning: false,
    STREAMING_DOM_SIGNAL_SELECTOR: '[data-streaming="true"]',
    STREAMING_MICRO_TAGS: new Set(['SPAN', 'P', 'DIV', 'STRONG', 'EM', 'CODE', 'PRE']),
    STREAMING_BURST_WINDOW_MS: 350,
    STREAMING_BURST_THRESHOLD: 4,
    STREAMING_BURST_HOLD_MS: 150,
    streamingBurstTimestamps: [],
    streamingBurstUntil: 0,
    getComputedStyle: (el) => ({
      position: el?.style?.position || 'static',
      zIndex: el?.style?.zIndex ?? 'auto',
    }),
  };
  ctx.window = ctx;
  vm.runInNewContext(`
    ${classifierPart}
    ${sidebarPart}
    this.__exports = {
      isHardIgnoredNativeReactElement,
      isHardIgnoredNativeReactMutation,
      classifyChatMutations,
      getMutationSyncScope,
      hasRelevantSidebarStructureChange,
      isInteractiveOrUrgentMutation,
    };
  `, ctx);
  return ctx.__exports;
}

test('MutationObserver classifiers hard-ignore React SwarmPanel, CheckpointModal, DurableBanner, native-owner, and composer slash overlays', () => {
  const helpers = loadObserverClassifierHelpers();

  const containers = [
    makeDomNode({ attrs: { 'data-swarm-panel': 'true' } }),
    makeDomNode({ attrs: { 'data-checkpoint-modal': 'true' } }),
    makeDomNode({ attrs: { 'data-checkpoint-modal-backdrop': 'true' } }),
    makeDomNode({ attrs: { 'data-durable-status-banner': 'true', 'data-durable-banner-kind': 'error' } }),
    makeDomNode({ attrs: { 'data-durable-banner': 'true' } }),
    makeDomNode({ attrs: { 'data-native-owner': 'true' } }),
    makeDomNode({ attrs: { 'data-minimap-native-owner': 'true' } }),
    makeDomNode({ attrs: { 'data-slash-menu': 'true' } }),
  ];

  for (const container of containers) {
    const child = makeDomNode({ tag: 'BUTTON', parent: container });
    assert.equal(helpers.isHardIgnoredNativeReactElement(container), true);
    assert.equal(helpers.isHardIgnoredNativeReactElement(child), true);
    const mutation = { type: 'childList', target: container, addedNodes: [child], removedNodes: [] };
    assert.equal(helpers.isHardIgnoredNativeReactMutation(mutation), true);
    assert.equal(helpers.getMutationSyncScope([mutation]), 'none');
    assert.equal(helpers.hasRelevantSidebarStructureChange([mutation]), false);
    assert.equal(helpers.isInteractiveOrUrgentMutation(mutation), false);
  }

  // Inline-styled floating slash menu inside ChatInput native composer layout (zIndex: 120, position: absolute)
  const composerLayout = makeDomNode({ attrs: { 'data-pi-native-composer-layout': 'true' } });
  const floatingSlashOverlay = makeDomNode({
    parent: composerLayout,
    style: { position: 'absolute', zIndex: '120' },
  });
  const slashOption = makeDomNode({ tag: 'BUTTON', parent: floatingSlashOverlay });
  assert.equal(helpers.isHardIgnoredNativeReactElement(floatingSlashOverlay), true);
  assert.equal(helpers.isHardIgnoredNativeReactElement(slashOption), true);
  const slashMutation = { type: 'childList', target: floatingSlashOverlay, addedNodes: [slashOption], removedNodes: [] };
  assert.equal(helpers.getMutationSyncScope([slashMutation]), 'none');
  assert.equal(helpers.isInteractiveOrUrgentMutation(slashMutation), false);

  // Regular chat message element must NOT be ignored
  const regularMsg = makeDomNode({ attrs: { 'data-message-role': 'assistant' } });
  assert.equal(helpers.isHardIgnoredNativeReactElement(regularMsg), false);
  const chatMutation = { type: 'childList', target: regularMsg, addedNodes: [makeDomNode()], removedNodes: [] };
  assert.equal(helpers.getMutationSyncScope([chatMutation]), 'chat-text');
  const userMutation = { type: 'childList', target: makeDomNode({ attrs: { 'data-message-role': 'user' } }), addedNodes: [makeDomNode()], removedNodes: [] };
  assert.equal(helpers.getMutationSyncScope([userMutation]), 'full');
});

test('runAllSyncOperations skips sync steps when scope is inside any React hard-ignored container', () => {
  const helpers = loadObserverClassifierHelpers();
  const fnSlice = extractSnippet(
    mod06Source,
    '  function isSyncTargetHardIgnored(el) {',
    '        executeSyncStep(step.fn);\n      }\n    });\n  }'
  );

  let stepCalls = 0;
  const ctx = {
    isDisposed: false,
    performance: { now: () => 1000 },
    document: {},
    isHardIgnoredNativeReactElement: helpers.isHardIgnoredNativeReactElement,
    withMutationGuard: (fn) => fn(),
    lastFullDomSyncTime: 0,
    executeSyncStep: (fn) => { stepCalls++; fn(); },
    ALL_SYNC_STEPS: [
      { fn: () => {}, scope: 'full' },
      { fn: () => {}, scope: 'chat-text' },
    ],
  };

  vm.runInNewContext(`
    ${fnSlice}
    this.runAllSyncOperations = runAllSyncOperations;
    this.isSyncTargetHardIgnored = isSyncTargetHardIgnored;
  `, ctx);

  for (const attr of ['data-swarm-panel', 'data-checkpoint-modal', 'data-durable-status-banner', 'data-durable-banner', 'data-native-owner']) {
    const node = makeDomNode({ attrs: { [attr]: 'true' } });
    assert.equal(ctx.isSyncTargetHardIgnored(node), true);
    ctx.runAllSyncOperations({ target: node, scope: 'full' });
    assert.equal(stepCalls, 0, `runAllSyncOperations must not execute sync steps on ${attr}`);
  }

  const normalRoot = makeDomNode({ attrs: { id: 'chat-message-list' } });
  ctx.runAllSyncOperations({ target: normalRoot, scope: 'full' });
  assert.equal(stepCalls, 2);
});
