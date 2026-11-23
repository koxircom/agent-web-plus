import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path, base = root) => readFileSync(resolve(base, path), "utf8").replaceAll("\r\n", "\n");
const chat = read("components/ChatWindow.tsx");
const sidebar = read("components/SessionSidebar.tsx");
const rpc = read("lib/rpc-manager.ts");
const actions = read("lib/session-read-actions.ts");
const ledger = read("lib/project-status-ledger.ts");
// A sparse review copy reads this unchanged dependency from its verified baseline.
const enhancement = read("enhancements/modules/04-sidebar-and-session-management.js",
  process.env.AWP_9A_UNCHANGED_ROOT || root);

function between(source, start, end) {
  const first = source.indexOf(start);
  const next = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && next > first, "Missing fixture boundary " + start + " / " + end);
  return source.slice(first, next);
}
function execute(context, source) {
  return vm.runInContext(stripTypeScriptTypes(source.replace(/^export /gm, "")), context, {timeout: 1500});
}

function createProducer() {
  const context = vm.createContext({randomUUID, invalidateSessionListCache() {}, recordPiRunStarted() {}});
  execute(context, ledger.slice(ledger.indexOf("type State =")) +
    "\nconst instance = new ProjectStatusLedger(); function getProjectStatusLedger() { return instance; }");
  const handler = execute(context, "(function(event) {\n" +
    between(rpc, '      if (event.type === "agent_start")', "      this.trackActiveToolEvent(event)") + "\n})");
  const instance = execute(context, "instance");
  return function begin(sessionId, {initial = "previous", startFails = false, suppressed = false} = {}) {
    let failedRead = startFails;
    let branch = initial === null ? [] : [{id: initial}];
    const wrapper = {sessionId, inner: {sessionManager: {getBranch() {
      if (failedRead) throw Error("synthetic unavailable branch");
      return branch;
    }}, agent: {state: {messages: []}}}, activeToolEvents: new Set(),
      suppressCompletionNotifications: suppressed, flushPendingPiRunSettlements() {}};
    handler.call(wrapper, {type: "agent_start"});
    failedRead = false;
    return {instance, runId: wrapper.activePiRunId, finish({
      id = "entry", reason = "stop", sameObject = true, noEventMessages = false,
      endFails = false, entryType = "message", dropActiveRun = false, staleRun = false,
    } = {}) {
      const message = {role: "assistant", stopReason: reason};
      failedRead = endFails;
      branch = [{type: entryType, id, message: sameObject ? message : {...message}}];
      wrapper.inner.agent.state.messages = [message];
      if (dropActiveRun) wrapper.activePiRunId = null;
      if (staleRun) instance.begin(sessionId, "replacement");
      handler.call(wrapper, noEventMessages ? {type: "agent_end"} : {type: "agent_end", messages: [message]});
      return instance.snapshot(staleRun ? [sessionId] : [], []).statusSnapshot.executions.find(row => row.sessionId === sessionId);
    }};
  };
}

