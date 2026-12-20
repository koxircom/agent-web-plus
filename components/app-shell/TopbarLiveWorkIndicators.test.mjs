import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const indicators = await readFile(new URL("./TopbarLiveWorkIndicators.tsx", import.meta.url), "utf8");
const topBar = await readFile(new URL("./AppShellTopBar.tsx", import.meta.url), "utf8");
const appShell = await readFile(new URL("../AppShell.tsx", import.meta.url), "utf8");
const subagentPanel = await readFile(new URL("../SubagentWorkPanel.tsx", import.meta.url), "utf8");
const fileOps = await readFile(new URL("./useAppShellFileAndTrustOps.ts", import.meta.url), "utf8");

test("topbar activity indicators render unified working icons only when active", () => {
  assert.match(indicators, /data-topbar-live-work="swarm"/);
  assert.match(indicators, /data-topbar-live-work="subagents"/);
  assert.match(indicators, /className=\{`\$\{baseClass\}/);
  assert.match(indicators, /ag-live-work-ring/);
  assert.match(indicators, /if \(swarmCount <= 0 && subagentCount <= 0\) return null;/);
  assert.match(topBar, /<TopbarLiveWorkIndicators[\s\S]*?swarmCount=\{liveSwarmCount\}[\s\S]*?subagentCount=\{liveSubagentCount\}/);
  assert.match(topBar, /onOpenSwarm=\{\(\) => \{[\s\S]*?openSwarmWorkTab\(null\)/);
  assert.match(topBar, /onOpenSubagents=\{\(\) => \{[\s\S]*?openSubagentsWorkTab\(\)/);
});

test("swarm and subagent entries open in right-panel work tabs instead of the topbar popup", () => {
  assert.doesNotMatch(topBar, /activeTopPanel === "swarm"/);
  assert.doesNotMatch(topBar, /data-ag-topbar-panel=\{activeTopPanel\}[\s\S]*activeTopPanel === "swarm"/);
  assert.match(appShell, /data-right-work-panel="swarm"/);
  assert.match(appShell, /data-right-work-panel="subagents"/);
  assert.match(appShell, /<SwarmPanel[\s\S]*?mode="inline"/);
  assert.match(appShell, /<SubagentWorkPanel[\s\S]*?embedded/);
  assert.match(fileOps, /openSwarmWorkTab/);
  assert.match(fileOps, /openSubagentsWorkTab/);
  assert.match(fileOps, /SWARM_WORK_TAB_ID/);
  assert.match(fileOps, /SUBAGENTS_WORK_TAB_ID/);
});

test("subagent work window auto-expands active work and supports polling, collapse and open chat", () => {
  assert.match(subagentPanel, /data-subagent-work-panel="true"/);
  assert.match(subagentPanel, /data-subagent-work-card=\{session\.id\}/);
  assert.match(subagentPanel, /const first = sorted\.find\(\(item\) => isActiveStatus\(item\.status\)\) \?\? sorted\[0\];/);
  assert.match(subagentPanel, /window\.setInterval\(\(\) => \{[\s\S]*?loadDetail\(id, true\)/);
  assert.match(subagentPanel, /data-subagent-work-toggle="true"/);
  assert.match(subagentPanel, /data-subagent-open-session="true"/);
});
