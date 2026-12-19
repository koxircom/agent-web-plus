import assert from "node:assert/strict";
import test from "node:test";
import { createImagePreviewController } from "../lib/native-composer-workflow-engine.ts";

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
  const ctrl = createImagePreviewController({
    isPluginEnabled: () => true,
    announceImageDblClickPreviewPreference() {},
    isNativeImagePreviewTrigger: () => true,
    unwrapNativeImagePreviewTarget: () => image,
    isEligibleDblClickImage: () => true,
    collectGalleryImages: () => ({ items: [{ src: image.src, alt: image.alt }], initialIndex: 0 }),
    openComposerImageZoomModal: () => { opened++; },
    closeComposerImageZoomModal: () => {},
    getActiveZoomDialog: () => null,
  });
  const event = {
    target: image,
    preventDefault: () => { prevented++; },
    stopPropagation: () => { prevented++; },
  };
  ctrl.handleImageClick(event);
  ctrl.handleImageDblClick(event);
  ctrl.handleImageMouseOver(event);
  assert.equal(opened, 0, "capture-phase enhancement handlers must not duplicate React activation");
  assert.equal(prevented, 0, "the React button retains its click and keyboard event path");
  assert.equal(image.classList.added, 0, "legacy hover decoration skips the native image");
  assert.equal(image.titleSet, undefined);
});

test("legacy sync and cleanup leave React-owned hover state alone", () => {
  const { image } = makeImage(true);
  const ctrl = createImagePreviewController({
    doc: { querySelectorAll: () => [image] },
    isPluginEnabled: () => true,
    announceImageDblClickPreviewPreference() {},
    isNativeImagePreviewTrigger: () => false,
    unwrapNativeImagePreviewTarget: (x) => x,
    isEligibleDblClickImage: () => true,
    collectGalleryImages: () => ({ items: [], initialIndex: 0 }),
    openComposerImageZoomModal: () => {},
    closeComposerImageZoomModal() { throw new Error("must not close on a native image cleanup"); },
    getActiveZoomDialog: () => null,
  });
  ctrl.syncImageDblClickPreview();
  ctrl.removeImageDblClickPreview();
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
  const ctrl = createImagePreviewController({
    isPluginEnabled: () => true,
    announceImageDblClickPreviewPreference() {},
    isNativeImagePreviewTrigger: () => false,
    unwrapNativeImagePreviewTarget: () => image,
    isEligibleDblClickImage: () => true,
    collectGalleryImages: () => gallery,
    openComposerImageZoomModal: (...args) => { openedArgs = args; },
    closeComposerImageZoomModal: () => {},
    getActiveZoomDialog: () => null,
  });
  ctrl.handleImageDblClick({ target: image, preventDefault: () => { prevented++; }, stopPropagation: () => { prevented++; } });
  assert.equal(prevented, 2);
  assert.equal(openedArgs[0], image.src);
  assert.equal(openedArgs[3], gallery);
  assert.deepEqual(openedArgs[4], { autoEdit: false, dblClickPreview: true });
});
