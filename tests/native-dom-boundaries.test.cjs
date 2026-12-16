const { test } = require('node:test');
const assert = require('node:assert/strict');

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


