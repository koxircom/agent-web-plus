import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  DEFAULT_QUICK_ACTIONS_CONFIG,
  ComposerUndoStack,
  clampComposerMaxRows,
  extractNormalText,
  isMobileEnvironment,
  matchConservativeQuickReplyFromText,
  normalizeQuickAction,
  normalizeQuickActionsConfig,
  readComposerMaxRowsPreference,
  registerNativeComposerEnhancementsBridge,
  shouldBlockComposerImeShortcut,
} = await jiti.import("./native-composer-enhancements.ts");

test("matchConservativeQuickReplyFromText matches verified production deploy suggestion", () => {
  const match = matchConservativeQuickReplyFromText(
    "测试环境已验证通过，建议直接发布到正式版。",
    DEFAULT_QUICK_ACTIONS_CONFIG,
  );
  assert.equal(match?.id, "install-production");
  assert.equal(match?.mode, "send");
});

test("matchConservativeQuickReplyFromText blocks negated, completed, quoted, and multi-option texts", () => {
  const blockedSamples = [
    "测试环境已验证通过，但请勿发布到正式版。",
    "单元测试未通过，建议修复后发布到正式环境。",
    "正式环境已经上线完成，无需操作。",
    "测试通过，请选择方案1或方案2后继续发布到正式版。",
    "```text\n测试环境已验证通过，建议发布到正式版。\n```",
    "> 测试环境已验证通过，建议发布到正式版。",
    "例如：测试环境已验证通过，建议发布到正式版。",
    "她提到“测试环境已验证通过，建议发布到正式版”。",
  ];
  for (const text of blockedSamples) {
    assert.equal(
      matchConservativeQuickReplyFromText(text, DEFAULT_QUICK_ACTIONS_CONFIG),
      null,
      `should ignore: ${text}`,
    );
  }
});

test("matchConservativeQuickReplyFromText matches dynamic next step and start-implementation only when awaiting reply", () => {
  const dynamic = matchConservativeQuickReplyFromText(
    "构建已完成，下一步可以直接导出 PDF 报告。",
    DEFAULT_QUICK_ACTIONS_CONFIG,
  );
  assert.equal(dynamic?.id, "dynamic-next-step");
  assert.equal(dynamic?.message, "导出 PDF 报告");

  const withoutAwait = matchConservativeQuickReplyFromText(
    "方案已明确，请确认是否开始实施。",
    DEFAULT_QUICK_ACTIONS_CONFIG,
    { awaitingUserReply: false },
  );
  assert.equal(withoutAwait, null);

  const withAwait = matchConservativeQuickReplyFromText(
    "方案已明确，请确认是否开始实施。",
    DEFAULT_QUICK_ACTIONS_CONFIG,
    { awaitingUserReply: true },
  );
  assert.equal(withAwait?.id, "start-implementation");
});

test("normalizeQuickAction and normalizeQuickActionsConfig reject malformed inputs", () => {
  assert.equal(normalizeQuickAction({ id: "Bad ID", label: "a", message: "b", condition: "c", mode: "send", priority: 1, enabled: true }), null);
  assert.equal(normalizeQuickActionsConfig({ ...DEFAULT_QUICK_ACTIONS_CONFIG, actions: [DEFAULT_QUICK_ACTIONS_CONFIG.actions[0], DEFAULT_QUICK_ACTIONS_CONFIG.actions[0]] }), null);
  const valid = normalizeQuickActionsConfig(DEFAULT_QUICK_ACTIONS_CONFIG);
  assert.equal(valid?.actions.length, 2);
});

test("extractNormalText extracts text blocks from strings and message arrays", () => {
  assert.equal(extractNormalText("plain"), "plain");
  assert.equal(extractNormalText([{ type: "thinking", text: "hidden" }, { type: "text", text: "a" }, { type: "text", text: "b" }]), "a\nb");
});

test("readComposerMaxRowsPreference respects runtime bridge, settings JSON, legacy key, and bounds", () => {
  assert.equal(clampComposerMaxRows(1), null);
  assert.equal(clampComposerMaxRows(31), null);
  assert.equal(clampComposerMaxRows("8"), 8);

  const fromBridge = readComposerMaxRowsPreference({
    __PI_ENH_GET_COMPOSER_MAX_ROWS__: () => 12,
    localStorage: { getItem: () => "6" },
  });
  assert.equal(fromBridge, 12);

  const fromSettings = readComposerMaxRowsPreference({
    localStorage: {
      getItem: (key) => key === "pi-enh-settings-v1"
        ? JSON.stringify({ settings: { "codex-composer-layout": { maxRows: 9 } } })
        : null,
    },
  });
  assert.equal(fromSettings, 9);

  const fallback = readComposerMaxRowsPreference({
    localStorage: { getItem: () => "invalid" },
  });
  assert.equal(fallback, 4);
});

