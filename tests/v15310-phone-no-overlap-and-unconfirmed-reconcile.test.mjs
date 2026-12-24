import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "./PhoneScreenPanel.css": "next/dist/compiled/server-only/empty.js",
  },
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { PhoneScreenPanel } = await jiti.import("../components/PhoneScreenPanel.tsx");
const { ComposerQueue } = await jiti.import("../components/ComposerQueue.tsx");
const { selectVisibleRetainedSubmissions } = await jiti.import("../lib/composer-queue-identity.ts");

test("PhoneScreenPanel eliminates position:absolute overlap pill and moves status dot + toggle into AppShellRightPanelTabs", async () => {
  const [panelCss, panelTsx, appShell, rightTabs] = await Promise.all([
    readFile(new URL("../components/PhoneScreenPanel.css", import.meta.url), "utf8"),
    readFile(new URL("../components/PhoneScreenPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/AppShellRightPanelTabs.tsx", import.meta.url), "utf8"),
  ]);

  // No position:absolute floating collapsed pill overlapping the phone screen
  assert.doesNotMatch(panelCss, /\.phone-screen-rail-collapsed\b/);
  assert.doesNotMatch(panelTsx, /phone-screen-rail-collapsed/);

  // Controlled stage-only mode renders zero buttons inside the phone panel when collapsed
  const collapsedHtml = renderToStaticMarkup(React.createElement(PhoneScreenPanel, {
    active: true,
    locale: "zh-CN",
    controlsOpen: false,
    hideInlineToggle: true,
  }));
  assert.match(collapsedHtml, /phone-screen-stage/);
  assert.doesNotMatch(collapsedHtml, /phone-screen-rail/);
  assert.doesNotMatch(collapsedHtml, /data-phone-controls-toggle/);

  // Expanded mode places vertical rail cleanly alongside stage as a flex sibling
  const expandedHtml = renderToStaticMarkup(React.createElement(PhoneScreenPanel, {
    active: true,
    locale: "zh-CN",
    controlsOpen: true,
    hideInlineToggle: true,
  }));
  assert.match(expandedHtml, /data-phone-controls-open="true"/);
  assert.match(expandedHtml, /data-phone-controls-state="expanded"/);
  assert.match(expandedHtml, /class="phone-screen-rail"/);

  // AppShell wires controlled props to PhoneScreenPanel and header status/toggle to AppShellRightPanelTabs
  assert.match(appShell, /controlsOpen=\{phoneControlsOpen\}/);
  assert.match(appShell, /onControlsOpenChange=\{handlePhoneControlsOpenChange\}/);
  assert.match(appShell, /onStatusChange=\{setPhoneScreenStatus\}/);
  assert.match(appShell, /hideInlineToggle/);
  assert.match(appShell, /isPhoneTabActive:\s*activeFileTabId === PHONE_SCREEN_WORK_TAB_ID/);

  // AppShellRightPanelTabs renders status dot and toggle button inside right-panel header when phone tab is active
  assert.match(rightTabs, /isPhoneTabActive/);
  assert.match(rightTabs, /data-phone-status-dot="true"/);
  assert.match(rightTabs, /data-phone-controls-toggle="true"/);
});

