import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const root = process.cwd();
const jiti = createJiti(import.meta.url, { alias: { "@": root }, interopDefault: true, moduleCache: false });

test("v1.30.6 Shift+Click enters batch mode and selects contiguous range downward, upward, and with missing anchor fallback", async (t) => {
  const {
    selectSessionBatch,
    setSessionBatchMode,
    isSessionBatchMode,
    getSelectedBatchSessionIds,
  } = await jiti.import("../lib/session-row-menu-actions.ts");

  const prevWindow = globalThis.window;
  const events = [];
  const win = {
    dispatchEvent(ev) { events.push(ev?.type); },
    addEventListener() {},
    removeEventListener() {},
  };
  const ordered = ["s1", "s2", "s3", "s4", "s5"];

  globalThis.window = win;
  t.after(() => {
    setSessionBatchMode(false);
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  // 1. Downward Shift+Click from active s1 to s4
  selectSessionBatch("s4", true, true, ordered, "s1");
  assert.equal(isSessionBatchMode(), true);
  assert.deepEqual(getSelectedBatchSessionIds().sort(), ["s1", "s2", "s3", "s4"]);

  // Reset & 2. Upward Shift+Click from active s4 to s2
  setSessionBatchMode(false);
  assert.equal(isSessionBatchMode(), false);
  assert.equal(getSelectedBatchSessionIds().length, 0);

  selectSessionBatch("s2", true, true, ordered, "s4");
  assert.equal(isSessionBatchMode(), true);
  assert.deepEqual(getSelectedBatchSessionIds().sort(), ["s2", "s3", "s4"]);

  // Reset & 3. Missing anchor fallback selects only clicked row cleanly
  setSessionBatchMode(false);
  selectSessionBatch("s3", true, true, ordered, null);
  assert.equal(isSessionBatchMode(), true);
  assert.deepEqual(getSelectedBatchSessionIds(), ["s3"]);
});

test("v1.30.6 sidebar removes header batch button, prevents Shift mousedown selection, and exposes context menu multi-select", async () => {
  const [sidebarSrc, menuSrc, layoutSrc] = await Promise.all([
    readFile(path.join(root, "components/SessionSidebar.tsx"), "utf8"),
    readFile(path.join(root, "components/SessionRowMenu.tsx"), "utf8"),
    readFile(path.join(root, "components/session-sidebar/useSessionSidebarListLayout.ts"), "utf8"),
  ]);

  assert.doesNotMatch(sidebarSrc, /批量选择会话/);
  assert.match(sidebarSrc, /data-pi-native-batch-bar="true"/);
  assert.match(sidebarSrc, /if \(event\.shiftKey\) event\.preventDefault\(\);/);
  assert.match(menuSrc, /item\("multi-select", "多选"/);
  assert.match(menuSrc, /item\("exit-multi-select", "退出多选"/);
  assert.match(layoutSrc, /selectSessionBatch\(sessionId, selected, range, orderedBatchSessionIds, selectedSessionId\)/);
});
