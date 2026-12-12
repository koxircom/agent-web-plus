"use strict";
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { getPiAgentUpdateState } = jiti(path.join(__dirname, "../../lib/native-chat-view-engine.ts"));
const dir = path.join(__dirname, "../modules");
const maintenance = fs.readFileSync(path.join(dir, "../../components/settings/GeneralMaintenanceSection.tsx"), "utf8");

function run(cached) {
  const win = { __PI_OFFICIAL_AGENT_VERSION__: "1.0.0" };
  const storage = { getItem: () => (cached ? JSON.stringify(cached) : null) };
  return { read: () => getPiAgentUpdateState(win, storage, "fixture", 60000) };
}

test("cold settings card initializes the authoritative installed version before any update probe", () => {
  assert.match(maintenance, /__PI_AGENT_UPDATE_STATE__/);
  const c = run();
  const s = c.read();
  assert.equal(s.currentVersion, "1.0.0");
  assert.equal(c.read(), s);
  assert.equal(s.updateAvailable, false);
});

test("a cached previous install cannot create a spurious update for the current kernel", () => {
  const c = run({ currentVersion: "0.99.1", latestVersion: "1.0.0", updateAvailable: true, checkedAt: Date.now() });
  const s = c.read();
  assert.equal(s.currentVersion, "1.0.0");
  assert.equal(s.updateAvailable, false);
  assert.equal(s.latestVersion, null);
});