test("shouldBlockComposerImeShortcut protects IME composition and grace window", () => {
  assert.equal(shouldBlockComposerImeShortcut({ key: "Enter", isComposing: false, keyCode: 13 }, true, 0, 1000), true);
  assert.equal(shouldBlockComposerImeShortcut({ key: "z", isComposing: true, keyCode: 90 }, false, 0, 1000), true);
  assert.equal(shouldBlockComposerImeShortcut({ key: "Enter", isComposing: false, keyCode: 229 }, false, 0, 1000), true);
  assert.equal(shouldBlockComposerImeShortcut({ key: "Enter", isComposing: false, keyCode: 13 }, false, 950, 1000, 100), true);
  assert.equal(shouldBlockComposerImeShortcut({ key: "Enter", isComposing: false, keyCode: 13 }, false, 800, 1000, 100), false);
});

test("ComposerUndoStack tracks snapshots, undo/redo transitions, and clears redo on new edit", () => {
  const stack = new ComposerUndoStack("init");
  assert.equal(stack.canUndo(), false);
  assert.equal(stack.push("init"), false);
  assert.equal(stack.push("init edit", 9, 9), true);
  assert.equal(stack.push("init edit 2", 11, 11), true);
  assert.equal(stack.canUndo(), true);

  assert.equal(stack.undo()?.value, "init edit");
  assert.equal(stack.canRedo(), true);
  assert.equal(stack.undo()?.value, "init");
  assert.equal(stack.undo(), null);

  assert.equal(stack.redo()?.value, "init edit");
  assert.equal(stack.push("branch", 6, 6), true);
  assert.equal(stack.canRedo(), false);
  stack.reset("clean");
  assert.equal(stack.current().value, "clean");
  assert.equal(stack.canUndo(), false);
});

test("registerNativeComposerEnhancementsBridge publishes matcher helpers on window", () => {
  const prevWindow = globalThis.window;
  globalThis.window = {};
  try {
    registerNativeComposerEnhancementsBridge();
    assert.equal(typeof globalThis.window.__PI_NATIVE_COMPOSER_ENHANCEMENTS__?.matchConservativeQuickReplyFromText, "function");
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test("isMobileEnvironment honors explicit modes, desktop platform priority, and mobile touch detection", () => {
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const setWindow = (win) => Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  const setNavigator = (nav) => Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  try {
    const settingsWindow = (mode) => ({
      localStorage: {
        getItem: (key) => key === "pi-enh-settings-v1" && mode
          ? JSON.stringify({ settings: { "mobile-enter-newline": mode } })
          : null,
      },
      matchMedia: () => ({ matches: false }),
      innerWidth: 1280,
    });

    setWindow(settingsWindow({ deviceMode: "desktop" }));
    setNavigator({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile", maxTouchPoints: 1 });
    assert.equal(isMobileEnvironment(), false);

    setWindow(settingsWindow({ deviceMode: "mobile" }));
    setNavigator({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 0 });
    assert.equal(isMobileEnvironment(), true);

    setWindow(settingsWindow({ environmentMode: "desktop" }));
    setNavigator({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile", maxTouchPoints: 1 });
    assert.equal(isMobileEnvironment(), false);

    // Touch-screen Windows laptop / 2-in-1 in tablet mode may expose only a
    // coarse primary pointer; the desktop platform signal must still win so
    // Enter stays "send" instead of becoming a stray newline.
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (query) => ({ matches: query.includes("pointer: coarse") }),
      innerWidth: 390,
    });
    setNavigator({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 5, userAgentData: { mobile: false, platform: "Windows" } });
    assert.equal(isMobileEnvironment(), false);

    // Wide foldable / landscape / desktop-site mobile browser: Android platform
    // metadata with a Linux desktop UA and coarse touch remains mobile.
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (query) => ({ matches: query.includes("pointer: coarse") || query.includes("any-pointer: fine") }),
      innerWidth: 1080,
    });
    setNavigator({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)", maxTouchPoints: 5, userAgentData: { mobile: false, platform: "Android" } });
    assert.equal(isMobileEnvironment(), true);

    // Standard Android phone and iPadOS desktop UA are mobile.
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (query) => ({ matches: query.includes("pointer: coarse") }),
      innerWidth: 390,
    });
    setNavigator({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", maxTouchPoints: 5 });
    assert.equal(isMobileEnvironment(), true);
    setNavigator({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", maxTouchPoints: 5 });
    assert.equal(isMobileEnvironment(), true);

    // Windows desktop with fine pointer + hover stays desktop.
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (query) => ({ matches: query.includes("pointer: fine") || query.includes("hover: hover") }),
      innerWidth: 1440,
    });
    setNavigator({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 10 });
    assert.equal(isMobileEnvironment(), false);

    // Touchscreen laptop with fine pointer & hover stays desktop (Enter sends)
    setWindow({
      localStorage: { getItem: () => null },
      matchMedia: (query) => ({ matches: query.includes("pointer: fine") || query.includes("hover: hover") }),
      innerWidth: 1440,
    });
    setNavigator({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 10 });
    assert.equal(isMobileEnvironment(), false);

    // Legacy pi-enh-device-mode-override key is still honored
    setWindow({
      localStorage: { getItem: (key) => (key === "pi-enh-device-mode-override" ? "mobile" : null) },
      matchMedia: () => ({ matches: false }),
      innerWidth: 1440,
    });
    setNavigator({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 0 });
    assert.equal(isMobileEnvironment(), true);
  } finally {
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else delete globalThis.window;
    if (prevNavigator) Object.defineProperty(globalThis, "navigator", prevNavigator);
  }
});
