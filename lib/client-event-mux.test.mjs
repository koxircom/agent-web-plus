import assert from "node:assert/strict";
import test from "node:test";
import {
  ClientEventMux,
  MultiplexedAgentEventSource,
  createMultiplexedAgentEventSource,
  getSharedClientEventMux,
  resetSharedClientEventMuxForTesting,
  subscribeTerminalViaMux,
} from "./client-event-mux.ts";

class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.onmessage = null;
    this.onerror = null;
    this.onopen = null;
    this.closed = false;
  }

  emitJson(payload, lastEventId = "") {
    if (this.closed) return;
    this.onmessage?.({ data: JSON.stringify(payload), lastEventId });
  }

  emitError() {
    if (this.closed) return;
    this.onerror?.({});
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

class FakeBroadcastBus {
  constructor() {
    this.channels = new Map();
  }

  create(name) {
    let peers = this.channels.get(name);
    if (!peers) {
      peers = new Set();
      this.channels.set(name, peers);
    }
    const ch = {
      name,
      onmessage: null,
      closed: false,
      postMessage(data) {
        if (ch.closed) return;
        const cloned = JSON.parse(JSON.stringify(data));
        for (const peer of [...peers]) {
          if (peer !== ch && !peer.closed) {
            peer.onmessage?.({ data: cloned });
          }
        }
      },
      close() {
        ch.closed = true;
        peers.delete(ch);
      },
    };
    peers.add(ch);
    return ch;
  }
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

test.afterEach(() => {
  resetSharedClientEventMuxForTesting();
});

test("multiple in-page subscribers share one /api/events/multiplex EventSource connection", async () => {
  const created = [];
  const mux = new ClientEventMux({
    enableBroadcastSharing: false,
    heartbeatTimeoutMs: 0,
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      created.push(es);
      return es;
    },
  });

  const titleEvents = [];
  const runningEvents = [];
  const agentEvents = [];

  const u1 = mux.subscribe("browser-title", { onEvent: (e) => titleEvents.push(e) });
  const u2 = mux.subscribe("running", { onEvent: (e) => runningEvents.push(e) });
  const u3 = mux.subscribe("agent:s1", { onEvent: (e) => agentEvents.push(e) });

  await flushMicrotasks();

  // Microtask batching coalesced all 3 subscriptions into ONE connection.
  assert.equal(created.length, 1);
  assert.equal(
    created[0].url,
    "/api/events/multiplex?channels=agent%3As1%2Cbrowser-title%2Crunning",
  );

  created[0].emitJson({ type: "connected", channels: ["agent:s1", "browser-title", "running"], latestSeq: 0 });
  created[0].emitJson({ type: "event", seq: 1, channel: "browser-title", data: { revision: 1, title: "Home" } }, "1");
  created[0].emitJson({ type: "event", seq: 2, channel: "running", data: { runningSessionIds: ["s1"] } }, "2");
  created[0].emitJson({ type: "event", seq: 3, channel: "agent:s1", data: { type: "agent_start" } }, "3");

  assert.equal(titleEvents.length, 1);
  assert.equal(titleEvents[0].data.title, "Home");
  assert.equal(runningEvents.length, 1);
  assert.deepEqual(runningEvents[0].data.runningSessionIds, ["s1"]);
  assert.equal(agentEvents.length, 1);
  assert.equal(agentEvents[0].data.type, "agent_start");
  assert.equal(mux.getState().lastSeq, 3);

  // Late in-page subscriber on browser-title gets cached snapshot without opening another connection.
  const lateTitleEvents = [];
  const u4 = mux.subscribe("browser-title", { onEvent: (e) => lateTitleEvents.push(e) });
  await flushMicrotasks();
  assert.equal(created.length, 1);
  assert.equal(lateTitleEvents.length, 1);
  assert.equal(lateTitleEvents[0].data.title, "Home");

  // Unsubscribing all releases the single EventSource cleanly.
  u1();
  u2();
  u3();
  u4();
  await flushMicrotasks();
  assert.equal(created[0].closed, true);
  assert.equal(mux.getState().openConnections, 0);
  assert.equal(mux.getState().status, "idle");
});

test("reconnects automatically with lastSeq and fires onGap callback to trigger snapshot resync", async () => {
  const created = [];
  const mux = new ClientEventMux({
    enableBroadcastSharing: false,
    heartbeatTimeoutMs: 0,
    reconnectBaseDelayMs: 20,
    reconnectMaxDelayMs: 40,
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      created.push(es);
      return es;
    },
  });

  const received = [];
  const gaps = [];
  const unsub = mux.subscribe("browser-title", {
    onEvent: (e) => received.push(e),
    onGap: (g) => gaps.push(g),
  });
  await flushMicrotasks();
  assert.equal(created.length, 1);

  created[0].emitJson({ type: "event", seq: 7, channel: "browser-title", data: { revision: 1, title: "V1" } }, "7");
  assert.equal(mux.getState().lastSeq, 7);

  // Drop connection -> must reconnect with afterSeq=7.
  created[0].emitError();
  assert.equal(mux.getState().status, "reconnecting");

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(created.length, 2);
  assert.equal(created[1].url, "/api/events/multiplex?channels=browser-title&afterSeq=7");

  // Duplicate seq 7 must be ignored; seq 8 delivered.
  created[1].emitJson({ type: "event", seq: 7, channel: "browser-title", data: { revision: 1, title: "V1" } }, "7");
  created[1].emitJson({ type: "event", seq: 8, channel: "browser-title", data: { revision: 2, title: "V2" } }, "8");
  assert.deepEqual(received.map((r) => r.seq), [7, 8]);

  // Simulate server restart gap (`reason: "ahead"` resets client lastSeq to server latestSeq).
  created[1].emitJson({
    type: "gap",
    channel: "browser-title",
    afterSeq: 8,
    earliestSeq: null,
    latestSeq: 1,
    reason: "ahead",
    timestamp: Date.now(),
  });
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].reason, "ahead");
  assert.equal(mux.getState().lastSeq, 1);

  unsub();
  await flushMicrotasks();
  mux.dispose();
});

