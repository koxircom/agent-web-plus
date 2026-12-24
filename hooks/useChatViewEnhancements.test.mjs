import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});

const {
  CHAT_VIEW_ENHANCEMENT_EVENTS,
  SERVER_CHAT_VIEW_ENHANCEMENTS_SNAPSHOT,
  applyChatViewEnhancementDomState,
  readChatViewEnhancementsSnapshot,
  subscribeChatViewEnhancementPreferences,
} = await jiti.import("./useChatViewEnhancements.ts");

function makeDomRoot() {
  const classes = new Set();
  const vars = new Map();
  return {
    classes,
    vars,
    classList: {
      toggle(token, force) {
        if (force === undefined) {
          if (classes.has(token)) { classes.delete(token); return false; }
          classes.add(token);
          return true;
        }
        if (force) classes.add(token);
        else classes.delete(token);
        return Boolean(force);
      },
    },
    style: {
      setProperty(name, value) {
        vars.set(name, value);
      },
    },
  };
}

test("readChatViewEnhancementsSnapshot defaults to canonical enabled preferences and caches stable object identity", () => {
  const win = {
    localStorage: {
      getItem: () => null,
    },
  };
  const first = readChatViewEnhancementsSnapshot(win);
  const second = readChatViewEnhancementsSnapshot(win);
  assert.equal(first, second);
  assert.deepEqual(first, SERVER_CHAT_VIEW_ENHANCEMENTS_SNAPSHOT);
});

test("readChatViewEnhancementsSnapshot honors legacy window reader and localStorage toggles", () => {
  let overrides = {
    "native-message-font": false,
    "chat-scrollbar": false,
    "streaming-thinking-guard": true,
    "task-tool-auto-collapse": false,
    "compaction-auto-collapse": false,
    "model-generation-speed": false,
  };
  const win = {
    __PI_ENH_IS_PLUGIN_ENABLED__: (id) => (id in overrides ? overrides[id] : true),
  };

  const snap1 = readChatViewEnhancementsSnapshot(win);
  assert.equal(snap1.nativeMessageFontEnabled, false);
  assert.equal(snap1.scrollbarEnabled, false);
  assert.equal(snap1.streamingThinkingGuardEnabled, true);
  assert.equal(snap1.taskToolAutoCollapseEnabled, false);
  assert.equal(snap1.compactionAutoCollapseEnabled, false);
  assert.equal(snap1.modelSpeedEnabled, false);

  overrides = { ...overrides, "model-generation-speed": true };
  const snap2 = readChatViewEnhancementsSnapshot(win);
  assert.notEqual(snap2, snap1);
  assert.equal(snap2.modelSpeedEnabled, true);
});

test("applyChatViewEnhancementDomState synchronizes classes, running flag, and CSS variables", () => {
  const root = makeDomRoot();
  applyChatViewEnhancementDomState(root, {
    nativeMessageFontEnabled: true,
    scrollbarEnabled: true,
    streamingThinkingGuardEnabled: true,
    taskToolAutoCollapseEnabled: true,
    toolCardLayoutStabilityEnabled: true,
    compactionAutoCollapseEnabled: true,
    modelSpeedEnabled: true,
    virtualScrollEnabled: true,
  }, { isRunning: true });

  assert.equal(root.classes.has("pi-enh-native-message-font-active"), true);
  assert.equal(root.classes.has("pi-enh-scrollbar-active"), true);
  assert.equal(root.classes.has("pi-enh-streaming-thinking-guard-active"), true);
  assert.equal(root.classes.has("pi-enh-tool-collapse-active"), true);
  assert.equal(root.classes.has("pi-enh-compaction-collapse-active"), true);
  assert.equal(root.classes.has("pi-enh-chat-running"), true);
  assert.equal(root.vars.get("--pi-enh-message-font-size"), "var(--chat-content-font-size, 14px)");
  assert.equal(root.vars.get("--pi-enh-scrollbar-width"), "thin");
  assert.equal(root.vars.get("--pi-enh-model-speed-visible"), "1");

  applyChatViewEnhancementDomState(root, {
    nativeMessageFontEnabled: false,
    scrollbarEnabled: false,
    streamingThinkingGuardEnabled: false,
    taskToolAutoCollapseEnabled: false,
    toolCardLayoutStabilityEnabled: false,
    compactionAutoCollapseEnabled: false,
    modelSpeedEnabled: false,
    virtualScrollEnabled: false,
  }, { isRunning: false });

  assert.equal(root.classes.has("pi-enh-native-message-font-active"), false);
  assert.equal(root.classes.has("pi-enh-scrollbar-active"), false);
  assert.equal(root.classes.has("pi-enh-streaming-thinking-guard-active"), false);
  assert.equal(root.classes.has("pi-enh-tool-collapse-active"), false);
  assert.equal(root.classes.has("pi-enh-compaction-collapse-active"), false);
  assert.equal(root.classes.has("pi-enh-chat-running"), false);
  assert.equal(root.vars.get("--pi-enh-message-font-size"), "inherit");
  assert.equal(root.vars.get("--pi-enh-scrollbar-width"), "auto");
  assert.equal(root.vars.get("--pi-enh-model-speed-visible"), "0");
});

test("subscribeChatViewEnhancementPreferences subscribes and cleans up all preference events", () => {
  const prevWindow = globalThis.window;
  const listeners = new Map();
  let calls = 0;

  globalThis.window = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
  };

  try {
    const unsub = subscribeChatViewEnhancementPreferences(() => { calls += 1; });
    for (const eventName of CHAT_VIEW_ENHANCEMENT_EVENTS) {
      globalThis.window.dispatchEvent({ type: eventName });
    }
    assert.equal(calls, CHAT_VIEW_ENHANCEMENT_EVENTS.length);

    globalThis.window.dispatchEvent({ type: "storage", key: "unrelated-key" });
    assert.equal(calls, CHAT_VIEW_ENHANCEMENT_EVENTS.length);

    globalThis.window.dispatchEvent({ type: "storage", key: "pi-enh-settings-v1" });
    assert.equal(calls, CHAT_VIEW_ENHANCEMENT_EVENTS.length + 1);

    unsub();
    for (const eventName of ["storage", ...CHAT_VIEW_ENHANCEMENT_EVENTS]) {
      assert.equal(listeners.get(eventName)?.size ?? 0, 0);
    }
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
