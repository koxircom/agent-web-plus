import test from "node:test";
import assert from "node:assert/strict";
import { safeSetLocalStorage, createCoreUiRuntime } from "./native-core-ui-engine.ts";

test("safeSetLocalStorage evicts ephemeral keys on QuotaExceededError", () => {
  const map = new Map([["pi-enh-tmp:old", "1"], ["keep", "yes"]]);
  let threw = false;
  const storage = {
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i],
    removeItem: (k) => map.delete(k),
    setItem(k, v) {
      if (!threw) { threw = true; const err = new Error("quota"); err.name = "QuotaExceededError"; throw err; }
      map.set(k, v);
    },
  };
  assert.equal(safeSetLocalStorage("pi-locale", "zh-CN", storage), true);
  assert.equal(map.has("pi-enh-tmp:old"), false);
  assert.equal(map.get("keep"), "yes");
  assert.equal(map.get("pi-locale"), "zh-CN");
});

test("createCoreUiRuntime skips native-owned notice copy injection", () => {
  let appended = false;
  const rt = createCoreUiRuntime({
    document: { createElement: () => ({}), querySelectorAll: () => [] },
    addManagedTimeout: () => 1,
    clearManagedTimeout: () => {},
    recordNotificationEvent: () => true,
    isNotificationCenterEnabled: () => true,
    isNotificationEnabled: () => true,
    classifyNotification: () => "info",
    getNativeNoticeType: () => "info",
    nativeNotificationPolicy: () => ({}),
  });
  rt.processNativeNotice({
    matches: (s) => s === ".notice-shelf-item" || s === '[data-pi-native-notice="true"]',
    appendChild: () => { appended = true; },
  });
  assert.equal(appended, false);
});