test("shares global channels across tabs via BroadcastChannel leader election and fails over on leader close", async () => {
  const bus = new FakeBroadcastBus();
  const sourcesA = [];
  const sourcesB = [];

  const muxA = new ClientEventMux({
    tabId: "tab-a",
    leaderElectionTimeoutMs: 25,
    leaderHeartbeatMs: 100,
    leaderLeaseTimeoutMs: 300,
    heartbeatTimeoutMs: 0,
    createBroadcastChannel: (name) => bus.create(name),
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      sourcesA.push(es);
      return es;
    },
  });

  const muxB = new ClientEventMux({
    tabId: "tab-b",
    leaderElectionTimeoutMs: 25,
    leaderHeartbeatMs: 100,
    leaderLeaseTimeoutMs: 300,
    heartbeatTimeoutMs: 0,
    createBroadcastChannel: (name) => bus.create(name),
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      sourcesB.push(es);
      return es;
    },
  });

  const eventsA = [];
  const eventsB = [];
  const gapsB = [];

  const unsubA = muxA.subscribe("browser-title", { onEvent: (e) => eventsA.push(e) });
  await new Promise((r) => setTimeout(r, 45));

  assert.equal(muxA.getState().role, "leader");
  assert.equal(sourcesA.length, 1);

  // Tab B joins after Tab A is leader -> becomes follower and opens ZERO EventSources!
  const unsubB = muxB.subscribe("browser-title", {
    onEvent: (e) => eventsB.push(e),
    onGap: (g) => gapsB.push(g),
  });
  await new Promise((r) => setTimeout(r, 45));

  assert.equal(muxB.getState().role, "follower");
  assert.equal(muxB.getState().leaderTabId, "tab-a");
  assert.equal(sourcesB.length, 0, "follower tab must open zero EventSources for shared channels");

  // Leader receives an event and broadcasts it to follower.
  sourcesA[0].emitJson({ type: "event", seq: 11, channel: "browser-title", data: { revision: 3, title: "Shared Across Tabs" } }, "11");
  assert.equal(eventsA.length, 1);
  assert.equal(eventsB.length, 1);
  assert.equal(eventsB[0].viaBroadcast, true);
  assert.equal(eventsB[0].data.title, "Shared Across Tabs");
  assert.equal(muxB.getState().lastSeq, 11);

  // Leader also relays gap signals to followers.
  sourcesA[0].emitJson({
    type: "gap",
    channel: "browser-title",
    afterSeq: 1,
    earliestSeq: 10,
    latestSeq: 12,
    reason: "evicted",
    timestamp: Date.now(),
  });
  assert.equal(gapsB.length, 1);
  assert.equal(gapsB[0].latestSeq, 12);

  // Follower adds `running` channel -> leader expands its single multiplex connection to include `running`.
  const runningB = [];
  const unsubBRun = muxB.subscribe("running", { onEvent: (e) => runningB.push(e) });
  await flushMicrotasks();
  assert.equal(sourcesB.length, 0);
  assert.equal(sourcesA.length, 2);
  assert.match(sourcesA[1].url, /channels=browser-title%2Crunning/);
  sourcesA[1].emitJson({ type: "event", seq: 13, channel: "running", data: { runningSessionIds: ["s9"] } }, "13");
  assert.equal(runningB.length, 1);
  assert.deepEqual(runningB[0].data.runningSessionIds, ["s9"]);

  // Leader tab resigns/disposes -> Tab B automatically promotes to leader and resumes with afterSeq=13!
  unsubA();
  muxA.dispose();
  await new Promise((r) => setTimeout(r, 55));

  assert.equal(muxB.getState().role, "leader");
  assert.equal(sourcesB.length, 1);
  assert.match(sourcesB[0].url, /afterSeq=13/);

  unsubB();
  unsubBRun();
  muxB.dispose();
});

