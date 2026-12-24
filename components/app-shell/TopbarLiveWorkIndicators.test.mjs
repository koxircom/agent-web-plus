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
const { summarizeSubagentStatuses } = await jiti.import("../../lib/subagent-status-indicator.ts");

const indicators = await readFile(new URL("./TopbarLiveWorkIndicators.tsx", import.meta.url), "utf8");
const topBar = await readFile(new URL("./AppShellTopBar.tsx", import.meta.url), "utf8");
const appShell = await readFile(new URL("../AppShell.tsx", import.meta.url), "utf8");
const subagentPanel = await readFile(new URL("../SubagentWorkPanel.tsx", import.meta.url), "utf8");
const fileOps = await readFile(new URL("./useAppShellFileAndTrustOps.ts", import.meta.url), "utf8");
const liveWorkCss = await readFile(new URL("../../app/live-work.css", import.meta.url), "utf8");
const statusCss = await readFile(new URL("../../app/subagent-status.css", import.meta.url), "utf8");

test("topbar activity indicators use compact multi-bucket dots + capsule tooltip instead of rotating ring", () => {
  assert.match(indicators, /data-topbar-live-work="swarm"/);
  assert.match(indicators, /data-topbar-live-work="subagents"/);
  assert.match(indicators, /data-live-work-state=\{pillModel\.primaryState\}/);
  assert.match(indicators, /SubagentStatusGlyph/);
  assert.match(indicators, /ag-live-work-status/);
  assert.match(indicators, /ag-live-work-tooltip/);
  assert.doesNotMatch(indicators, /ag-live-work-ring/);
  assert.doesNotMatch(liveWorkCss, /ag-live-work-ring/);
  assert.doesNotMatch(liveWorkCss, /ag-live-work-spin/);
  assert.match(liveWorkCss, /\.ag-live-work-status/);
  assert.match(liveWorkCss, /\.ag-subagent-pill-num[^}]*font-variant-numeric: tabular-nums/);
  assert.match(liveWorkCss, /\.ag-live-work-btn\.is-neutral/);
  assert.match(liveWorkCss, /\.ag-live-work-tooltip[^}]*border-radius: 9999px/);
  assert.match(liveWorkCss, /\.ag-live-work-btn\.is-mobile[^}]*align-self: center/);
  assert.match(indicators, /\{pillModel\.tooltip\}/);
  assert.match(liveWorkCss, /rgba\(226, 229, 236, 0\.78\)/);
  assert.doesNotMatch(liveWorkCss, /color: #4ade80/);
  assert.doesNotMatch(liveWorkCss, /color: #60a5fa/);
  assert.match(statusCss, /@keyframes ag-status-bar-pulse/);
  assert.match(statusCss, /@keyframes ag-status-pause-breathe/);
  assert.match(statusCss, /@keyframes ag-status-fail-shake/);
  assert.match(statusCss, /@keyframes ag-status-check-draw/);
  assert.match(statusCss, /prefers-reduced-motion: reduce/);
  assert.match(indicators, /if \(swarmCount <= 0 && !pillModel\) return null;/);
});

