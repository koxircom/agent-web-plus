import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { safeSetLocalStorage, createCoreUiRuntime, createNotificationRuntimeController } = await jiti.import("./native-storage.ts");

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

test("createCoreUiRuntime manages toast lifecycle and notification controller delegates to native policy", () => {
  const appended = [];
  const doc = {
    createElement: () => ({
      style: {},
      className: "",
      attributes: {},
      setAttribute(k, v) { this.attributes[k] = v; },
      remove() {
        const idx = appended.indexOf(this);
        if (idx !== -1) appended.splice(idx, 1);
      },
    }),
    body: {
      appendChild(el) { appended.push(el); },
    },
  };
  const rt = createCoreUiRuntime({
    document: doc,
    addManagedTimeout: () => 1,
    clearManagedTimeout: () => {},
    recordNotificationEvent: () => true,
  });
  rt.showToast("已保存");
  assert.equal(appended.length, 1);
  rt.dismissToast(true);
  assert.equal(appended.length, 0);

  const recorded = [];
  const notifCtrl = createNotificationRuntimeController({
    window: {
      __PI_NATIVE_NOTIFICATION_POLICY__: {
        version: 1,
        isEnabled: (id) => id !== "muted-channel",
        record: (msg, type, ch, id) => {
          recorded.push({ msg, type, ch, id });
          return true;
        },
      },
    },
  });
  assert.equal(notifCtrl.isNotificationEnabled("enhancement-toast"), true);
  assert.equal(notifCtrl.isNotificationEnabled("muted-channel"), false);
  assert.equal(notifCtrl.recordNotificationEvent("hello", "info", "toast", "enhancement-toast"), true);
  assert.equal(recorded.length, 1);
});