test("gracefully degrades to direct local EventSource when BroadcastChannel is unavailable", async () => {
  const created = [];
  const mux = new ClientEventMux({
    enableBroadcastSharing: true,
    heartbeatTimeoutMs: 0,
    createBroadcastChannel: () => null,
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      created.push(es);
      return es;
    },
  });

  const events = [];
  const unsub = mux.subscribe("browser-title", { onEvent: (e) => events.push(e) });
  await flushMicrotasks();

  assert.equal(mux.getState().role, "direct");
  assert.equal(mux.getState().broadcastAvailable, false);
  assert.equal(created.length, 1);
  created[0].emitJson({ type: "event", seq: 1, channel: "browser-title", data: { revision: 1, title: "Direct Mode" } }, "1");
  assert.equal(events.length, 1);
  assert.equal(events[0].data.title, "Direct Mode");

  unsub();
  mux.dispose();

  // Singleton helper sanity check.
  const s1 = getSharedClientEventMux({ enableBroadcastSharing: false });
  const s2 = getSharedClientEventMux();
  assert.equal(s1, s2);
});


test("follower shares global channels over BroadcastChannel while opening local SSE only for private agent channels", async () => {
  const bus = new FakeBroadcastBus();
  const sourcesA = [];
  const sourcesB = [];

  const muxA = new ClientEventMux({
    tabId: "tab-01",
    leaderElectionTimeoutMs: 20,
    leaderHeartbeatMs: 100,
    leaderLeaseTimeoutMs: 300,
    heartbeatTimeoutMs: 0,
    createBroadcastChannel: (name) => bus.create(name),
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      sourcesA.push(es);
      return es;
    },
  });
  const muxB = new ClientEventMux({
    tabId: "tab-02",
    leaderElectionTimeoutMs: 20,
    leaderHeartbeatMs: 100,
    leaderLeaseTimeoutMs: 300,
    heartbeatTimeoutMs: 0,
    createBroadcastChannel: (name) => bus.create(name),
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      sourcesB.push(es);
      return es;
    },
  });

  const uA = muxA.subscribe("browser-title", { onEvent: () => {} });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(muxA.getState().role, "leader");

  const bTitles = [];
  const bAgents = [];
  const uB1 = muxB.subscribe("browser-title", { onEvent: (e) => bTitles.push(e) });
  const uB2 = muxB.subscribe("agent:private-s2", { onEvent: (e) => bAgents.push(e) });
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(muxB.getState().role, "follower");
  assert.equal(sourcesB.length, 1);
  // Follower's local SSE must ONLY carry the private channel, NOT browser-title!
  assert.equal(sourcesB[0].url, "/api/events/multiplex?channels=agent%3Aprivate-s2");

  sourcesA[0].emitJson({ type: "event", seq: 4, channel: "browser-title", data: { revision: 1, title: "Leader Title" } }, "4");
  sourcesB[0].emitJson({ type: "event", seq: 5, channel: "agent:private-s2", data: { type: "agent_start" } }, "5");

  assert.equal(bTitles.length, 1);
  assert.equal(bTitles[0].viaBroadcast, true);
  assert.equal(bAgents.length, 1);
  assert.equal(bAgents[0].data.type, "agent_start");

  uA();
  uB1();
  uB2();
  muxA.dispose();
  muxB.dispose();
});

