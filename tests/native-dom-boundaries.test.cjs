const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createJiti } = require('jiti');
const jiti = createJiti(__filename, { tsconfigPaths: true });
const {
  syncComposerImageZoomWith,
  handleComposerImageMouseOverWith,
  hideQuickActionAnalysisCardsInDoc,
} = jiti('../lib/enhancements-runtime/composer-and-chat.ts');

test('compaction synchronizer skips native cards and still handles plugin disable', async () => {
  const { syncCompactionCards } = await import('../lib/native-chat-view-engine.ts');
  let enabled = true, removed = 0;
  const native = { textContent: 'compaction', closest: () => ({}), get parentElement() { throw Error('native card scanned'); } };
  const deps = { doc: { querySelectorAll: () => [native] }, syncCompactionActiveState() {}, isPluginEnabled: () => enabled, removeCompactionEnhancements: () => removed++ };
  syncCompactionCards(deps);
  enabled = false;
  syncCompactionCards(deps);
  assert.equal(removed, 1);
});

test('composer image synchronizer marks only legacy images', () => {
  const make = (native) => ({
    closest: () => (native ? {} : null),
    classes: [],
    attributes: {},
    classList: { add(x) { this.owner.classes.push(x); } },
    hasAttribute() { return false; },
    setAttribute(k, v) { this.attributes[k] = v; },
  });
  const a = make(true), b = make(false);
  a.classList.owner = a;
  b.classList.owner = b;
  syncComposerImageZoomWith({
    isPluginEnabled: () => true,
    findComposerTextarea: () => ({}),
    findComposerImageContainer: () => ({ querySelectorAll: () => [a, b] }),
    isComposerAttachmentImage: () => true,
  });
  assert.deepEqual(a.classes, []);
  assert.deepEqual(a.attributes, {});
  assert.deepEqual(b.classes, ['pi-enh-composer-zoomable-img']);
  assert.equal(b.attributes.title, '点击放大预览');
});

test('legacy mouseover handler does not mutate native image owners', () => {
  const make = (native) => {
    const button = { getAttribute: () => (native ? 'true' : null) };
    const image = { classes: [], attributes: {}, closest: () => button, classList: { add(x) { this.owner.classes.push(x); } }, hasAttribute() { return false; }, setAttribute(k, v) { this.attributes[k] = v; } };
    image.classList.owner = image;
    return image;
  };
  const a = make(true), b = make(false);
  const deps = { isPluginEnabled: () => true, isNativeImagePreviewTrigger: () => true, unwrapNativeImagePreviewTarget: (x) => x, isComposerAttachmentImage: () => true };
  handleComposerImageMouseOverWith({ target: a }, deps);
  handleComposerImageMouseOverWith({ target: b }, deps);
  assert.deepEqual(a.classes, []);
  assert.deepEqual(a.attributes, {});
  assert.deepEqual(b.classes, ['pi-enh-composer-zoomable-img']);
});

test('compaction and image preferences publish native change events on both toggle paths', async () => {
  const { runPluginStateChanged } = await import('../lib/native-sidebar-metadata-engine.ts');
  const prevWin = globalThis.window;
  for (const [id, event] of [['compaction-auto-collapse', 'pi:compaction-preferences-change'], ['composer-image-zoom', 'pi:composer-image-zoom-preferences-change']]) {
    const events = [], noop = () => {};
    globalThis.window = { dispatchEvent: (e) => events.push(e.type) };
    try {
      const deps = { isPluginEnabled: () => true, syncCompactionActiveState: noop, syncCompactionCards: noop, removeCompactionEnhancements: noop, syncComposerImageZoom: noop, removeComposerImageZoom: noop };
      runPluginStateChanged(id, false, deps);
      runPluginStateChanged(id, true, deps);
      assert.deepEqual(events, [event, event]);
    } finally {
      globalThis.window = prevWin;
    }
  }
});

test('quick action legacy scan skips native message column and still hides legacy card', () => {
  const a = { style: { display: '' } }, b = { style: { display: '' } };
  const make = (native, card) => ({ textContent: 'pi-quick-action-analysis', closest: (s) => (s === '[data-pi-native-message-column]' ? (native ? {} : null) : card) });
  hideQuickActionAnalysisCardsInDoc({ querySelectorAll: () => [make(true, a), make(false, b)] });
  assert.equal(a.style.display, '');
  assert.equal(b.style.display, 'none');
});
