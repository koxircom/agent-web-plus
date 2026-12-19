import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
globalThis.React = React;
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  alias: { "@": new URL("..", import.meta.url).pathname },
});
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");
const { ChatInputBanners } = await jiti.import("./chat-input/ChatInputBanners.tsx");
const renderWithI18n = (el) => renderToStaticMarkup(React.createElement(I18nProvider, null, el));
const { ChatInputAttachImageButton } = await jiti.import("./chat-input/ChatInputComposerActionsBar.tsx");

function makeBannerCtx(overrides = {}) {
  return {
    attachedFiles: [],
    attachedImages: [],
    pendingImages: [],
    attachedReferences: [],
    referenceTooltip: () => "",
    removeSessionReference: () => {},
    bashExcluded: false,
    bashMode: false,
    compact: false,
    compactError: null,
    compactErrorDismissed: false,
    compactResultDismissed: false,
    compactResultText: null,
    composerFilePasteEnabled: false,
    currentPromptSessionId: "s1",
    documentPickerError: null,
    draftKey: "s1",
    fontSize: 14,
    handleImageEditSave: () => {},
    handleRemoveFile: () => {},
    handleRetryFile: () => {},
    isCodexActive: true,
    isImageProcessing: false,
    model: null,
    modelError: null,
    modelList: [],
    modesEnabled: true,
    removeImage: () => {},
    retryInfo: null,
    setCompactErrorDismissed: () => {},
    setCompactResultDismissed: () => {},
    setDocumentPickerError: () => {},
    setImageWarningDismissed: () => {},
    setVideoPreviewFile: () => {},
    showImageUnsupportedWarning: false,
    t: (k) => k,
    tooManyImagesNotice: null,
    ...overrides,
  };
}

test("pending image renders grayscale mask and white circular progress ring without text banner", () => {
  const html = renderWithI18n(
    React.createElement(ChatInputBanners, {
      ctx: makeBannerCtx({
        isImageProcessing: true,
        pendingImages: [{ id: "p1", previewUrl: "blob:preview-1", progress: 42 }],
      }),
    }),
  );
  assert.doesNotMatch(html, /图片处理中|同步中/);
  assert.match(html, /data-pi-image-loading="true"/);
  assert.match(html, /data-image-sync-state="loading"/);
  assert.match(html, /chat-composer-thumb-img is-loading/);
  assert.match(html, /chat-composer-thumb-mask is-loading/);
  assert.match(html, /chat-composer-thumb-ring-arc/);
});

test("freshly completed attached image enters closing-ring phase while restored draft image renders clean", () => {
  const freshHtml = renderWithI18n(
    React.createElement(ChatInputBanners, {
      ctx: makeBannerCtx({
        attachedImages: [{
          data: "AAAA",
          mimeType: "image/png",
          previewUrl: "blob:fresh",
          justCompletedAt: Date.now(),
          initialRingProgress: 55,
        }],
      }),
    }),
  );
  assert.match(freshHtml, /data-image-sync-state="completing"/);
  assert.match(freshHtml, /chat-composer-thumb-ring-arc/);

  const restoredHtml = renderWithI18n(
    React.createElement(ChatInputBanners, {
      ctx: makeBannerCtx({
        attachedImages: [{
          data: "AAAA",
          mimeType: "image/png",
          previewUrl: "data:image/png;base64,AAAA",
        }],
      }),
    }),
  );
  assert.match(restoredHtml, /data-image-sync-state="ready"/);
  assert.doesNotMatch(restoredHtml, /chat-composer-thumb-mask/);
});

test("attach image button exposes data-has-images and dark theme CSS distinguishes white vs muted gray", () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(ChatInputAttachImageButton, {
      isCodexActive: true,
      hasImages: false,
      title: "Attach image",
      onClick: () => {},
    }),
  );
  const activeHtml = renderToStaticMarkup(
    React.createElement(ChatInputAttachImageButton, {
      isCodexActive: true,
      hasImages: true,
      title: "Attach image",
      onClick: () => {},
    }),
  );
  assert.match(emptyHtml, /data-has-images="false"/);
  assert.match(activeHtml, /data-has-images="true"/);
  assert.match(activeHtml, /is-has-images/);

  const css = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");
  assert.match(css, /chat-composer-attach-btn\[data-has-images="true"\][\s\S]*color:\s*#ffffff;/);
  assert.match(css, /chat-composer-attach-btn\[data-has-images="false"\][\s\S]*rgba\(255,\s*255,\s*255,\s*0\.46\)/);
});