test("heartbeat timeout triggers automatic reconnect with preserved lastSeq", async () => {
  const created = [];
  const mux = new ClientEventMux({
    enableBroadcastSharing: false,
    heartbeatTimeoutMs: 35,
    reconnectBaseDelayMs: 20,
    reconnectMaxDelayMs: 40,
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      created.push(es);
      return es;
    },
  });

  const unsub = mux.subscribe("running", { onEvent: () => {} });
  await flushMicrotasks();
  assert.equal(created.length, 1);
  created[0].emitJson({ type: "event", seq: 15, channel: "running", data: { runningSessionIds: [] } }, "15");

  // Wait past heartbeat timeout + reconnect delay without sending heartbeats.
  await new Promise((r) => setTimeout(r, 90));
  assert.ok(created.length >= 2, "reconnected after heartbeat timeout");
  assert.equal(created[0].closed, true);
  assert.equal(created[1].url, "/api/events/multiplex?channels=running&afterSeq=15");

  unsub();
  mux.dispose();
});


test("createMultiplexedAgentEventSource implements AgentEventSourceLike, tracks lifecycle, and falls back to batch on gap or mux error", async () => {
  const created = [];
  const mux = new ClientEventMux({
    enableBroadcastSharing: false,
    heartbeatTimeoutMs: 0,
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      created.push(es);
      return es;
    },
  });

  const batchInstances = [];
  class FakeBatchSource {
    constructor(sid) {
      this.sessionId = sid;
      this.readyState = 0;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.closed = false;
      batchInstances.push(this);
    }
    close() {
      this.closed = true;
      this.readyState = 2;
    }
    emit(payload) {
      this.readyState = 1;
      this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(payload) }));
    }
  }

  const src = createMultiplexedAgentEventSource("sess-agent-1", {
    mux,
    createBatchSource: (sid) => new FakeBatchSource(sid),
  });

  assert.equal(MultiplexedAgentEventSource.CONNECTING, 0);
  assert.equal(MultiplexedAgentEventSource.OPEN, 1);
  assert.equal(MultiplexedAgentEventSource.CLOSED, 2);
  assert.equal(src.readyState, 0);

  let opens = 0;
  const received = [];
  const customTypes = [];
  src.onopen = () => { opens += 1; };
  src.onmessage = (evt) => received.push(JSON.parse(evt.data));
  src.addEventListener("swarm_panel_open", (evt) => customTypes.push(evt.detail));

  await flushMicrotasks();
  assert.equal(created.length, 1);
  assert.equal(created[0].url, "/api/events/multiplex?channels=agent%3Asess-agent-1");

  created[0].emitJson({ type: "event", seq: 1, channel: "agent:sess-agent-1", data: { type: "connected", isStreaming: false } }, "1");
  created[0].emitJson({ type: "event", seq: 2, channel: "agent:sess-agent-1", data: { type: "agent_start" } }, "2");
  created[0].emitJson({ type: "event", seq: 3, channel: "agent:sess-agent-1", data: { type: "queue_update", steering: ["steer1"], followUp: [] } }, "3");
  created[0].emitJson({ type: "event", seq: 4, channel: "agent:sess-agent-1", data: { type: "swarm_panel_open", swarmId: "sw-9" } }, "4");
  created[0].emitJson({ type: "heartbeat", latestSeq: 4, timestamp: Date.now() });
  created[0].emitJson({ type: "event", seq: 5, channel: "agent:sess-agent-1", data: { type: "agent_end" } }, "5");

  assert.equal(src.readyState, 1);
  assert.equal(opens, 1);
  assert.deepEqual(received.map((e) => e.type), [
    "connected",
    "agent_start",
    "queue_update",
    "swarm_panel_open",
    "heartbeat",
    "agent_end",
  ]);
  assert.deepEqual(customTypes, [{ type: "swarm_panel_open", swarmId: "sw-9" }]);
  assert.deepEqual(src.getSessionActivityState(), { isStreaming: false, hasPendingQueue: true });

  // Trigger gap -> automatic seamless fallback to batch source without getting stuck
  created[0].emitJson({
    type: "gap",
    channel: "agent:sess-agent-1",
    afterSeq: 5,
    earliestSeq: 8,
    latestSeq: 10,
    reason: "evicted",
    timestamp: Date.now(),
  });
  assert.equal(src.getTransportMode(), "batch");
  assert.equal(batchInstances.length, 1);

  batchInstances[0].emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "from-batch" } });
  assert.equal(received.at(-1).assistantMessageEvent.delta, "from-batch");
  assert.equal(opens, 1, "already open source does not emit duplicate open");

  // close() must clean up both mux subscription and fallback batch source
  src.close();
  assert.equal(src.readyState, 2);
  assert.equal(src.getTransportMode(), "closed");
  assert.equal(batchInstances[0].closed, true);
  await flushMicrotasks();
  assert.equal(created[0].closed, true);

  // Also verify codex: channel_error triggers automatic batch fallback without stalling in CONNECTING
  const codexBatch = [];
  const codexSrc = createMultiplexedAgentEventSource("codex:thread-1", {
    mux,
    createBatchSource: (sid) => {
      const b = new FakeBatchSource(sid);
      codexBatch.push(b);
      return b;
    },
  });
  await flushMicrotasks();
  created[1].emitJson({ type: "channel_error", channel: "agent:codex:thread-1", error: "Bridge down", status: 500 });
  assert.equal(codexSrc.getTransportMode(), "batch");
  assert.equal(codexBatch.length, 1);
  codexBatch[0].emit({ type: "connected", isStreaming: false });
  assert.equal(codexSrc.readyState, 1);

  codexSrc.close();
  mux.dispose();
});

