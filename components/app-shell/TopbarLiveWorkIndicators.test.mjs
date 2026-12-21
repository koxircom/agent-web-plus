import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".css")) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: "export default {};" };
  },
});

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { TopbarLiveWorkIndicators } = await jiti.import("./TopbarLiveWorkIndicators.tsx");

const indicators = await readFile(new URL("./TopbarLiveWorkIndicators.tsx", import.meta.url), "utf8");
const topBar = await readFile(new URL("./AppShellTopBar.tsx", import.meta.url), "utf8");
const appShell = await readFile(new URL("../AppShell.tsx", import.meta.url), "utf8");
const subagentPanel = await readFile(new URL("../SubagentWorkPanel.tsx", import.meta.url), "utf8");
const fileOps = await readFile(new URL("./useAppShellFileAndTrustOps.ts", import.meta.url), "utf8");
const liveWorkCss = await readFile(new URL("../../app/live-work.css", import.meta.url), "utf8");
const statusCss = await readFile(new URL("../../app/subagent-status.css", import.meta.url), "utf8");

test("topbar activity indicators use the four-state SVG glyph instead of the rotating ring", () => {
  assert.match(indicators, /data-topbar-live-work="swarm"/);
  assert.match(indicators, /data-topbar-live-work="subagents"/);
  assert.match(indicators, /data-live-work-state=\{subagentState\}/);
  assert.match(indicators, /SubagentStatusGlyph/);
  assert.match(indicators, /ag-live-work-status/);
  assert.doesNotMatch(indicators, /ag-live-work-ring/);
  assert.doesNotMatch(liveWorkCss, /ag-live-work-ring/);
  assert.doesNotMatch(liveWorkCss, /ag-live-work-spin/);
  assert.match(liveWorkCss, /\.ag-live-work-status/);
  assert.match(liveWorkCss, /rgba\(226, 229, 236, 0\.78\)/);
  assert.doesNotMatch(liveWorkCss, /color: #4ade80/);
  assert.doesNotMatch(liveWorkCss, /color: #60a5fa/);
  assert.match(statusCss, /@keyframes ag-status-bar-pulse/);
  assert.match(statusCss, /@keyframes ag-status-pause-breathe/);
  assert.match(statusCss, /@keyframes ag-status-fail-shake/);
  assert.match(statusCss, /@keyframes ag-status-check-draw/);
  assert.match(statusCss, /prefers-reduced-motion: reduce/);
  assert.match(indicators, /if \(swarmCount <= 0 && subagentCount <= 0\) return null;/);
});

test("topbar subagent indicator is scoped to the active session family and associated session", () => {
  assert.match(topBar, /scopedSubagentsForSession\(activeSessionFamily, selectedSession\?\.id \?\? null/);
  assert.match(topBar, /summarizeSubagentIndicatorStates/);
  assert.match(topBar, /subagentState=\{liveSubagentState\}/);
  assert.doesNotMatch(topBar, /for \(const session of Array\.isArray\(sessionsWithSelection\)/);
  assert.doesNotMatch(topBar, /reconcileSubagentStatus/);
  assert.match(appShell, /scopedSubagentsForSession\(activeSessionFamily, selectedSession\?\.id \?\? null/);
  assert.doesNotMatch(appShell, /familyIds\.has\(session\.id\) \|\| active/);
  assert.match(appShell, /if \(!workPanelSubagents\.some\(\(item\) => item\.id === sessionId\)\) return;/);
  assert.match(fileOps, /if \(hasSubagentWorkScope === false\) return;/);
  assert.match(fileOps, /hasSubagentWorkScope !== false/);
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

test("subagent work panel opens normal chat sessions and drops raw payload UI", () => {
  assert.match(subagentPanel, /data-subagent-work-panel="true"/);
  assert.match(subagentPanel, /data-subagent-work-card=\{session\.id\}/);
  assert.match(subagentPanel, /data-subagent-open-session="true"/);
  assert.match(subagentPanel, /onClick=\{\(\) => onOpenSession\?\.\(session\.id\)\}/);
  assert.doesNotMatch(subagentPanel, /fetch\(/);
  assert.doesNotMatch(subagentPanel, /setInterval/);
  assert.doesNotMatch(subagentPanel, /data-subagent-work-entry/);
  assert.doesNotMatch(subagentPanel, /data-subagent-work-detail/);
});

test("TopbarLiveWorkIndicators renders all four SVG states with accessible labels", () => {
  for (const state of ["running", "paused", "failed", "completed"]) {
    const html = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
      swarmCount: 0,
      subagentCount: 1,
      subagentState: state,
      locale: "zh-CN",
      onOpenSwarm: () => {},
      onOpenSubagents: () => {},
    }));
    assert.match(html, /data-topbar-live-work="subagents"/);
    assert.match(html, new RegExp(`data-live-work-state="${state}"`));
    assert.match(html, new RegExp(`ag-status-glyph is-${state}`));
    assert.match(html, /aria-label="子代理 · 1 个/);
    assert.match(html, /title="子代理 · 1 个/);
    assert.doesNotMatch(html, /ag-live-work-ring/);
  }
});

test("TopbarLiveWorkIndicators renders nothing for unrelated sessions with zero scoped subagents", () => {
  const html = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 0,
    subagentCount: 0,
    locale: "zh-CN",
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  assert.equal(html, "");
});

test("TopbarLiveWorkIndicators keeps swarm + subagent counts and state badges", () => {
  const html = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 2,
    subagentCount: 3,
    swarmState: "running",
    subagentState: "failed",
    locale: "en",
    mobile: true,
    swarmCurrent: true,
    subagentsCurrent: true,
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  assert.match(html, /data-topbar-live-work="swarm"/);
  assert.match(html, /data-live-work-state="failed"/);
  assert.match(html, /ag-live-work-count/);
  assert.match(html, /ag-live-work-btn is-mobile is-failed is-current/);
  assert.match(html, /data-status-variant="dot"/);
  assert.match(html, /M12 8V4H8/);
  assert.match(html, /ag-live-work-label/);
  assert.match(html, /Subagent work · 3 failed/);
});