function createTab(engine = "pi", prior = []) {
  const disk = new Map();
  const context = vm.createContext({executionEngine: engine, selectedSessionId: "S", allSessions: [],
    sidebarBridgeStateRef: {current: {allSessions: []}}, completedReceiptIdsRef: {current: new Map()},
    previousRunningSessionIdsRef: {current: new Set()}, previousSuppressedCompletionSessionIdsRef: {current: new Set()},
    currentSuppressedCompletionSessionIdsRef: {current: new Set()}, runningPollAuthoritativeRef: {},
    retiredEpochs: new Set(), channel: null, stopped: false, lastStamp: null, authoritativeEpoch: null,
    runningStatusHealthy: true, runningSessionIds: new Set(), unread: new Set(prior),
    sessionListLoadingRef: {current: true}, onBackgroundTaskDone() {}, publish() {}, armExpiry() {},
    setRunningSessionIds(fn) { context.runningSessionIds = fn(context.runningSessionIds); },
    setRunningStatusHealthy(v) { context.runningStatusHealthy = v; }, setWaitingSessions() {},
    setUnreadSessionIds(fn) { context.unread = fn(context.unread); },
    tabStorage: {setItem(k, v) { disk.set(k, v); }},
  });
  execute(context, actions.slice(actions.indexOf("/** Capture once")) +
    "\nfunction saveUnreadSessionIds(ids, engine) { persistNativeUnread(tabStorage, engine, ids); }");
  const accept = execute(context, between(sidebar, "    const accept = (data:", "    if (channel) channel.onmessage") + "\naccept");
  const update = execute(context, "(function() {\n" +
    between(sidebar, "    if (!runningStatusHealthy) {", "  }, [runningStatusHealthy, runningSessionIds") + "\n})");
  const render = execute(context, "(function() {\n" + between(chat,
    "  const persistedTailId =", "  const prevScrollDistanceRef =") + "\n})");
  return {context, disk, ids: () => [...context.unread].sort(),
    generation: id => execute(context, "unreadGeneration")(id),
    frame(revision, runningIds, executions) {
      const payload = {runningSessionIds: runningIds, statusSnapshot: {version: 1, epoch: "fixture", revision, executions}};
      const accepted = accept(payload, true);
      if (accepted) update();
      return accepted;
    },
    view({session = "S", dataSession = session, entry = "entry", persistedEntry = entry, domEntry = entry,
      role = "assistant", body = "answer", persistedBody = body, hidden = false, loading = false, error = null,
      historySyncing = false, menu = false, restoring = false, bottom = 60, height = 20, noRow = false} = {}) {
      const messages = [{role, content: body}];
      const entryIds = [entry];
      const listeners = new Map();
      const surface = {addEventListener(name, cb) { listeners.set(name, cb); }, removeEventListener(name) { listeners.delete(name); }};
      let frame, cleanup;
      Object.assign(context, {session: {id: session}, data: {sessionId: dataSession,
        context: {entryIds: [persistedEntry], messages: [{role, content: persistedBody}]}},
        entryIds, messages, isCodexSession: engine === "codex", loading, historySyncing, error,
        mobileNavigationOpen: menu, pendingScrollRestore: restoring,
        document: {...surface, visibilityState: hidden ? "hidden" : "visible"}, window: {...surface, innerHeight: 100},
        CSS: {escape: x => x}, scrollContainerRef: {current: {...surface, getBoundingClientRect: () => ({top: 10, bottom: 90})}},
        messageContentRef: {current: {querySelector: sel => !noRow && sel ===
          '[data-message-role="assistant"][data-entry-id="' + domEntry + '"]'
          ? {getClientRects: () => [1], getBoundingClientRect: () => ({height, bottom})} : null}},
        useMemo: fn => fn(), useLayoutEffect: fn => { cleanup = fn(); },
        requestAnimationFrame: cb => { frame = cb; return 1; }, cancelAnimationFrame: () => { frame = null; }});
      context.renderedContentKey = execute(context, "renderedReadContentKey")(session, entryIds, messages);
      render();
      const flush = () => { if (frame) { const cb = frame; frame = null; cb(); } };
      flush();
      return {seen: () => execute(context, "hasViewedPiTerminalEntry")(session, entry),
        reveal() { context.document.visibilityState = "visible"; listeners.get("visibilitychange")?.(); flush(); },
        dispose() { cleanup?.(); }};
    }};
}

test("only a successful matched run can bind its own new persisted assistant entry", () => {
  const begin = createProducer();
  const success = begin("S", {initial: null});
  assert.deepEqual({...success.finish()}, {sessionId: "S", runId: success.runId, state: "ended", terminalEntryId: "entry"});
  for (const [start, end, state] of [
    [{initial: "entry"}, {}, "ended"], [{startFails: true}, {}, "ended"], [{}, {endFails: true}, "ended"],
    [{}, {sameObject: false}, "ended"], [{}, {noEventMessages: true}, "ended"], [{}, {entryType: "label"}, "ended"],
    [{}, {dropActiveRun: true}, "ended"], [{suppressed: true}, {}, "idle"],
    [{}, {reason: "error"}, "failed"], [{}, {reason: "aborted"}, "stopped"],
  ]) {
    const run = begin("S", start);
    const result = run.finish(end);
    assert.equal(result.runId, run.runId);
    assert.equal(result.state, state);
    assert.equal(result.terminalEntryId, undefined);
  }
  const stale = begin("S").finish({staleRun: true});
  assert.deepEqual({...stale}, {sessionId: "S", runId: "replacement", state: "running"});
});

test("a tab observes the matching persisted assistant row only when its end is visible", () => {
  for (const opts of [{loading:true}, {historySyncing:true}, {error:"load"}, {menu:true}, {restoring:true},
    {bottom:92}, {bottom:9}, {height:0}, {noRow:true}, {dataSession:"T"}, {persistedEntry:"different"},
    {domEntry:"different"}, {persistedBody:"old"}, {role:"user"}]) {
    const tab = createTab();
    assert.equal(tab.view(opts).seen(), false, JSON.stringify(opts));
  }
  const tab = createTab();
  const observation = tab.view({hidden:true});
  assert.equal(observation.seen(), false);
  observation.reveal();
  assert.equal(observation.seen(), true);
  observation.dispose();
  assert.equal(createTab("codex").view().seen(), false);
});