test("subscribeTerminalViaMux deduplicates by offset <= lastOffset, handles exit/closed, and falls back to batch poll", async () => {
  const created = [];
  const mux = new ClientEventMux({
    enableBroadcastSharing: false,
    heartbeatTimeoutMs: 0,
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      created.push(es);
      return es;
    },
  });

  const outputs = [];
  let readyCalls = 0;
  const exits = [];
  let closedCalls = 0;

  const sub = subscribeTerminalViaMux(
    "term-dedup",
    {
      onReady: () => { readyCalls += 1; },
      onOutput: (evt) => outputs.push(evt),
      onExit: (code) => exits.push(code),
      onClosed: () => { closedCalls += 1; },
    },
    { mux },
  );

  await flushMicrotasks();
  assert.equal(created.length, 1);
  assert.equal(created[0].url, "/api/events/multiplex?channels=terminal%3Aterm-dedup");

  // Initial snapshot offset=5
  created[0].emitJson({
    type: "event",
    seq: 1,
    channel: "terminal:term-dedup",
    snapshot: true,
    data: { type: "output", data: "hello", offset: 5, reset: true },
  }, "1");
  // Duplicate snapshot offset=5 -> skipped by offset <= lastOffset (but onReady fires)
  created[0].emitJson({
    type: "event",
    seq: 2,
    channel: "terminal:term-dedup",
    snapshot: true,
    data: { type: "output", data: "hello", offset: 5, reset: true },
  }, "2");
  // Older offset=3 -> also skipped
  created[0].emitJson({
    type: "event",
    seq: 3,
    channel: "terminal:term-dedup",
    data: { type: "output", data: "hel", offset: 3 },
  }, "3");
  // Newer delta offset=11 -> delivered
  created[0].emitJson({
    type: "event",
    seq: 4,
    channel: "terminal:term-dedup",
    data: { type: "output", data: " world", offset: 11 },
  }, "4");

  assert.deepEqual(outputs, [
    { type: "output", data: "hello", offset: 5, reset: true },
    { type: "output", data: " world", offset: 11 },
  ]);
  assert.equal(readyCalls, 4);
  assert.equal(sub.getLastOffset(), 11);

  created[0].emitJson({
    type: "event",
    seq: 5,
    channel: "terminal:term-dedup",
    data: { type: "exit", exitCode: 0 },
  }, "5");
  assert.deepEqual(exits, [0]);
  assert.equal(sub.getTransportMode(), "closed");

  // Verify channel_error 404 falls back to /api/terminal/:id/events?format=batch short polling
  const fallbackOutputs = [];
  const fallbackExits = [];
  const fallbacks = [];
  const fetchUrls = [];
  let pollStep = 0;

  const sub2 = subscribeTerminalViaMux(
    "term-fallback",
    {
      onOutput: (evt) => fallbackOutputs.push(evt),
      onExit: (code) => fallbackExits.push(code),
      onFallback: (info) => fallbacks.push(info),
    },
    {
      mux,
      initialOffset: 10,
      activePollIntervalMs: 10,
      idlePollIntervalMs: 10,
      fetchImpl: async (url) => {
        fetchUrls.push(String(url));
        pollStep += 1;
        if (pollStep === 1) {
          // Duplicate offset=10 must still be deduped, then delta offset=14 delivered
          return Response.json({
            output: { type: "output", data: "tail", offset: 14, reset: false },
            exited: false,
            exitCode: null,
          });
        }
        return Response.json({
          output: { type: "output", data: "", offset: 14, reset: false },
          exited: true,
          exitCode: 2,
        });
      },
    },
  );

  await flushMicrotasks();
  const latestSource = created.at(-1);
  latestSource.emitJson({ type: "channel_error", channel: "terminal:term-fallback", error: "Terminal not found", status: 404 });

  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0].mode, "batch-poll");
  assert.deepEqual(fetchUrls, [
    "/api/terminal/term-fallback/events?format=batch&after=10",
    "/api/terminal/term-fallback/events?format=batch&after=14",
  ]);
  assert.deepEqual(fallbackOutputs, [{ type: "output", data: "tail", offset: 14 }]);
  assert.deepEqual(fallbackExits, [2]);
  assert.equal(sub2.getTransportMode(), "closed");
  assert.equal(closedCalls, 0);

  mux.dispose();
});

