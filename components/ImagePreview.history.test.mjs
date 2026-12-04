import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import {
  createImagePreviewController,
  unwrapNativeImagePreviewTarget,
} from '../lib/native-composer-workflow-engine.ts';

function extract(path, predicate) {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JS);
  let result; function walk(node) { if (predicate(node)) result = node.getText(file); ts.forEachChild(node, walk); } walk(file);
  assert.ok(result, `missing function in ${path}`); return result;
}
function compile(text, scope) {
  const js = ts.transpileModule(`(${text})`, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return new Function(...Object.keys(scope), `return ${js}`)(...Object.values(scope));
}
const clickCode = extract('./ImagePreview.tsx', n => ts.isVariableDeclaration(n) && n.name.getText()==='handleClick' && n.initializer)?.replace(/^handleClick\s*=\s*/, '');

test('non-message-provider activation retains legacy compatibility and disabled fallback', () => {
  let enabled = true, opens = 0, fallback = 0, received;
  const image = { closest: (sel) => (sel.includes('data-message-role') ? {} : null) };
  const gallery = { items: [{ src: 'first', alt: 'one' }, { src: 'second', alt: 'two' }], initialIndex: 1 };
  const previewCtrl = createImagePreviewController({
    isPluginEnabled: () => enabled,
    announceImageDblClickPreviewPreference: () => {},
    isNativeImagePreviewTrigger: () => false,
    unwrapNativeImagePreviewTarget: (x) => x,
    isEligibleDblClickImage: (x) => x === image,
    collectGalleryImages: () => gallery,
    openComposerImageZoomModal: (...args) => { opens++; received = args; },
    closeComposerImageZoomModal: () => {},
    getActiveZoomDialog: () => null,
  });
  const trigger = { closest: () => ({}), querySelector: () => image };
  const click = compile(clickCode, {
    setFailed: () => {},
    window: { __PI_ENH_OPEN_HISTORY_IMAGE__: previewCtrl.openNativeHistoryImage },
    triggerRef: { current: trigger },
    isNativeOwner: false,
    historyContext: undefined,
    isEnhancementPluginEnabled: () => enabled,
    setMode: () => {},
    setOpen: () => fallback++,
    src: 'second',
    alt: 'two',
    editContext: null,
    onEditSave: null,
    galleryContext: null,
  });
  click(); assert.equal(opens, 1); assert.equal(fallback, 0);
  assert.equal(received[0], 'second'); assert.equal(received[3], gallery);
  assert.deepEqual(received[4], { autoEdit: false, allowAddToConversation: true, dblClickPreview: true });
  enabled = false; click(); assert.equal(opens, 1); assert.equal(fallback, 1);
});

test('legacy capture yields native message images and preserves other image handling', () => {
  let prevented = 0, opened = 0;
  const button = { getAttribute: () => 'true' };
  const image = {
    closest: (sel) => {
      if (sel === 'button') return button;
      if (sel.includes('data-message-role')) return {};
      return null;
    },
  };
  const previewCtrl = createImagePreviewController({
    isPluginEnabled: () => true,
    announceImageDblClickPreviewPreference: () => {},
    isNativeImagePreviewTrigger: () => true,
    unwrapNativeImagePreviewTarget: () => image,
    isEligibleDblClickImage: () => true,
    collectGalleryImages: () => ({ items: [{ src: 'one', alt: 'one' }], initialIndex: 0 }),
    openComposerImageZoomModal: () => opened++,
    closeComposerImageZoomModal: () => {},
    getActiveZoomDialog: () => null,
  });
  previewCtrl.handleImageClick({ target: image, preventDefault: () => prevented++, stopPropagation: () => prevented++ });
  assert.equal(prevented, 0); assert.equal(opened, 0);
  button.getAttribute = () => null;
  previewCtrl.handleImageClick({ target: image, preventDefault: () => prevented++, stopPropagation: () => prevented++ });
  assert.equal(prevented, 2); assert.equal(opened, 1);
});

test('legacy image hover synchronization yields to native history and still handles legacy images', () => {
  function image(native) {
    const attrs = new Map(native ? [['title', '原生标题']] : []);
    const classes = new Set(native ? ['pi-enh-dblclick-zoomable'] : []);
    return {
      attrs, classes,
      classList: { add: x => classes.add(x), remove: x => classes.delete(x) },
      closest(selector) {
        if (selector.includes('data-pi-native-history-image')) return native ? {} : null;
        if (selector.includes('data-message-role')) return {};
        return null;
      },
      hasAttribute: k => attrs.has(k),
      getAttribute: k => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: k => attrs.delete(k),
    };
  }
  const native = image(true), legacy = image(false);
  const doc = { querySelectorAll: () => [native, legacy] };
  const previewCtrl = createImagePreviewController({
    doc,
    isPluginEnabled: () => true,
    announceImageDblClickPreviewPreference: () => {},
    isNativeImagePreviewTrigger: () => false,
    unwrapNativeImagePreviewTarget: (x) => unwrapNativeImagePreviewTarget(x),
    isEligibleDblClickImage: () => true,
    collectGalleryImages: () => ({ items: [], initialIndex: 0 }),
    openComposerImageZoomModal: () => {},
    closeComposerImageZoomModal: () => {},
    getActiveZoomDialog: () => null,
  });
  previewCtrl.syncImageDblClickPreview();
  assert.equal(native.attrs.get('title'), '原生标题');
  assert.equal(legacy.attrs.get('title'), '单击全屏预览');
  previewCtrl.handleImageMouseOver({ target: native });
  assert.equal(native.attrs.get('title'), '原生标题');
  previewCtrl.removeImageDblClickPreview();
  assert.equal(native.classes.has('pi-enh-dblclick-zoomable'), true);
  assert.equal(native.attrs.get('title'), '原生标题');
  assert.equal(legacy.classes.has('pi-enh-dblclick-zoomable'), false);
  assert.equal(legacy.attrs.has('title'), false);
});