test("selectVisibleRetainedSubmissions auto-reconciles delivered uncertain/unconfirmed backups while preserving undelivered ones", async () => {
  const sid = "01a29851-0951-7612-9f8e-cd83f567580b";
  const deliveredUncertain = {
    requestId: "req-uncertain-delivered",
    sessionId: sid,
    message: "衣服一定是买全新的。",
    streamingBehavior: "followUp",
    status: "uncertain",
    createdAt: 1_700_000_000_000,
  };
  const deliveredUnconfirmed = {
    requestId: "req-unconfirmed-delivered",
    sessionId: sid,
    message: "核对订单状态",
    streamingBehavior: "steer",
    status: "unconfirmed",
    createdAt: 1_700_000_010_000,
  };
  const undeliveredUncertain = {
    requestId: "req-uncertain-pending",
    sessionId: sid,
    message: "这条确实还没发出",
    streamingBehavior: "followUp",
    status: "uncertain",
    createdAt: 1_700_000_020_000,
  };

  const reconciledOut = [];
  const visible = selectVisibleRetainedSubmissions({
    sessionId: sid,
    retainedSubmissions: [deliveredUncertain, deliveredUnconfirmed, undeliveredUncertain],
    nativeRequestIds: [],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "衣服一定是买全新的。", timestamp: 1_700_000_050_000, hasAssistantReplyAfter: true },
      { text: "核对订单状态", timestamp: 1_700_000_012_000, hasAssistantReplyAfter: false },
    ],
    optimistic: [],
    isRecalled: () => false,
    reconciledOut,
  });

  // Delivered uncertain & unconfirmed backups auto-reconcile; genuinely undelivered backup stays visible
  assert.deepEqual(visible.map((r) => r.requestId), ["req-uncertain-pending"]);
  assert.deepEqual(reconciledOut.sort(), ["req-uncertain-delivered", "req-unconfirmed-delivered"]);

  // SSR render of ComposerQueue completely hides delivered uncertain backup (01a29851 repro)
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: sid,
    isStreaming: false,
    queuedMessages: { steering: [], followUp: [] },
    retainedSubmissions: [deliveredUncertain],
    deliveredRequestIds: [],
    deliveredUserMessages: [
      { text: "衣服一定是买全新的。", timestamp: 1_700_000_050_000, hasAssistantReplyAfter: true },
    ],
  }));
  assert.match(html, /\bhidden=""/);
  assert.doesNotMatch(html, /衣服一定是买全新的|发送待确认/);

  // ComposerQueue releases persisted local backup once reconciled by deliveredUserMessages
  const cqSrc = await readFile(new URL("../components/ComposerQueue.tsx", import.meta.url), "utf8");
  assert.match(cqSrc, /markDeliveredTextReconciled\(sessionId,\s*reqId\)/);
  assert.match(cqSrc, /releasePromptSubmission\(reqId,\s*sessionId/);
});

test("AgentSessionWrapper does not block recall on non-Durable Pi sessions when Sidecar is offline", async () => {
  const wrapper = await readFile(new URL("../lib/rpc-manager/AgentSessionWrapper.ts", import.meta.url), "utf8");

  // Terminal local receipts return already_loaded before consulting Sidecar
  assert.match(wrapper, /if \(receipt\.status === "committed" \|\| receipt\.status === "handoff"\)\s*\{\s*return \{\s*version: 2,\s*recalled: false,\s*status: "already_loaded"/);

  // Offline Sidecar fail-closed uncertain error is gated strictly by isDurableSubmissionOrSession
  assert.match(wrapper, /const isDurableSubmissionOrSession =[\s\S]*?this\.activeSidecarRequestIds\.has\(requestId\)[\s\S]*?this\.durableRunActive[\s\S]*?this\.durableBridge !== null/);
  assert.match(wrapper, /if \(!submission \|\| !submission\.ok\)\s*\{\s*if \(isDurableSubmissionOrSession\)\s*\{\s*return \{[\s\S]*?status: "uncertain"[\s\S]*?无法确认 Sidecar 排队状态，未执行撤销/);
});

test("v1.53.10 SemVer metadata stays synchronized across all 4 release files", async () => {
  const [pkgRaw, manifestRaw, changelog, releaseDoc] = await Promise.all([
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../enhancements/modules/manifest.json", import.meta.url), "utf8"),
    readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/releases/v1.53.10.md", import.meta.url), "utf8"),
  ]);
  const pkg = JSON.parse(pkgRaw);
  const manifest = JSON.parse(manifestRaw);
  assert.match(pkg.version, /^1\.53\.1\d+$|^1\.53\.[2-9]\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.edition, `koxir-standalone-${pkg.version}`);
  assert.match(changelog, /^## \[1\.53\.10\]/m);
  assert.match(releaseDoc, /^# Release v1\.53\.10/m);
});
