"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jiti = require("jiti").createJiti(__filename, { tsconfigPaths: true });
const { createNativeChatViewEngine } = jiti("../../lib/native-chat-view-engine.ts");

const root = path.resolve(__dirname, "../..");
const runtimeSrc = fs.readFileSync(path.join(root, "lib/enhancements-runtime/composer-and-chat.ts"), "utf8");

test("unchanged foreground uses zero polling intervals; session/run transitions still reconcile", () => {
  assert.doesNotMatch(runtimeSrc, /mainSyncIntervalId\s*=\s*addManagedInterval/);
  assert.match(runtimeSrc, /getChatViewEng\(\)\?\.runLifecycleReconcile/);

  const eng = createNativeChatViewEngine();
  let running = false;
  let lastRecordedRunningState = false;
  let observedSessionId = "first";
  let autoLoadEarlierTriggered = false;
  let sid = "first";
  let full = 0;
  let metrics = 0;
  let terminal = 0;
  let notifications = 0;

  const reconcile = (reason) => eng.runLifecycleReconcile(reason, {
    doc: { visibilityState: "visible" },
    isDisposed: () => false,
    isLoginPage: () => false,
    isChatSessionRunning: () => running,
    getLastRecordedRunningState: () => lastRecordedRunningState,
    setLastRecordedRunningState: (v) => { lastRecordedRunningState = v; },
    getObservedSessionId: () => observedSessionId,
    setObservedSessionId: (s) => { observedSessionId = s; },
    setAutoLoadEarlierTriggered: (v) => { autoLoadEarlierTriggered = v; },
    getCurrentSessionId: () => sid,
    isPluginEnabled: () => false,
    notifyChatStreamingEnded: () => { notifications += 1; },
    scheduleCurrentSessionMetrics: () => { metrics += 1; },
    refreshQuickActionSelection: () => {},
    handleSessionSwitchLiveCleanup: () => {},
    syncAllTaskToolAutoCollapse: () => {},
    syncComposerMarkdownFormat: () => {},
    syncComposerModes: () => {},
    syncComposerQueuePanel: () => {},
    scheduleTerminalSyncCheck: () => { terminal += 1; },
    syncComposerDraftSessionContext: () => {},
    scheduleDomSync: () => { full += 1; },
  });

  reconcile("session-data");
  assert.equal(full, 0, "unchanged session-data event must not trigger full DOM scan");

  running = true;
  reconcile("session-data");
  assert.equal(full, 1);

  running = false;
  reconcile("session-data");
  assert.equal(full, 2);
  assert.equal(notifications, 1);
  assert.ok(metrics >= 2);

  sid = "second";
  reconcile("session-data");
  assert.equal(full, 3);
  assert.equal(terminal, 1);
});