test("an accepted late completion preserves prior unread, other sessions, other tabs and Codex", () => {
  const start = createProducer();
  const s = start("S");
  const t = start("T");
  const running = s.instance.snapshot(["S","T"], []).statusSnapshot.executions;
  const viewed = createTab("pi", ["older"]);
  const otherTab = createTab("pi", ["older"]);
  const priorSame = createTab("pi", ["older","S"]);
  const codex = createTab("codex", ["older"]);
  const tabs = [viewed, otherTab, priorSame, codex];
  for (const tab of tabs) assert.equal(tab.frame(1, ["S","T"], running), true);
  viewed.view();
  priorSame.view();
  codex.view();
  s.finish();
  t.finish(); // Same entry ID in a different session.
  const ended = s.instance.snapshot([], []).statusSnapshot.executions;
  for (const tab of tabs) assert.equal(tab.frame(2, [], ended), true);
  assert.deepEqual(viewed.ids(), ["T","older"]);
  assert.deepEqual(priorSame.ids(), ["S","T","older"]);
  assert.deepEqual(otherTab.ids(), ["S","T","older"]);
  assert.deepEqual(codex.ids(), ["S","T","older"]);
  assert.equal(viewed.generation("S"),0);
  assert.equal(otherTab.generation("S"),1);
  assert.equal(viewed.generation("T"),1);
  assert.deepEqual(JSON.parse(viewed.disk.get("awp-native-unread-v1:pi")).sort(),viewed.ids());
  assert.equal(viewed.frame(1, ["S"], running), false);
  for (const end of [{id:"new-entry"}, {sameObject:false}]) {
    const tab = createTab();
    const run = start("S");
    tab.frame(3, ["S"], run.instance.snapshot(["S"], []).statusSnapshot.executions);
    tab.view();
    tab.frame(4, [], [run.finish(end)]);
    assert.deepEqual(tab.ids(), ["S"]);
  }
});

test("the #92 model and row click keep failure identity through viewed and late success events", () => {
  const tab = createTab();
  const c = tab.context;
  const disk = new Map();
  Object.assign(c, {window: {}, projectStatusDisposed: false, isPluginEnabled: () => true,
    isSessionCurrentlyExecuting: () => false, localSessionLoadErrors: new Map(), syncProjectStatusIndicators() {},
    localStorage: {getItem: k => disk.get(k), setItem: (k,v) => disk.set(k,v)}});
  execute(c, between(enhancement, "function createProjectStatusModel()", "// END STATUS MODEL") +
    "\nconst projectStatusModel = createProjectStatusModel();\n" +
    between(enhancement, "function getEffectiveProjectStatusEntry(id)", "function getEffectiveProjectStatusItems(") +
    between(enhancement, "const ERROR_READ_KEY =", "const COMPLETED_READ_KEY =") +
    "\nconst getEnhancementSessionStatus = getEffectiveProjectStatusEntry;\n" +
    "const acknowledgeEnhancementSessionError = acknowledgeSessionError;\n" +
    between(sidebar, "function displayedErrorRunId(", "function SessionItem(") +
    "\nfunction paint(session, onClick) {\n" +
    between(sidebar, "  const displayedSessionId = session.id;", "  const roleTag") +
    "\nreturn { displayedRunId, unseen: taskStatus.unseenError, click: selectRow }; }");
  const paint = id => c.paint({id}, () => {});
  const consume = (rev, running, rows) => {
    assert.equal(tab.frame(rev, running, rows), true);
    c.packet = {runningSessionIds: running, statusSnapshot: {epoch:"fixture",revision:rev,executions:rows,version:1},
      interactionState: {version:1,sessions:[]}};
    assert.equal(execute(c, "projectStatusModel.apply(packet," + rev + ",'pi').accepted"), true);
  };
  const begin = createProducer();
  const s1 = begin("S"), t1 = begin("T"), u1 = begin("U");
  consume(1, ["S","T","U"], s1.instance.snapshot(["S","T","U"],[]).statusSnapshot.executions);
  tab.view({session:"U"});
  tab.view({session:"S"});
  const sFail = s1.finish({reason:"error"}), tFail = t1.finish({reason:"error"}), lateSuccess = u1.finish();
  consume(2, [], [sFail,tFail,lateSuccess]);
  const first = paint("S");
  assert.equal(first.displayedRunId,s1.runId);
  assert.equal(first.unseen,true);
  assert.deepEqual(tab.ids(),[]);
  assert.equal(disk.size,0);
  const s2 = begin("S");
  consume(3, ["S"], [s2.instance.snapshot(["S"],[]).statusSnapshot.executions.find(e => e.sessionId === "S"),tFail,lateSuccess]);
  consume(4, [], [s2.finish({reason:"error"}),tFail,lateSuccess]);
  first.click();
  assert.equal(paint("S").unseen,true);
  assert.equal(paint("S").displayedRunId,s2.runId);
  assert.equal(disk.size,0);
  paint("S").click();
  assert.deepEqual(JSON.parse(disk.get("pi-enh-error-read-v1")).map(x=>JSON.parse(x)), [["S",s2.runId]]);
  assert.equal(paint("S").unseen,false);
  assert.equal(paint("T").unseen,true);
  assert.equal(paint("T").displayedRunId,t1.runId);
  consume(5, [], [{sessionId:"S",state:"failed",runId:17},tFail,lateSuccess]);
  assert.equal(paint("S").displayedRunId,null);
  paint("S").click();
  assert.equal(JSON.parse(disk.get("pi-enh-error-read-v1")).length,1);
});

