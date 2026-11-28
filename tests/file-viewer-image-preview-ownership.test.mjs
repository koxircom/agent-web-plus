import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const modulePath = new URL("../enhancements/modules/05-composer-and-input-workflow.js", import.meta.url);
const moduleSource = await readFile(modulePath, "utf8");
const sourceFile = ts.createSourceFile(modulePath.pathname, moduleSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

function extractFunction(name) {
  let result = "";
  function walk(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) result = node.getText(sourceFile);
    ts.forEachChild(node, walk);
  }
  walk(sourceFile);
  assert.ok(result, `missing ${name}`);
  return result;
}

function compile(text, scope) {
  const js = ts.transpileModule(`(${text})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(scope), `return ${js}`)(...Object.values(scope));
}

const nativeFileTarget = compile(extractFunction("isNativeFilePanelImagePreviewTarget"), {});

function makeImage(nativeOwned) {
  const button = {
    getAttribute: (name) => name === "data-pi-native-file-image-preview" && nativeOwned ? "true" : null,
    closest: (selector) => selector === 'button[data-pi-native-file-image-preview="true"]' && nativeOwned ? button : null,
  };
  const image = {
    closest: (selector) => selector === 'button[data-pi-native-file-image-preview="true"]' && nativeOwned ? button : null,
    classList: { added: 0, removed: 0, add() { this.added++; }, remove() { this.removed++; } },
    getAttribute: () => null,
    setAttribute() { this.titleSet = true; },
    removeAttribute() { this.titleRemoved = true; },
    hasAttribute: () => false,
    currentSrc: "https://fixture.invalid/image.png",
    src: "https://fixture.invalid/image.png",
    alt: "fixture image",
    tagName: "IMG",
  };
  return { button, image };
}

test("legacy document image handlers yield to the React FileViewer owner", () => {
  const { image } = makeImage(true);
  let opened = 0;
  let prevented = 0;
  const shared = {
    isPluginEnabled: () => true,
    isNativeFilePanelImagePreviewTarget: nativeFileTarget,
    isNativeImagePreviewTrigger: () => true,
    unwrapNativeImagePreviewTarget: () => image,
    isEligibleDblClickImage: () => true,
    isHistoryMessageImageTarget: () => false,
    collectGalleryImages: () => ({ items: [{ src: image.src, alt: image.alt }], initialIndex: 0 }),
    openComposerImageZoomModal: () => { opened++; },
  };
  const click = compile(extractFunction("handleImageClick"), shared);
  const dblClick = compile(extractFunction("handleImageDblClick"), shared);
  const mouseOver = compile(extractFunction("handleImageMouseOver"), shared);
  const event = {
    target: image,
    preventDefault: () => { prevented++; },
    stopPropagation: () => { prevented++; },
  };

  click(event);
  dblClick(event);
  mouseOver(event);
  assert.equal(opened, 0, "capture-phase enhancement handlers must not duplicate React activation");
  assert.equal(prevented, 0, "the React button retains its click and keyboard event path");
  assert.equal(image.classList.added, 0, "legacy hover decoration skips the native image");
  assert.equal(image.titleSet, undefined);
});

test("legacy sync and cleanup leave React-owned hover state alone", () => {
  const { image } = makeImage(true);
  const document = { querySelectorAll: () => [image] };
  const shared = {
    isPluginEnabled: () => true,
    announceImageDblClickPreviewPreference() {},
    isNativeFilePanelImagePreviewTarget: nativeFileTarget,
    isEligibleDblClickImage: () => true,
    isHistoryMessageImageTarget: () => false,
    document,
    activeZoomDialog: null,
    closeComposerImageZoomModal() { throw new Error("must not close on a native image cleanup"); },
  };
  compile(extractFunction("syncImageDblClickPreview"), shared)();
  compile(extractFunction("removeImageDblClickPreview"), shared)();
  assert.equal(image.classList.added, 0);
  assert.equal(image.classList.removed, 0);
  assert.equal(image.titleSet, undefined);
  assert.equal(image.titleRemoved, undefined);
});

test("unowned page images retain their existing double-click viewer path", () => {
  const { image } = makeImage(false);
  let openedArgs = null;
  let prevented = 0;
  const gallery = { items: [{ src: image.src, alt: image.alt }], initialIndex: 0 };
  const dblClick = compile(extractFunction("handleImageDblClick"), {
    isPluginEnabled: () => true,
    isNativeFilePanelImagePreviewTarget: nativeFileTarget,
    isNativeImagePreviewTrigger: () => false,
    unwrapNativeImagePreviewTarget: () => image,
    isEligibleDblClickImage: () => true,
    isHistoryMessageImageTarget: () => false,
    collectGalleryImages: () => gallery,
    openComposerImageZoomModal: (...args) => { openedArgs = args; },
  });
  dblClick({ target: image, preventDefault: () => { prevented++; }, stopPropagation: () => { prevented++; } });
  assert.equal(prevented, 2);
  assert.equal(openedArgs[0], image.src);
  assert.equal(openedArgs[3], gallery);
  assert.deepEqual(openedArgs[4], { autoEdit: false, dblClickPreview: true });
});