test("ClientEventMux closes SSE immediately on pagehide, beforeunload, and document freeze, then restores on pageshow/resume", async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const winListeners = new Map();
  const docListeners = new Map();
  const addTo = (map, type, fn) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  };
  const removeFrom = (map, type, fn) => {
    map.get(type)?.delete(fn);
  };
  const emitTo = (map, type, evt = {}) => {
    for (const fn of [...(map.get(type) ?? [])]) fn(evt);
  };

  globalThis.window = {
    addEventListener: (t, fn) => addTo(winListeners, t, fn),
    removeEventListener: (t, fn) => removeFrom(winListeners, t, fn),
  };
  globalThis.document = {
    addEventListener: (t, fn) => addTo(docListeners, t, fn),
    removeEventListener: (t, fn) => removeFrom(docListeners, t, fn),
  };

  try {
    const created = [];
    const mux = new ClientEventMux({
      enableBroadcastSharing: false,
      heartbeatTimeoutMs: 0,
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        created.push(es);
        return es;
      },
    });

    const unsub = mux.subscribe("agent:sess-lifecycle", { onEvent: () => {} });
    await flushMicrotasks();
    assert.equal(created.length, 1);
    assert.equal(created[0].closed, false);

    // Chrome Memory Saver freeze must immediately close SSE socket
    emitTo(docListeners, "freeze");
    assert.equal(created[0].closed, true);
    assert.equal(mux.getState().openConnections, 0);

    // Resuming from freeze must transparently reconnect
    emitTo(docListeners, "resume");
    await flushMicrotasks();
    assert.equal(created.length, 2);
    assert.equal(created[1].closed, false);

    // pagehide (refresh/bfcache) must close SSE immediately and pageshow restores it
    emitTo(winListeners, "pagehide", { persisted: true });
    assert.equal(created[1].closed, true);
    assert.equal(mux.getState().openConnections, 0);

    emitTo(winListeners, "pageshow", { persisted: true });
    await flushMicrotasks();
    assert.equal(created.length, 3);
    assert.equal(created[2].closed, false);

    // beforeunload must release the socket immediately before reload navigation begins
    emitTo(winListeners, "beforeunload");
    assert.equal(created[2].closed, true);
    assert.equal(mux.getState().openConnections, 0);

    unsub();
    mux.dispose();
    assert.equal(winListeners.get("pagehide")?.size ?? 0, 0);
    assert.equal(winListeners.get("beforeunload")?.size ?? 0, 0);
    assert.equal(winListeners.get("pageshow")?.size ?? 0, 0);
    assert.equal(docListeners.get("freeze")?.size ?? 0, 0);
    assert.equal(docListeners.get("resume")?.size ?? 0, 0);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test("same-tick unsubscribe and resubscribe delivers connected status immediately", async () => {
  const created = [];
  class LocalES extends FakeEventSource {
    constructor(url) {
      super(url);
      created.push(this);
    }
  }
  const mux = new ClientEventMux({
    createEventSource: (url) => new LocalES(url),
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return {}; } }),
  });
  try {
    const unsub1 = mux.subscribe("swarm:sw-handoff", { onEvent() {} });
    await flushMicrotasks();
    assert.equal(created.length, 1);
    created[0].emitJson({ type: "connected" });
    assert.equal(mux.getState().status, "connected");

    // Simulate React commit handoff: old subscriber unsubscribes, new subscriber attaches in the same tick.
    unsub1();
    const statuses = [];
    const unsub2 = mux.subscribe("swarm:sw-handoff", {
      onEvent() {},
      onStatusChange(status) {
        statuses.push(status);
      },
    });
    await flushMicrotasks();
    assert.deepEqual(statuses, ["connected"]);
    assert.deepEqual(mux.getState().activeStreamChannels, ["swarm:sw-handoff"]);
    unsub2();
  } finally {
    mux.dispose();
  }
});
