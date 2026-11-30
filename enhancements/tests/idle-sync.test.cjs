const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = process.env.PI_PERF_SOURCE_ROOT ? path.resolve(process.env.PI_PERF_SOURCE_ROOT) : path.resolve(__dirname, "../..");
const src = fs.readFileSync(path.join(root, "enhancements/modules/06-chat-view-and-tool-cards.js"), "utf8");
const start = src.indexOf("  let mainSyncIntervalId = null;");
const end = src.indexOf("  activeCleanups.push(() => {", start);

test("unchanged foreground uses zero polling intervals; session/run transitions still reconcile", () => {
  assert.ok(start >= 0 && end > start, "event-driven lifecycle block must exist in module 06");
  let running = false;
  let sid = "first";
  let full = 0;
  let metrics = 0;
  let terminal = 0;
  let intervals = 0;
  const listeners = new Map();
  const context = {
    isDisposed: false,
    autoLoadEarlierTriggered: false,
    document: { visibilityState: "visible" },
    observedSessionId: sid,
    addManagedInterval: () => { intervals += 1; },
    addManagedListener: (_target, evt, fn) => {
      const list = listeners.get(evt) || [];
      list.push(fn);
      listeners.set(evt, list);
    },
    isLoginPage: () => false,
    isChatSessionRunning: () => running,
    scheduleCurrentSessionMetrics: () => { metrics += 1; },
    getCurrentSessionId: () => sid,
    getActiveSessionId: () => sid,
    handleSessionSwitchLiveCleanup() {},
    syncAllTaskToolAutoCollapse() {},
    syncComposerMarkdownFormat() {},
    syncComposerModes() {},
    syncComposerQueuePanel() {},
    scheduleTerminalSyncCheck: () => { terminal += 1; },
    syncComposerDraftSessionContext() {},
    scheduleDomSync: () => { full += 1; },
    setProjectStatusMonitoring() {},
    syncProjectStatusIndicators() {},
    refreshProjectInteractions() {},
    syncSessionItemCompact() {},
    syncMinimapEnhancements() {},
    notifyChatStreamingEnded() {},
    isPluginEnabled: () => false,
    window: {},
  };
  vm.runInNewContext(src.slice(start, end), context);
  assert.equal(intervals, 0, "idle 800ms polling interval must remain retired");
  const emit = (evt, detail) => {
    for (const fn of listeners.get(evt) || []) fn({ detail });
  };
  emit("pi-native-session-data-change", { sessionId: sid });
  assert.equal(full, 0, "unchanged session-data event must not trigger full DOM scan");
  running = true;
  emit("pi-native-session-data-change", { sessionId: sid });
  assert.equal(full, 1);
  running = false;
  emit("pi-native-session-data-change", { sessionId: sid });
  assert.equal(full, 2);
  assert.ok(metrics >= 2);
  sid = "second";
  emit("pi-native-session-data-change", { sessionId: sid });
  assert.equal(full, 3);
  assert.equal(terminal, 1);
  console.log(JSON.stringify({ idleIntervals: intervals, unchangedDataScans: 0, lifecycleScans: full, terminalChecks: terminal }));
});
