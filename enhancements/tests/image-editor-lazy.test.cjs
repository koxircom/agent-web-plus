'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { createJiti } = require('jiti');
const jiti = createJiti(__filename, { tsconfigPaths: true });
const { createComposerWorkflowController } = jiti(path.join(__dirname, '../../lib/native-composer-workflow-engine.ts'));

const source = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/composer-and-chat.ts'), 'utf8');
assert.match(source, /const openComposerImageZoomModal = \([^)]*\) =>\s*getComposerWfCtrl\(\)\?\.openComposerImageZoomModal\?\./);
assert.match(source, /ctx\.fn\.closeComposerImageZoomModal = \(\) => getComposerWfCtrl\(\)\?\.closeComposerImageZoomModal\?\./);

function harness() {
  const pending = [], opened = [], errors = [], listeners = new Set();
  let disposed = false;
  const factory = { create(deps) { return (...args) => { deps.closeComposerImageZoomModal(); opened.push(args); }; } };
  const ctrl = createComposerWorkflowController({
    window: { __PI_OPTIONAL_LOADED_ASSETS__: new Map(), __PI_ENH_LOAD_OPTIONAL__: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) },
    document: { addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn), body: { style: {} } },
    isDisposed: () => disposed,
    isPluginEnabled: () => true,
    showToast: (value) => errors.push(value),
    readNativeComposerDraft() {},
    findComposerTextarea() { return null; },
    isMobileEnvironment() { return false; },
    closeEnhancementsModal() {},
    getEffectiveComposerSessionId() { return null; },
    getCurrentProjectStatusKey() { return null; },
    getComposerModesStateMap() { return new Map(); },
    getNativeComposerModeStore() { return null; },
    setPendingNewComposerMode() {},
    syncComposerModes() {},
    syncComposerGoalBar() {},
    parseExtensionStatus() { return null; },
    closeComposerAddMenu() {},
    restoreComposerModesBottomStatus() {},
    removeComposerGoalBar() {},
    dispatchComposerModeChange() {},
    isComposerAttachmentImage: () => false,
    replaceComposerImageState() { return false; },
    appendComposerImageState() { return false; },
    parseHistoryImageDataUrl() { return null; },
    readBlobAsDataUrl: async () => '',
    isNativeImagePreviewTrigger: () => false,
    unwrapNativeImagePreviewTarget: (el) => el,
    historyImageFastPathMaxBytes: 1,
    historyImageMaxBytes: 2,
  });
  const win = {
    __PI_OPTIONAL_LOADED_ASSETS__: new Map(),
    __PI_ENH_LOAD_OPTIONAL__: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  };
  // Rebind same shared window reference via separate helper
  const sharedCtrl = createComposerWorkflowController({
    window: win,
    document: { addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn), body: { style: {} } },
    isDisposed: () => disposed,
    isPluginEnabled: () => true,
    showToast: (value) => errors.push(value),
    readNativeComposerDraft() {},
    findComposerTextarea() { return null; },
    isMobileEnvironment() { return false; },
    closeEnhancementsModal() {},
    getEffectiveComposerSessionId() { return null; },
    getCurrentProjectStatusKey() { return null; },
    getComposerModesStateMap() { return new Map(); },
    getNativeComposerModeStore() { return null; },
    setPendingNewComposerMode() {},
    syncComposerModes() {},
    syncComposerGoalBar() {},
    parseExtensionStatus() { return null; },
    closeComposerAddMenu() {},
    restoreComposerModesBottomStatus() {},
    removeComposerGoalBar() {},
    dispatchComposerModeChange() {},
    isComposerAttachmentImage: () => false,
    replaceComposerImageState() { return false; },
    appendComposerImageState() { return false; },
    parseHistoryImageDataUrl() { return null; },
    readBlobAsDataUrl: async () => '',
    isNativeImagePreviewTrigger: () => false,
    unwrapNativeImagePreviewTarget: (el) => el,
    historyImageFastPathMaxBytes: 1,
    historyImageMaxBytes: 2,
  });
  void ctrl;
  return {
    window: win,
    pending,
    opened,
    errors,
    listeners,
    factory,
    api: {
      open: sharedCtrl.openComposerImageZoomModal,
      close: sharedCtrl.closeComposerImageZoomModal,
      dispose() { disposed = true; sharedCtrl.closeComposerImageZoomModal(); },
    },
  };
}

async function settle() { await new Promise((resolve) => setImmediate(resolve)); }

test('cancelled, disposed and superseded image loads cannot reopen a dialog; warm actions stay synchronous', async () => {
  const h = harness();
  h.api.open('one');
  h.api.close();
  h.pending.shift().resolve(h.factory);
  await settle();
  assert.equal(h.opened.length, 0);
  assert.equal(h.listeners.size, 0);

  h.api.open('older');
  h.api.open('newer');
  h.pending.shift().resolve(h.factory);
  h.window.__PI_OPTIONAL_LOADED_ASSETS__.set('image-editor', { value: h.factory });
  h.pending.shift().resolve(h.factory);
  await settle();
  assert.equal(h.opened.length, 1);
  assert.equal(h.opened[0][0], 'newer');

  h.api.open('warm');
  assert.equal(h.opened.length, 2);
  assert.equal(h.pending.length, 0);

  const d = harness();
  d.api.open('disposed');
  d.api.dispose();
  d.pending.shift().resolve(d.factory);
  await settle();
  assert.equal(d.opened.length, 0);
  assert.equal(d.listeners.size, 0);
});

test('loading failures preserve the action for retry and clean temporary Escape listeners', async () => {
  const h = harness();
  h.api.open('retry');
  h.pending.shift().reject(new Error('network'));
  await settle();
  assert.equal(h.errors.length, 1);
  assert.equal(h.listeners.size, 0);
  h.api.open('retry');
  h.pending.shift().resolve(h.factory);
  await settle();
  assert.equal(h.opened.length, 1);
});

test('Escape cancels a pending image action without reaching composer stop, and IME Escape is untouched', async () => {
  const h = harness();
  h.api.open('escape');
  let prevented = 0, stopped = 0;
  const cancel = [...h.listeners][0];
  cancel({ key: 'Escape', isComposing: true, preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  assert.equal(prevented, 0);
  cancel({ key: 'Escape', isComposing: false, preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  assert.equal(prevented, 1);
  assert.equal(stopped, 1);
  h.pending.shift().resolve(h.factory);
  await settle();
  assert.equal(h.opened.length, 0);
  assert.equal(h.listeners.size, 0);
});
