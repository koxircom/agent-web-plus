import test from "node:test";
import assert from "node:assert/strict";
import {
  modelSpeedColor,
  formatTurnUsageText,
  renderTurnUsageHTML,
  extractLocalPath,
  normalizeToLocalFsPath,
  openFileInRightViewer,
  getPiAgentUpdateState,
} from "./native-chat-view-engine.ts";

test("modelSpeedColor and usage formatting work deterministically", () => {
  assert.equal(modelSpeedColor(55), "#0369a1");
  assert.equal(modelSpeedColor(10), "#be123c");
  const txt = formatTurnUsageText({ input: 100, output: 50, cost: 0.0125 }, 2);
  assert.match(txt, /总计 100 in · 50 out · \$0\.0125 \(2步\)/);
  assert.match(renderTurnUsageHTML(txt), /pi-enh-usage-chunk/);
});

test("local path normalization and viewer opening handle file:// URLs", () => {
  assert.equal(extractLocalPath("`/workspace/a.txt`"), "/workspace/a.txt");
  assert.equal(normalizeToLocalFsPath("file:///workspace/a.txt"), "/workspace/a.txt");
  const opened = [];
  const win = { __PI_WEB_NATIVE_PANELS__: { openFile: (p, n, opts) => { opened.push({ p, n, opts }); return true; } } };
  assert.equal(openFileInRightViewer("/workspace/report%20.xlsx", win), true);
  assert.equal(opened[0].p, "/workspace/report%20.xlsx");
});

test("getPiAgentUpdateState ignores stale cached version after kernel upgrade", () => {
  const win = { __PI_OFFICIAL_AGENT_VERSION__: "1.0.0" };
  const storage = { getItem: () => JSON.stringify({ currentVersion: "0.9.0", latestVersion: "1.0.0", updateAvailable: true, checkedAt: Date.now() }) };
  const s = getPiAgentUpdateState(win, storage, "k", 60000);
  assert.equal(s.currentVersion, "1.0.0");
  assert.equal(s.updateAvailable, false);
  assert.equal(s.latestVersion, null);
});