test("two offline browser pages keep independent viewport evidence for identical Pi and Codex content", async () => {
  const requireFromApp = createRequire(resolve(process.env.AWP_9A_UNCHANGED_ROOT || root, "package.json"));
  const {chromium} = requireFromApp("playwright");
  const browser = await chromium.launch({headless: true, executablePath: process.env.AWP_9A_CHROMIUM || undefined,
    args: ["--disable-background-networking"]});
  try {
    const context = await browser.newContext({offline: true, serviceWorkers: "block", viewport: {width: 800, height: 500}});
    const requests = [];
    context.on("request", request => requests.push(request.url()));
    await context.route("**/*", route => route.abort());
    const hook = between(chat, "  const persistedTailId =", "  const prevScrollDistanceRef =");
    const code = stripTypeScriptTypes(actions.slice(actions.indexOf("/** Capture once")).replace(/^export /gm, "") +
      "\nconst useMemo = fn => fn(); let clean; const useLayoutEffect = fn => { clean = fn(); };\n" +
      "window.paint = (isCodexSession, id, entry) => { clean?.(); const session = {id}; " +
      "const entryIds = [entry], messages = [{role:'assistant', content:'answer'}], data = {sessionId:id,context:{entryIds,messages}}; " +
      "const renderedContentKey=renderedReadContentKey(id,entryIds,messages); " +
      "const scrollContainerRef={current:document.querySelector('section')}, messageContentRef={current:document.querySelector('article')}; " +
      "const loading=false, historySyncing=false, error=null, pendingScrollRestore=null, mobileNavigationOpen=false;\n" +
      hook + "\n}; window.seen = hasViewedPiTerminalEntry;");
    const pages = [await context.newPage(), await context.newPage()];
    const settle = page => page.evaluate(() => new Promise(resolveFrame =>
      requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
    for (const page of pages) {
      await page.setContent('<section style="height:130px;overflow:auto"><article><div style="height:300px"></div>' +
        '<div data-message-role="assistant" data-entry-id="entry" style="height:35px">answer</div></article></section>');
      await page.addScriptTag({content: code});
      await page.evaluate(() => window.paint(false, "S", "entry"));
      await settle(page);
      assert.equal(await page.evaluate(() => window.seen("S","entry")), false);
    }
    const [pi, codex] = pages;
    await codex.evaluate(() => window.paint(true, "S", "entry"));
    for (const page of pages) {
      await page.evaluate(() => { const list = document.querySelector("section"); list.scrollTop = list.scrollHeight; });
      await settle(page);
    }
    assert.equal(await pi.evaluate(() => window.seen("S","entry")), true);
    assert.equal(await pi.evaluate(() => window.seen("T","entry")), false);
    assert.equal(await codex.evaluate(() => window.seen("S","entry")), false);
    await pi.bringToFront();
    await codex.evaluate(() => { document.querySelector("section").scrollTop = 0; window.paint(false,"S","entry"); });
    await settle(codex);
    assert.equal(await codex.evaluate(() => window.seen("S","entry")), false);
    assert.deepEqual(requests, []);
  } finally {
    await browser.close();
  }
});