test("topbar subagent indicator is scoped to the active session family and passes full multi-status summary", () => {
  assert.match(topBar, /scopedSubagentsForSession\(activeSessionFamily, selectedSession\?\.id \?\? null/);
  assert.match(topBar, /summarizeSubagentStatuses/);
  assert.match(topBar, /subagentState=\{liveSubagentState\}/);
  assert.match(topBar, /subagentSummary=\{subagentIndicator\}/);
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

test("TopbarLiveWorkIndicators renders mixed-state multi-color count buckets in priority order without native title", () => {
  const interruptedAndDone = summarizeSubagentStatuses(["completed", "interrupted"]);
  const html = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 0,
    subagentCount: interruptedAndDone.count,
    subagentState: interruptedAndDone.state,
    subagentSummary: interruptedAndDone,
    locale: "zh-CN",
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  assert.match(html, /data-topbar-live-work="subagents"/);
  assert.match(html, /data-live-work-count="2"/);
  assert.match(html, /data-live-work-state="paused"/);
  assert.match(html, /data-live-work-mode="buckets"/);
  assert.match(html, /data-tooltip="子代理共 2 个：已中断 1 · 已完成 1"/);
  assert.match(html, /aria-label="子代理共 2 个：已中断 1 · 已完成 1"/);
  assert.doesNotMatch(html, /data-topbar-live-work="subagents"[^>]*title=/);
  assert.doesNotMatch(html, />已暂停</);
  assert.match(html, /data-subagent-bucket="paused" data-subagent-bucket-count="1"/);
  assert.match(html, /data-subagent-bucket="completed" data-subagent-bucket-count="1"/);
  assert.ok(
    html.indexOf('data-subagent-bucket="paused"') < html.indexOf('data-subagent-bucket="completed"'),
    "amber interrupted bucket precedes green completed bucket",
  );

  const fourBuckets = summarizeSubagentStatuses(["completed", "completed", "interrupted", "failed", "running"]);
  const html4 = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 0,
    subagentCount: fourBuckets.count,
    subagentState: fourBuckets.state,
    subagentSummary: fourBuckets,
    locale: "zh-CN",
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  const iRun = html4.indexOf('data-subagent-bucket="running"');
  const iFail = html4.indexOf('data-subagent-bucket="failed"');
  const iAmber = html4.indexOf('data-subagent-bucket="paused"');
  const iDone = html4.indexOf('data-subagent-bucket="completed"');
  assert.ok(iRun > 0 && iRun < iFail && iFail < iAmber && iAmber < iDone, "strict running > failed > amber > completed order");
  assert.match(html4, /data-tooltip="子代理共 5 个：运行中 1 · 已失败 1 · 已中断 1 · 已完成 2"/);
});

test("TopbarLiveWorkIndicators converges all-completed history into a low-noise neutral [robot N] button without colored dots", () => {
  const allDone = summarizeSubagentStatuses(["completed", "completed"]);
  const html = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 0,
    subagentCount: allDone.count,
    subagentState: allDone.state,
    subagentSummary: allDone,
    locale: "zh-CN",
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  assert.match(html, /data-topbar-live-work="subagents"/);
  assert.match(html, /data-live-work-mode="neutral"/);
  assert.match(html, /ag-subagent-pill is-completed is-neutral/);
  assert.match(html, /ag-subagent-pill-total[^>]*>2</);
  assert.doesNotMatch(html, /data-subagent-bucket=/);
  assert.doesNotMatch(html, /ag-status-glyph/);
  assert.match(html, /data-tooltip="子代理共 2 个：已完成 2"/);
});

test("TopbarLiveWorkIndicators renders single running, single interrupted, and hides when count is zero", () => {
  const empty = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 0,
    subagentCount: 0,
    locale: "zh-CN",
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  assert.equal(empty, "");

  const singleRun = summarizeSubagentStatuses(["running"]);
  const runHtml = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 0,
    subagentCount: singleRun.count,
    subagentState: singleRun.state,
    subagentSummary: singleRun,
    locale: "zh-CN",
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  assert.match(runHtml, /data-live-work-mode="buckets"/);
  assert.match(runHtml, /data-subagent-bucket="running" data-subagent-bucket-count="1"/);
  assert.match(runHtml, /data-tooltip="子代理共 1 个：运行中 1"/);

  const singleInt = summarizeSubagentStatuses(["aborted"]);
  const intHtml = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 0,
    subagentCount: singleInt.count,
    subagentState: singleInt.state,
    subagentSummary: singleInt,
    locale: "zh-CN",
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  assert.match(intHtml, /data-subagent-bucket="paused" data-subagent-bucket-count="1"/);
  assert.match(intHtml, /data-tooltip="子代理共 1 个：已中断 1"/);
  assert.doesNotMatch(intHtml, /已暂停/);
});

test("TopbarLiveWorkIndicators keeps swarm + mobile subagent compatibility", () => {
  const failed3 = summarizeSubagentStatuses(["failed", "failed", "failed"]);
  const html = renderToStaticMarkup(React.createElement(TopbarLiveWorkIndicators, {
    swarmCount: 2,
    subagentCount: 3,
    swarmState: "running",
    subagentState: "failed",
    subagentSummary: failed3,
    locale: "en",
    mobile: true,
    swarmCurrent: true,
    subagentsCurrent: true,
    onOpenSwarm: () => {},
    onOpenSubagents: () => {},
  }));
  assert.match(html, /data-topbar-live-work="swarm"/);
  assert.match(html, /data-live-work-state="failed"/);
  assert.match(html, /ag-live-work-btn is-mobile ag-subagent-pill is-failed is-current/);
  assert.match(html, /data-status-variant="dot"/);
  assert.match(html, /M12 8V4H8/);
  assert.match(html, /Subagents \(3\): 3 failed/);
});

test("TopbarLiveWorkIndicators closes portal tooltip on non-resize and sibling layout shifts via ResizeObserver + MutationObserver", () => {
  assert.match(indicators, /new ResizeObserver\(/);
  assert.match(indicators, /new MutationObserver\(/);
  assert.match(indicators, /tooltip\.anchor\.parentElement/);
  assert.match(indicators, /tooltip\.anchor\.closest\("\.ag-topbar-bar"\)/);
  assert.match(indicators, /tooltip\.anchor\.closest\('\[data-mobile-toolbar="true"\]'\)/);
  assert.doesNotMatch(indicators, /\.app-topbar/);
  assert.match(indicators, /resizeObserver\?\.disconnect\(\)/);
  assert.match(indicators, /mutationObserver\?\.disconnect\(\)/);
  assert.match(indicators, /\}, \[tooltip, hasPillModel, pillTooltipText\]\);/);
});
