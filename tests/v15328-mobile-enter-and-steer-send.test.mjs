import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import ts from "typescript";
import { isMobileEnvironment } from "../lib/native-composer-enhancements.ts";

test("isMobileEnvironment detects Android foldable/tablet Chrome Desktop Site (X11 Linux + coarse touch) and HarmonyOS mobile while preserving desktop PCs", () => {
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const setWindow = (win) => Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  const setNavigator = (nav) => Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  try {
    // 1. Unfolded Android foldable in Chrome Desktop Site (HTTPS with Linux Client Hints)
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (q) => ({ matches: q.includes("pointer: coarse") }),
      innerWidth: 1080,
      ontouchstart: null,
    });
    setNavigator({
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      maxTouchPoints: 5,
      userAgentData: { mobile: false, platform: "Linux" },
    });
    assert.equal(isMobileEnvironment(), true, "Android foldable Desktop Site with Linux uaData must be mobile");

    // 2. Unfolded Android foldable in Chrome Desktop Site over HTTP (no userAgentData)
    setNavigator({
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      maxTouchPoints: 5,
    });
    assert.equal(isMobileEnvironment(), true, "Android foldable Desktop Site over HTTP must be mobile");

    // 3. Android foldable Desktop Site with stylus hover support (still coarse primary, no fine primary)
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (q) => ({ matches: q.includes("pointer: coarse") || q.includes("hover: hover") }),
      innerWidth: 1080,
      ontouchstart: null,
    });
    setNavigator({
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      maxTouchPoints: 5,
      userAgentData: { mobile: false, platform: "Linux" },
    });
    assert.equal(isMobileEnvironment(), true, "Android foldable Desktop Site with stylus hover must stay mobile");

    // 4. Real Linux desktop/laptop with mouse + touchscreen stays desktop
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (q) => ({ matches: q.includes("pointer: fine") || q.includes("hover: hover") }),
      innerWidth: 1440,
      ontouchstart: null,
    });
    setNavigator({
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      maxTouchPoints: 10,
      userAgentData: { mobile: false, platform: "Linux" },
    });
    assert.equal(isMobileEnvironment(), false, "Linux desktop with fine pointer must stay desktop");

    // 5. HarmonyOS / OpenHarmony phone/foldable is mobile; OpenHarmony PC is desktop
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (q) => ({ matches: q.includes("pointer: coarse") }),
      innerWidth: 960,
      ontouchstart: null,
    });
    setNavigator({
      userAgent: "Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) ArkWeb/4.1.6.1 Safari/537.36",
      maxTouchPoints: 5,
    });
    assert.equal(isMobileEnvironment(), true, "OpenHarmony phone/foldable must be mobile");

    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (q) => ({ matches: q.includes("pointer: fine") || q.includes("hover: hover") }),
      innerWidth: 1440,
    });
    setNavigator({
      userAgent: "Mozilla/5.0 (PC; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) ArkWeb/4.1.6.1 Safari/537.36",
      maxTouchPoints: 0,
    });
    assert.equal(isMobileEnvironment(), false, "OpenHarmony PC must stay desktop");
  } finally {
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else delete globalThis.window;
    if (prevNavigator) Object.defineProperty(globalThis, "navigator", prevNavigator);
    else delete globalThis.navigator;
  }
});

test("ChatInput canQueueStreamingMessage and sendQueued are not blocked by an unreconciled prior steer preview", async () => {
  const sourceText = readFileSync(new URL("../components/ChatInput.tsx", import.meta.url), "utf8");
  const canQueueLine = sourceText.match(/const canQueueStreamingMessage = [^;]+;/);
  assert(canQueueLine, "canQueueStreamingMessage declaration must exist");
  assert.doesNotMatch(
    canQueueLine[0],
    /queuedPreviewVisible/,
    "canQueueStreamingMessage must not be disabled by a prior unreconciled queuedPreviewVisible (which hides send buttons and leaves the red stop button stuck)",
  );

  const source = ts.createSourceFile("ChatInput.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  function visit(n) {
    if (ts.isVariableDeclaration(n) && n.name.getText(source) === "sendQueued") callback = n.initializer.arguments[0];
    ts.forEachChild(n, visit);
  }
  visit(source);
  assert(callback, "sendQueued callback must exist");

  const priorPreview = {
    token: { id: "first" },
    previewKey: "prev-1",
    identity: { requestId: "req-1", durable: true },
    draftKey: "fixture",
    text: "上面这个帮我下载一下",
    kind: "steering",
    images: [],
  };
  let preview = priorPreview;
  let archived = [];
  const sentFollowUps = [];
  const run = new Script(
    ts.transpileModule(callback.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText,
  ).runInNewContext({
    applyQueueEditReinsert: async () => false,
    lastSubmissionAtRef: { current: -Infinity },
    performance,
    pendingImagesForOwner: () => 0,
    valueRef: { current: "odoo 18 企业版" },
    draftKey: "fixture",
    draftKeyRef: { current: "fixture" },
    queuedMessages: { steering: [], followUp: [] },
    queuedSubmissionPreviewRef: { current: priorPreview },
    setArchivedQueuedPreviews: (updater) => {
      archived = typeof updater === "function" ? updater(archived) : updater;
    },
    setQueuedSubmissionPreview: (updater) => {
      preview = typeof updater === "function" ? updater(preview) : updater;
    },
    value: "odoo 18 企业版",
    attachedImages: [],
    attachedImagesRef: { current: [] },
    attachedFiles: [],
    attachedFilesRef: { current: [] },
    MAX_ATTACHED_IMAGES: 10,
    queuedPreviewVisible: true,
    queuedSubmissionPendingRef: { current: false },
    setQueuedSubmissionPending: () => {},
    onAudioUnlock: undefined,
    onBuiltinCommand: undefined,
    onPromptWithStreamingBehavior: undefined,
    clearInput: () => {},
    onSteer: undefined,
    onFollowUp: async (text, _images, onRegistered) => {
      sentFollowUps.push(text);
      onRegistered({ requestId: "req-2", durable: true });
      return true;
    },
  });

  await run("followup");
  assert.deepEqual(sentFollowUps, ["odoo 18 企业版"], "new message must be sent even while prior steer preview is still visible");
  assert.equal(archived.length, 1, "prior unreconciled steer preview must be preserved in archivedQueuedPreviews");
  assert.equal(archived[0].text, "上面这个帮我下载一下");
  assert.equal(preview.text, "odoo 18 企业版");
});

test("ComposerQueue merges pendingPreviews and pending without losing earlier optimistic entries", () => {
  const queueSource = readFileSync(new URL("../components/ComposerQueue.tsx", import.meta.url), "utf8");
  assert.equal(queueSource.includes("pendingPreviews?:"), true);
  assert.equal(queueSource.includes("const visiblePendings = rawPendingItems.filter"), true);
  assert.equal(queueSource.includes("targetRow.pendingImages ?? pending?.images"), true);
});
