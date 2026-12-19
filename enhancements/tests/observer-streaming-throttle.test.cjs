"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jiti = require("jiti").createJiti(__filename, { tsconfigPaths: true });
const { createDomMutationClassifier, createDomSchedulerController, initSidebarObserverController } = jiti("../../lib/native-chat-view-engine.ts");
const { isEditorLocalTextOrNodeMutation } = jiti("../../lib/enhancements-runtime/composer-and-chat.ts");
const COMPOSER_CHAT_SOURCE = fs.readFileSync(path.join(__dirname, "../../lib/enhancements-runtime/composer-and-chat.ts"), "utf8");
assert.match(COMPOSER_CHAT_SOURCE, /STREAMING_DOM_SYNC_THROTTLE_MS/);

function createFakeElement(tagName, opts = {}) {
  const attrs = new Map(Object.entries(opts.attrs || {}));
  const classes = new Set(opts.classes || []);
  const children = [];
  const el = {
    nodeType: 1,
    nodeName: String(tagName || "DIV").toUpperCase(),
    tagName: String(tagName || "DIV").toUpperCase(),
    parentElement: null,
    children,
    classList: {
      contains: (cls) => classes.has(cls),
      add: (cls) => classes.add(cls),
      remove: (cls) => classes.delete(cls),
    },
    getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
    setAttribute: (name, val) => attrs.set(name, String(val)),
    removeAttribute: (name) => attrs.delete(name),
    hasAttribute: (name) => attrs.has(name),
    appendChild(child) {
      child.parentElement = el;
      children.push(child);
      return child;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    matches(selector) {
      return matchesSimpleSelectorList(el, selector);
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.nodeType === 1 && matchesSimpleSelectorList(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(selector) {
      for (const child of children) {
        if (child.nodeType !== 1) continue;
        if (matchesSimpleSelectorList(child, selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (child.nodeType !== 1) continue;
          if (matchesSimpleSelectorList(child, selector)) out.push(child);
          walk(child);
        }
      };
      walk(el);
      return out;
    },
  };
  return el;
}

function createFakeTextNode(text, parentElement = null) {
  return {
    nodeType: 3,
    nodeName: "#text",
    nodeValue: text,
    parentElement,
  };
}

function matchesSinglePart(el, part) {
  if (!el || el.nodeType !== 1) return false;
  let rest = part.trim();
  if (!rest) return false;

  // Tag prefix
  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
  if (tagMatch) {
    if (el.nodeName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }

  // Class tokens & attribute selectors
  const tokenRe = /(\.[a-zA-Z0-9_-]+|\[[^\]=]+(?:=(?:"[^"]*"|'[^']*'|[^\]]+))?\])/g;
  let m;
  let consumed = 0;
  while ((m = tokenRe.exec(rest)) !== null) {
    consumed += m[0].length;
    const tok = m[0];
    if (tok.startsWith(".")) {
      if (!el.classList.contains(tok.slice(1))) return false;
    } else if (tok.startsWith("[")) {
      const inner = tok.slice(1, -1);
      const eqIdx = inner.indexOf("=");
      if (eqIdx === -1) {
        if (!el.hasAttribute(inner.trim())) return false;
      } else {
        const attrName = inner.slice(0, eqIdx).trim();
        const rawVal = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
        if (el.getAttribute(attrName) !== rawVal) return false;
      }
    }
  }
  return consumed === rest.length;
}

function matchesSelector(el, selector) {
  const parts = selector.trim().split(/\s+/);
  if (parts.length === 0) return false;
  if (!matchesSinglePart(el, parts[parts.length - 1])) return false;
  if (parts.length === 1) return true;
  let cur = el.parentElement;
  let idx = parts.length - 2;
  while (cur && idx >= 0) {
    if (cur.nodeType === 1 && matchesSinglePart(cur, parts[idx])) {
      idx--;
    }
    cur = cur.parentElement;
  }
  return idx < 0;
}

function matchesSimpleSelectorList(el, selectorList) {
  return String(selectorList || "")
    .split(",")
    .some((sel) => matchesSelector(el, sel));
}

function createHarness({ mountChatInitially = true, mountSidebarInitially = true } = {}) {
  let now = 1000;
  let nextTimerId = 1;
  let nextRafId = 1;
  const timers = new Map();
  const rafs = new Map();
  const observers = [];

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.target = null;
      this.options = null;
      this.disconnected = false;
      this.observeHistory = [];
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      this.disconnected = false;
      this.observeHistory.push({ target, options });
    }
    disconnect() {
      this.disconnected = true;
      this.target = null;
    }
    trigger(records) {
      if (this.disconnected) return;
      this.callback(records, this);
    }
  }

  const docEl = createFakeElement("html");
  const body = createFakeElement("body");
  docEl.appendChild(body);

  const chatContent = createFakeElement("div", { classes: ["chat-content"] });
  const sidebarContainer = createFakeElement("aside", { classes: ["sidebar-container"] });
  if (mountChatInitially) body.appendChild(chatContent);
  if (mountSidebarInitially) body.appendChild(sidebarContainer);

  const syncCalls = [];
  const sidebarSyncCalls = [];
  let runningFlag = false;
  const activeCleanups = [];

  const FakeDate = class extends Date {
    static now() {
      return now;
    }
  };

  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { id, fn, at: now + Math.max(0, Number(ms) || 0) });
    return id;
  };
  const clearTimeoutFn = (id) => { timers.delete(id); };
  const rafFn = (fn) => {
    const id = nextRafId++;
    rafs.set(id, { id, fn, at: now + 16 });
    return id;
  };
  const cancelRafFn = (id) => { rafs.delete(id); };
  const docObj = {
    documentElement: docEl,
    body,
    activeElement: null,
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
  };
  const STREAMING_DOM_SYNC_THROTTLE_MS = 140;
  const STREAMING_SETTLE_DELAY_MS = 200;
  const clf = createDomMutationClassifier({
    doc: docObj,
    getChatContentContainer: () => docEl.querySelector(".chat-content"),
    isChatSessionRunning: () => runningFlag,
    isEditorLocalTextOrNodeMutationFn: isEditorLocalTextOrNodeMutation,
    streamingDomSignalSelector: '[data-streaming="true"], .animate-pulse',
    nowFn: () => now,
  });
  const domCtrl = createDomSchedulerController({
    win: { addEventListener() {}, removeEventListener() {} },
    document: docObj,
    activeCleanups,
    isDisposed: () => false,
    getIsMutatingInternally: () => false,
    setHasDeferredSync: () => {},
    isChatStreamingActive: (c) => clf.isChatStreamingActive(c),
    getChatContentContainer: () => docEl.querySelector(".chat-content"),
    classifyChatMutations: (m, c) => clf.classifyChatMutations(m, c),
    runAllSyncOperations: (scope) => { syncCalls.push({ at: now, scope: scope || "full" }); },
    resetStreamingBurst: () => clf.resetStreamingBurst(),
    refreshQuickActionSelection: () => {},
    streamingThrottleMs: STREAMING_DOM_SYNC_THROTTLE_MS,
    idleDebounceMs: 120,
    streamingSettleDelayMs: STREAMING_SETTLE_DELAY_MS,
    MutationObserverCtor: FakeMutationObserver,
    requestAnimationFrameFn: rafFn,
    cancelAnimationFrameFn: cancelRafFn,
    setTimeoutFn,
    clearTimeoutFn,
    nowFn: () => now,
  });
  domCtrl.initChatObserver();
  const sideCtrl = initSidebarObserverController({
    document: docObj,
    activeCleanups,
    MutationObserverCtor: FakeMutationObserver,
    isMutatingInternally: () => false,
    hasRelevantSidebarStructureChange: (m) => clf.hasRelevantSidebarStructureChange(m),
    scheduleSidebarRowsSync: (() => {
      let pendingSidebarRaf = null;
      return () => {
        if (pendingSidebarRaf !== null) return;
        pendingSidebarRaf = rafFn(() => {
          pendingSidebarRaf = null;
          sidebarSyncCalls.push({ at: now, fn: "compact" });
        });
      };
    })(),
  });
  const testExports = {
    chatObserver: () => domCtrl.getChatObserver(),
    sidebarObserver: () => sideCtrl?.getObserver?.() ?? null,
    sidebarObservedTarget: () => sideCtrl?.getObservedTarget?.() ?? null,
    notifyChatStreamingEnded: () => domCtrl.notifyChatStreamingEnded(),
    scheduleDomSync: (s) => domCtrl.scheduleDomSync(s),
    getMutationSyncScope: (m, c) => clf.getMutationSyncScope(m, c),
    hasRelevantSidebarStructureChange: (m) => clf.hasRelevantSidebarStructureChange(m),
    isChatStreamingActive: (c) => clf.isChatStreamingActive(c),
    STREAMING_DOM_SYNC_THROTTLE_MS,
    STREAMING_SETTLE_DELAY_MS,
  };

  function flushNextDueUntil(targetTime) {
    while (true) {
      let earliest = null;
      let kind = null;
      for (const t of timers.values()) {
        if (t.at <= targetTime && (!earliest || t.at < earliest.at)) {
          earliest = t;
          kind = "timer";
        }
      }
      for (const r of rafs.values()) {
        if (r.at <= targetTime && (!earliest || r.at < earliest.at)) {
          earliest = r;
          kind = "raf";
        }
      }
      if (!earliest) break;
      now = earliest.at;
      if (kind === "timer") {
        timers.delete(earliest.id);
      } else {
        rafs.delete(earliest.id);
      }
      earliest.fn(now);
    }
    now = Math.max(now, targetTime);
  }

  return {
    docEl,
    body,
    chatContent,
    sidebarContainer,
    syncCalls,
    sidebarSyncCalls,
    activeCleanups,
    exports: testExports,
    getNow: () => now,
    setRunning: (val) => {
      runningFlag = Boolean(val);
    },
    advanceBy: (ms) => flushNextDueUntil(now + ms),
    flushRafOnly: () => {
      const pending = Array.from(rafs.values());
      rafs.clear();
      for (const r of pending) {
        now = Math.max(now, r.at);
        r.fn(now);
      }
    },
    getPendingTimerCount: () => timers.size,
    getPendingRafCount: () => rafs.size,
  };
}

test("chatObserver throttles 100 rapid streaming mutations with rAF + >=120ms gate and runs final full convergence after stream ends", () => {
  const h = createHarness();
  const assistantMsg = createFakeElement("div", {
    attrs: { "data-message-role": "assistant", "data-streaming": "true" },
  });
  const msgText = createFakeElement("div", {
    attrs: { "data-message-text": "true" },
  });
  const mdBody = createFakeElement("div", { classes: ["markdown-body"] });
  const p = createFakeElement("p");
  const textNode = createFakeTextNode("token-0", p);
  p.appendChild(textNode);
  mdBody.appendChild(p);
  msgText.appendChild(mdBody);
  assistantMsg.appendChild(msgText);
  h.chatContent.appendChild(assistantMsg);

  const chatObs = h.exports.chatObserver();
  assert.ok(chatObs, "chatObserver must be initialized");
  assert.ok(h.exports.STREAMING_DOM_SYNC_THROTTLE_MS >= 120, "streaming throttle must be >= 120ms");

  // Simulate 100 rapid streaming mutations (mix of characterData & micro-DOM childList tokens) over 400ms (every 4ms)
  for (let i = 0; i < 100; i++) {
    if (i % 2 === 0) {
      chatObs.trigger([{ type: "characterData", target: textNode }]);
    } else {
      const span = createFakeElement("span");
      span.appendChild(createFakeTextNode(`tok-${i}`, span));
      chatObs.trigger([
        {
          type: "childList",
          target: p,
          addedNodes: [span],
          removedNodes: [],
        },
      ]);
    }
    h.advanceBy(4);
  }

  const duringStreamingCalls = h.syncCalls.slice();
  assert.ok(
    duringStreamingCalls.length <= 4,
    `expected <= 4 coalesced scans for 100 streaming mutations over 400ms, got ${duringStreamingCalls.length}`
  );
  assert.ok(
    duringStreamingCalls.every((c) => c.scope === "chat-text"),
    `streaming micro-mutations must never trigger full scans during active streaming: ${JSON.stringify(duringStreamingCalls)}`
  );
  for (let i = 1; i < duringStreamingCalls.length; i++) {
    const gap = duringStreamingCalls[i].at - duringStreamingCalls[i - 1].at;
    assert.ok(gap >= 120, `expected >= 120ms gap between streaming scans, got ${gap}ms`);
  }

  // End streaming (attribute cleared + streaming ended signal)
  assistantMsg.removeAttribute("data-streaming");
  h.exports.notifyChatStreamingEnded();
  h.advanceBy(32);

  assert.equal(
    h.syncCalls.length,
    duringStreamingCalls.length + 1,
    "streaming end must trigger exactly one final convergence scan"
  );
  assert.equal(h.syncCalls[h.syncCalls.length - 1].scope, "full", "final convergence scan must be full scope");

  // No trailing phantom scans after convergence
  h.advanceBy(500);
  assert.equal(h.syncCalls.length, duringStreamingCalls.length + 1, "no extra scans should run after convergence");
});

test("chatObserver filters 100 pure characterData streaming mutations to 0 mid-stream scans and converges once on stream end", () => {
  const h = createHarness();
  const assistantMsg = createFakeElement("div", {
    attrs: { "data-message-role": "assistant", "data-streaming": "true" },
  });
  const msgText = createFakeElement("div", { attrs: { "data-message-text": "true" } });
  const textNode = createFakeTextNode("hello", msgText);
  msgText.appendChild(textNode);
  assistantMsg.appendChild(msgText);
  h.chatContent.appendChild(assistantMsg);

  const chatObs = h.exports.chatObserver();
  for (let i = 0; i < 100; i++) {
    chatObs.trigger([{ type: "characterData", target: textNode }]);
    h.advanceBy(3);
  }

  assert.equal(h.syncCalls.length, 0, "pure characterData streaming mutations must be filtered without scanning DOM");

  // Stream finishes without explicit notify: settle watcher must detect stream end and execute 1 full convergence
  assistantMsg.removeAttribute("data-streaming");
  h.advanceBy(h.exports.STREAMING_SETTLE_DELAY_MS + 30);

  assert.equal(h.syncCalls.length, 1, "settle watcher must run exactly 1 convergence sync after streaming stops");
  assert.equal(h.syncCalls[0].scope, "full");
});

test("chatObserver auto-detects high-frequency burst without explicit streaming attribute and converges cleanly", () => {
  const h = createHarness();
  const assistantMsg = createFakeElement("div", { attrs: { "data-message-role": "assistant" } });
  const mdBody = createFakeElement("div", { classes: ["markdown-body"] });
  assistantMsg.appendChild(mdBody);
  h.chatContent.appendChild(assistantMsg);

  const chatObs = h.exports.chatObserver();
  for (let i = 0; i < 100; i++) {
    const chunk = createFakeElement("p");
    chatObs.trigger([{ type: "childList", target: mdBody, addedNodes: [chunk], removedNodes: [] }]);
    h.advanceBy(5);
  }

  const duringBurstCount = h.syncCalls.length;
  assert.ok(duringBurstCount <= 5, `100 burst mutations over 500ms must coalesce to <=5 scans, got ${duringBurstCount}`);

  // Wait for burst hold + settle window
  h.advanceBy(600);
  assert.equal(h.syncCalls[h.syncCalls.length - 1].scope, "full", "burst end must converge with full sync");
});

test("non-streaming interactive mutations (menu open, dialog open, session switch) stay immediately responsive on next rAF", () => {
  const h = createHarness();
  const chatObs = h.exports.chatObserver();

  // 1. Opening a menu when idle flushes immediately on next rAF (16ms), NOT delayed by 50ms or 150ms
  const menu = createFakeElement("div", { attrs: { role: "menu" } });
  chatObs.trigger([{ type: "childList", target: h.chatContent, addedNodes: [menu], removedNodes: [] }]);
  assert.equal(h.getPendingRafCount(), 1, "interactive menu mutation must schedule immediate rAF");
  assert.equal(h.getPendingTimerCount(), 0, "interactive menu mutation must bypass debounce/throttle setTimeout");
  h.advanceBy(16);
  assert.equal(h.syncCalls.length, 1);
  assert.equal(h.syncCalls[0].scope, "full");

  // 2. Even while streaming is active and a slow throttle timer is pending, opening a dialog preempts immediately
  const assistantMsg = createFakeElement("div", {
    attrs: { "data-message-role": "assistant", "data-streaming": "true" },
  });
  const mdBody = createFakeElement("div", { classes: ["markdown-body"] });
  assistantMsg.appendChild(mdBody);
  h.chatContent.appendChild(assistantMsg);

  chatObs.trigger([{ type: "childList", target: mdBody, addedNodes: [createFakeElement("span")], removedNodes: [] }]);
  assert.equal(h.syncCalls.length, 1, "streaming token stays queued in throttle timer");

  const dialog = createFakeElement("div", { attrs: { role: "dialog" } });
  chatObs.trigger([{ type: "childList", target: h.chatContent, addedNodes: [dialog], removedNodes: [] }]);
  h.advanceBy(16);
  assert.equal(h.syncCalls.length, 2, "urgent dialog open must preempt streaming throttle and flush on next rAF");
  assert.equal(h.syncCalls[1].scope, "full");
});

test("sidebarObserver re-targets to .sidebar-container, filters status-dot/text/attribute churn, and coalesces row changes via rAF", () => {
  const h = createHarness({ mountSidebarInitially: false });
  const sideObs = h.exports.sidebarObserver();
  assert.ok(sideObs, "sidebarObserver must be initialized");
  assert.equal(h.exports.sidebarObservedTarget(), h.docEl, "falls back to documentElement before sidebar mounts");

  // Mount .sidebar-container and create an existing row with status dot
  const listRoot = createFakeElement("div", { attrs: { "data-pi-native-session-list-root": "true" } });
  const existingRow = createFakeElement("div", { classes: ["pi-enh-session-row-host"] });
  const statusDot = createFakeElement("span", { attrs: { "data-pi-native-project-status-dot": "running" } });
  const rowText = createFakeTextNode("Session 1", existingRow);
  existingRow.appendChild(statusDot);
  existingRow.appendChild(rowText);
  listRoot.appendChild(existingRow);
  h.sidebarContainer.appendChild(listRoot);
  h.body.appendChild(h.sidebarContainer);

  // Trigger 100 high-frequency status-dot / attribute / text / in-row updates
  for (let i = 0; i < 100; i++) {
    const mod = i % 4;
    if (mod === 0) {
      sideObs.trigger([{ type: "attributes", target: statusDot, attributeName: "data-pi-native-project-status-dot" }]);
    } else if (mod === 1) {
      sideObs.trigger([{ type: "characterData", target: rowText }]);
    } else if (mod === 2) {
      const spinner = createFakeElement("span", { classes: ["animate-spin"] });
      sideObs.trigger([{ type: "childList", target: existingRow, addedNodes: [spinner], removedNodes: [] }]);
    } else {
      const badge = createFakeElement("span", { attrs: { role: "status" } });
      sideObs.trigger([{ type: "childList", target: listRoot, addedNodes: [badge], removedNodes: [] }]);
    }
  }

  assert.equal(
    h.exports.sidebarObservedTarget(),
    h.sidebarContainer,
    "sidebarObserver must auto re-target to .sidebar-container once mounted"
  );
  h.advanceBy(100);
  assert.equal(h.sidebarSyncCalls.length, 0, "status-dot, attribute, text and in-row mutations must trigger 0 sidebar scans");

  // Now add 10 real session row hosts in one burst -> coalesced via rAF to 1 sidebar sync
  for (let i = 0; i < 10; i++) {
    const newRow = createFakeElement("div", { classes: ["pi-enh-session-row-host"] });
    sideObs.trigger([{ type: "childList", target: listRoot, addedNodes: [newRow], removedNodes: [] }]);
  }
  assert.equal(h.sidebarSyncCalls.length, 0, "sidebar sync should coalesce on rAF rather than running synchronously");
  h.advanceBy(16);
  assert.equal(h.sidebarSyncCalls.length, 1, "10 structural row additions in one frame must coalesce into 1 sync");

  // Cleanup disconnects observers and cancels any pending work
  while (h.activeCleanups.length > 0) {
    h.activeCleanups.pop()();
  }
  assert.equal(h.exports.chatObserver(), null);
  assert.equal(h.exports.sidebarObserver(), null);
});
