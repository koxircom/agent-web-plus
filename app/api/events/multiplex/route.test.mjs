import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const testAgentDir = await mkdtemp(path.join(os.tmpdir(), "pi-multiplex-route-test-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousPassword = process.env.PI_WEB_PASSWORD;
process.env.PI_CODING_AGENT_DIR = testAgentDir;
delete process.env.PI_WEB_PASSWORD;

const TEST_HOOKS_SYMBOL = Symbol.for("pi-web.multiplexRouteTestHooks");

test.after(async () => {
  delete globalThis[TEST_HOOKS_SYMBOL];
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = previousPassword;
  await rm(testAgentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
  interopDefault: true,
  moduleCache: true,
});

const { GET: getMultiplex } = await jiti.import("./route.ts");
const { PUT: putTitle } = await jiti.import("../../ui-settings/browser-title/route.ts");
const {
  closeAllAgentEventStreams,
  countAgentEventStreams,
} = await jiti.import("@/lib/agent-event-stream.ts");
const {
  getHubDebugInfo,
  resetAllSubscriptionsForTesting,
} = await jiti.import("@/lib/browser-title-subscription.ts");
const {
  getSharedMultiplexSequenceRegistry,
  resetSharedMultiplexSequenceRegistryForTesting,
} = await jiti.import("@/lib/event-sequence-buffer.ts");
const { createWebSessionToken, PI_WEB_SESSION_COOKIE } = await jiti.import("@/lib/web-auth.ts");
const { hasActiveSessionLivenessProvider } = await jiti.import("@/lib/session-liveness.ts");

const decoder = new TextDecoder();

function parseSseFrames(text) {
  const frames = [];
  for (const rawBlock of text.split("\n\n")) {
    const block = rawBlock.trim();
    if (!block || block.startsWith(":")) continue;
    let id = null;
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("id:")) id = line.slice(3).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      frames.push({ id, data: JSON.parse(dataLines.join("\n")) });
    }
  }
  return frames;
}

function createSseReader(response) {
  const reader = response.body.getReader();
  let buffer = "";
  const queue = [];

  async function nextFrame(timeoutMs = 3000) {
    if (queue.length > 0) return queue.shift();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const remaining = Math.max(10, deadline - Date.now());
      const res = await Promise.race([
        reader.read(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Timed out waiting for SSE frame; buffer=${JSON.stringify(buffer)}`)), remaining)
        ),
      ]);
      if (res.done) return null;
      buffer += decoder.decode(res.value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        for (const frame of parseSseFrames(`${part}\n\n`)) {
          queue.push(frame);
        }
      }
      if (queue.length > 0) return queue.shift();
    }
    throw new Error("Timed out waiting for SSE frame");
  }

  async function nextMatching(predicate, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const frame = await nextFrame(Math.max(50, deadline - Date.now()));
      if (!frame) return null;
      if (predicate(frame)) return frame;
    }
    return null;
  }

  return {
    reader,
    nextFrame,
    nextMatching,
    cancel: () => reader.cancel().catch(() => {}),
  };
}

test.beforeEach(() => {
  delete process.env.PI_WEB_PASSWORD;
  delete globalThis[TEST_HOOKS_SYMBOL];
  resetAllSubscriptionsForTesting();
  resetSharedMultiplexSequenceRegistryForTesting();
});

test.afterEach(() => {
  closeAllAgentEventStreams();
  delete process.env.PI_WEB_PASSWORD;
  delete globalThis[TEST_HOOKS_SYMBOL];
  resetAllSubscriptionsForTesting();
});

test("rejects untrusted origin/host with 403 and enforces password auth with 401", async () => {
  const untrusted = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title", {
      headers: { host: "evil.example" },
    }),
  );
  assert.equal(untrusted.status, 403);

  process.env.PI_WEB_PASSWORD = "test-password-123";
  const unauth = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title", {
      headers: { host: "localhost" },
    }),
  );
  assert.equal(unauth.status, 401);

  const token = createWebSessionToken("test-password-123");
  const abort = new AbortController();
  const authed = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title", {
      headers: {
        host: "localhost",
        cookie: `${PI_WEB_SESSION_COOKIE}=${token}`,
      },
      signal: abort.signal,
    }),
  );
  assert.equal(authed.status, 200);
  abort.abort();
  await authed.body.cancel().catch(() => {});
});

test("validates channels, afterSeq, and already-aborted requests", async () => {
  const noChannels = await getMultiplex(
    new Request("http://localhost/api/events/multiplex", { headers: { host: "localhost" } }),
  );
  assert.equal(noChannels.status, 400);

  const badChannel = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=unknown-channel", {
      headers: { host: "localhost" },
    }),
  );
  assert.equal(badChannel.status, 400);

  const badSeq = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title&afterSeq=abc", {
      headers: { host: "localhost" },
    }),
  );
  assert.equal(badSeq.status, 400);

  const abort = new AbortController();
  abort.abort();
  const abortedRes = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title", {
      headers: { host: "localhost" },
      signal: abort.signal,
    }),
  );
  assert.equal(abortedRes.status, 204);
});

test("multiplexes browser-title, running, and agent:<sessionId> over a single connection with 50ms delta coalescing", async () => {
  let agentListener = null;
  let runningCount = 0;

  globalThis[TEST_HOOKS_SYMBOL] = {
    runningPollMs: 40,
    coalesceMs: 30,
    heartbeatMs: 60_000,
    readRunningSnapshot: async () => ({
      engine: "pi",
      runningSessionIds: runningCount > 0 ? ["sess-mux-1"] : [],
      sessionListVersion: runningCount + 1,
    }),
    resolveAgentSession: async (sessionId) => ({
      isStreaming: true,
      streamingMessage: undefined,
      isAlive: () => true,
      onEvent(listener) {
        agentListener = listener;
        return () => {
          agentListener = null;
        };
      },
    }),
  };

  const abort = new AbortController();
  const res = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title,running,agent:sess-mux-1", {
      headers: { host: "localhost" },
      signal: abort.signal,
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "text/event-stream");
  assert.equal(res.headers.get("Cache-Control"), "no-cache, no-transform");
  assert.equal(res.headers.get("X-Accel-Buffering"), "no");

  const sse = createSseReader(res);
  const connected = await sse.nextFrame();
  assert.equal(connected.data.type, "connected");
  assert.deepEqual(connected.data.channels, ["browser-title", "running", "agent:sess-mux-1"]);

  // Collect initial events from all 3 channels.
  const seenChannels = new Set();
  let titleRevision = 0;
  for (let i = 0; i < 6 && seenChannels.size < 3; i++) {
    const f = await sse.nextFrame();
    if (f.data.type === "event") {
      seenChannels.add(f.data.channel);
      assert.ok(Number.isSafeInteger(f.data.seq) && f.data.seq > 0);
      assert.equal(f.id, String(f.data.seq));
      if (f.data.channel === "browser-title") {
        titleRevision = f.data.data.revision;
      }
    }
  }
  assert.deepEqual([...seenChannels].sort(), ["agent:sess-mux-1", "browser-title", "running"]);
  assert.equal(hasActiveSessionLivenessProvider({ sessionId: "sess-mux-1" }), true);

  // Trigger real browser-title update via PUT route.
  await putTitle(
    new Request("http://localhost/api/ui-settings/browser-title", {
      method: "PUT",
      headers: { "Content-Type": "application/json", host: "localhost" },
      body: JSON.stringify({ title: "Mux Title Live", revision: titleRevision }),
    }),
  );
  const titleFrame = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "browser-title" && f.data.data.title === "Mux Title Live",
  );
  assert.ok(titleFrame, "received live browser-title update");

  // Trigger running state change.
  runningCount = 1;
  const runningFrame = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "running" && f.data.data.runningSessionIds?.includes("sess-mux-1"),
  );
  assert.ok(runningFrame, "received live running state update");

  // Burst agent text_delta chunks -> coalesced within 30ms window and flushed before text_end boundary.
  assert.ok(typeof agentListener === "function");
  agentListener({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" } });
  agentListener({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo " } });
  agentListener({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Mux!" } });
  agentListener({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Hello Mux!" } });

  const deltaFrame = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "agent:sess-mux-1" && f.data.data.assistantMessageEvent?.type === "text_delta",
  );
  assert.ok(deltaFrame);
  assert.equal(deltaFrame.data.data.assistantMessageEvent.delta, "Hello Mux!");

  const endFrame = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "agent:sess-mux-1" && f.data.data.assistantMessageEvent?.type === "text_end",
  );
  assert.ok(endFrame);
  assert.ok(endFrame.data.seq > deltaFrame.data.seq);

  abort.abort();
  await sse.cancel();
  assert.equal(hasActiveSessionLivenessProvider({ sessionId: "sess-mux-1" }), false);
  assert.equal(getHubDebugInfo(testAgentDir), null);
});

test("supports Last-Event-ID & afterSeq incremental replay and emits gap when cursor evicted", async () => {
  const reg = resetSharedMultiplexSequenceRegistryForTesting({ maxItems: 3, maxBytes: 64 * 1024 });
  globalThis[TEST_HOOKS_SYMBOL] = {
    runningPollMs: 60_000,
    heartbeatMs: 60_000,
    readRunningSnapshot: async () => ({ engine: "pi", runningSessionIds: ["s2"], sessionListVersion: 2 }),
  };

  // Seed 2 events into running channel.
  const e1 = reg.publish("running", { runningSessionIds: ["s1"], sessionListVersion: 1 });
  const e2 = reg.publish("running", { runningSessionIds: ["s2"], sessionListVersion: 2 });

  // Reconnect with Last-Event-ID = e1.seq -> should replay exact e2 without gap.
  const abort1 = new AbortController();
  const res1 = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=running", {
      headers: { host: "localhost", "last-event-id": String(e1.seq) },
      signal: abort1.signal,
    }),
  );
  const sse1 = createSseReader(res1);
  const conn1 = await sse1.nextFrame();
  assert.equal(conn1.data.type, "connected");
  assert.equal(conn1.data.replayed, 1);

  const replayed = await sse1.nextFrame();
  assert.equal(replayed.data.type, "event");
  assert.equal(replayed.data.replay, true);
  assert.equal(replayed.data.seq, e2.seq);
  assert.equal(replayed.id, String(e2.seq));
  assert.deepEqual(replayed.data.data.runningSessionIds, ["s2"]);

  abort1.abort();
  await sse1.cancel();

  // Push 4 more events to evict e1 and e2 from maxItems=3 buffer.
  for (let i = 3; i <= 6; i++) {
    reg.publish("running", { runningSessionIds: [`s${i}`], sessionListVersion: i });
  }

  // Reconnect with afterSeq = e1.seq -> must emit gap frame!
  const abort2 = new AbortController();
  const res2 = await getMultiplex(
    new Request(`http://localhost/api/events/multiplex?channels=running&afterSeq=${e1.seq}`, {
      headers: { host: "localhost" },
      signal: abort2.signal,
    }),
  );
  const sse2 = createSseReader(res2);
  const conn2 = await sse2.nextFrame();
  assert.equal(conn2.data.type, "connected");
  const gapFrame = await sse2.nextFrame();
  assert.equal(gapFrame.data.type, "gap");
  assert.equal(gapFrame.data.channel, "running");
  assert.equal(gapFrame.data.reason, "evicted");
  assert.equal(gapFrame.data.afterSeq, e1.seq);
  assert.equal(gapFrame.data.earliestSeq, 4);
  assert.equal(gapFrame.data.latestSeq, 6);

  abort2.abort();
  await sse2.cancel();
});

test("emits unified heartbeat and closes cleanly via agentEventStreamClosers graceful shutdown", async () => {
  globalThis[TEST_HOOKS_SYMBOL] = {
    heartbeatMs: 40,
    runningPollMs: 60_000,
    readRunningSnapshot: async () => ({ engine: "pi", runningSessionIds: [], sessionListVersion: 1 }),
  };

  const beforeClosers = countAgentEventStreams();
  const res = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=running", {
      headers: { host: "localhost" },
    }),
  );
  assert.equal(res.status, 200);
  const sse = createSseReader(res);
  await sse.nextFrame(); // connected
  assert.equal(countAgentEventStreams(), beforeClosers + 1);

  const hb = await sse.nextMatching((f) => f.data.type === "heartbeat");
  assert.ok(hb, "received heartbeat frame");
  assert.equal(typeof hb.data.latestSeq, "number");

  // Trigger graceful process shutdown hook.
  closeAllAgentEventStreams();
  assert.equal(countAgentEventStreams(), beforeClosers);

  await assert.rejects(() => sse.reader.read(), /shutting down/i);
});

test("enforces 512KB high-water-mark backpressure dropping for rebuildable deltas without closing boundary events", async () => {
  let agentListener = null;
  globalThis[TEST_HOOKS_SYMBOL] = {
    coalesceMs: 0,
    heartbeatMs: 60_000,
    resolveAgentSession: async () => ({
      isStreaming: true,
      streamingMessage: undefined,
      isAlive: () => true,
      onEvent(listener) {
        agentListener = listener;
        return () => {
          agentListener = null;
        };
      },
    }),
  };

  const abort = new AbortController();
  const res = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=agent:bp-drop", {
      headers: { host: "localhost" },
      signal: abort.signal,
    }),
  );
  const reader = res.body.getReader();
  await reader.read();
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(typeof agentListener === "function");

  // Fill past 512KB high-water mark with non-droppable boundary event while reader is paused.
  agentListener({
    type: "message_start",
    message: { role: "assistant", content: [{ type: "text", text: "X".repeat(600 * 1024) }] },
  });
  // This droppable delta must be shed under backpressure.
  agentListener({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "DROPPED_DELTA_TOKEN" },
  });
  // Boundary event after the dropped delta must still be preserved.
  agentListener({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "SURVIVED_END" }] },
  });

  // Now drain and verify dropped delta never arrived while boundary event did.
  let collected = "";
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !collected.includes("SURVIVED_END")) {
    const c = await reader.read();
    if (c.done) break;
    collected += decoder.decode(c.value, { stream: true });
  }
  assert.ok(collected.includes("SURVIVED_END"), "boundary event preserved");
  assert.equal(collected.includes("DROPPED_DELTA_TOKEN"), false, "rebuildable delta dropped above 512KB HWM");

  abort.abort();
  await reader.cancel().catch(() => {});
  assert.equal(hasActiveSessionLivenessProvider({ sessionId: "bp-drop" }), false);
});

test("terminates zombie stream and cleans up when backlog exceeds limit", async () => {
  let agentListener = null;
  globalThis[TEST_HOOKS_SYMBOL] = {
    coalesceMs: 0,
    heartbeatMs: 60_000,
    backlogLimitBytes: 64 * 1024,
    resolveAgentSession: async () => ({
      isStreaming: true,
      streamingMessage: undefined,
      isAlive: () => true,
      onEvent(listener) {
        agentListener = listener;
        return () => {
          agentListener = null;
        };
      },
    }),
  };

  const res = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=agent:bp-sess", {
      headers: { host: "localhost" },
    }),
  );
  const reader = res.body.getReader();
  await reader.read();
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(typeof agentListener === "function");

  const bigChunk = "A".repeat(20 * 1024);
  for (let i = 0; i < 6; i++) {
    if (!agentListener) break;
    agentListener({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: bigChunk }] },
    });
  }

  // Cleanup must have already fired once backlog crossed 64KB.
  assert.equal(agentListener, null);
  assert.equal(hasActiveSessionLivenessProvider({ sessionId: "bp-sess" }), false);

  let terminated = false;
  try {
    for (let i = 0; i < 10; i++) {
      const chunk = await reader.read();
      if (chunk.done) {
        terminated = true;
        break;
      }
    }
  } catch (err) {
    assert.match(String(err), /backlog exceeded/i);
    terminated = true;
  }
  assert.equal(terminated, true);
});

test("isolates per-channel session_shutdown without tearing down sibling channels", async () => {
  let agentListener = null;
  globalThis[TEST_HOOKS_SYMBOL] = {
    coalesceMs: 0,
    heartbeatMs: 60_000,
    runningPollMs: 60_000,
    readRunningSnapshot: async () => ({ engine: "pi", runningSessionIds: [], sessionListVersion: 1 }),
    resolveAgentSession: async () => ({
      isStreaming: false,
      streamingMessage: undefined,
      isAlive: () => true,
      onEvent(listener) {
        agentListener = listener;
        return () => {
          agentListener = null;
        };
      },
    }),
  };

  const abort = new AbortController();
  const res = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title,agent:ephemeral-1", {
      headers: { host: "localhost" },
      signal: abort.signal,
    }),
  );
  const sse = createSseReader(res);
  await sse.nextFrame(); // connected

  let initTitle = null;
  let initAgent = null;
  for (let i = 0; i < 6 && (!initTitle || !initAgent); i++) {
    const f = await sse.nextFrame();
    if (f?.data.type === "event" && f.data.channel === "browser-title") initTitle = f;
    if (f?.data.type === "event" && f.data.channel === "agent:ephemeral-1") initAgent = f;
  }
  assert.ok(initTitle);
  assert.ok(initAgent);
  assert.ok(typeof agentListener === "function");

  // Shut down the agent channel only.
  agentListener({ type: "session_shutdown" });
  const shutdownFrame = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "agent:ephemeral-1" && f.data.data.type === "session_shutdown",
  );
  assert.ok(shutdownFrame);
  assert.equal(hasActiveSessionLivenessProvider({ sessionId: "ephemeral-1" }), false);

  // Sibling browser-title channel must remain live on the same connection!
  await putTitle(
    new Request("http://localhost/api/ui-settings/browser-title", {
      method: "PUT",
      headers: { "Content-Type": "application/json", host: "localhost" },
      body: JSON.stringify({ title: "Still Alive After Agent Shutdown", revision: initTitle.data.data.revision }),
    }),
  );
  const liveTitle = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "browser-title" && f.data.data.title === "Still Alive After Agent Shutdown",
  );
  assert.ok(liveTitle);

  abort.abort();
  await sse.cancel();
});


test("reconnect after 0-subscriber idle delivers missed title update when changed and avoids duplicate when unchanged", async () => {
  const abort1 = new AbortController();
  const res1 = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title", {
      headers: { host: "localhost" },
      signal: abort1.signal,
    }),
  );
  const sse1 = createSseReader(res1);
  await sse1.nextFrame(); // connected
  const init1 = await sse1.nextMatching((f) => f.data.type === "event" && f.data.channel === "browser-title");
  assert.ok(init1);
  const seq1 = init1.data.seq;
  const rev1 = init1.data.data.revision;

  // Disconnect completely (0 active subscribers).
  abort1.abort();
  await sse1.cancel();
  assert.equal(getHubDebugInfo(testAgentDir), null);

  // Reconnect with afterSeq=seq1 while nothing changed -> no redundant publish, registry latestSeq unchanged!
  const abort2 = new AbortController();
  const res2 = await getMultiplex(
    new Request(`http://localhost/api/events/multiplex?channels=browser-title&afterSeq=${seq1}`, {
      headers: { host: "localhost" },
      signal: abort2.signal,
    }),
  );
  const sse2 = createSseReader(res2);
  const conn2 = await sse2.nextFrame();
  assert.equal(conn2.data.type, "connected");
  assert.equal(conn2.data.replayed, 0);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(getSharedMultiplexSequenceRegistry().getLatestSeq(), seq1);

  abort2.abort();
  await sse2.cancel();

  // Now mutate title while 0 subscribers are connected.
  const putRes = await putTitle(
    new Request("http://localhost/api/ui-settings/browser-title", {
      method: "PUT",
      headers: { "Content-Type": "application/json", host: "localhost" },
      body: JSON.stringify({ title: "Updated Offline", revision: rev1 }),
    }),
  );
  assert.equal(putRes.status, 200);

  // Reconnect with afterSeq=seq1 -> must immediately push the missed offline update with seq > seq1!
  const abort3 = new AbortController();
  const res3 = await getMultiplex(
    new Request(`http://localhost/api/events/multiplex?channels=browser-title&afterSeq=${seq1}`, {
      headers: { host: "localhost" },
      signal: abort3.signal,
    }),
  );
  const sse3 = createSseReader(res3);
  await sse3.nextFrame(); // connected
  const missed = await sse3.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "browser-title",
  );
  assert.ok(missed);
  assert.ok(missed.data.seq > seq1);
  assert.equal(missed.data.data.title, "Updated Offline");

  abort3.abort();
  await sse3.cancel();
  assert.equal(getHubDebugInfo(testAgentDir), null);
});


test("multiplexes terminal:<id> snapshot, live output, exit, closed, afterSeq replay, and clean unsubscribe", async () => {
  const listeners = new Map();
  let unsubCount = 0;
  let termState = {
    backlog: "init> ",
    offset: 6,
    exited: false,
    exitCode: null,
  };

  globalThis[TEST_HOOKS_SYMBOL] = {
    coalesceMs: 0,
    heartbeatMs: 60_000,
    runningPollMs: 60_000,
    readRunningSnapshot: async () => ({ engine: "pi", runningSessionIds: [], sessionListVersion: 1 }),
    hasTerminal: (id) => id === "term-1",
    subscribeTerminal: (id, listener, after) => {
      if (id !== "term-1") return null;
      const key = Symbol("sub");
      listeners.set(key, listener);
      const start = termState.offset - termState.backlog.length;
      const reset = after === undefined || after < start || after > termState.offset;
      return {
        output: {
          type: "output",
          data: reset ? termState.backlog : termState.backlog.slice(after - start),
          offset: termState.offset,
          reset,
        },
        exited: termState.exited,
        exitCode: termState.exitCode,
        unsubscribe: () => {
          listeners.delete(key);
          unsubCount += 1;
        },
      };
    },
  };

  // Validate invalid terminal channel syntax -> 400
  const badTerm = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=terminal:", {
      headers: { host: "localhost" },
    }),
  );
  assert.equal(badTerm.status, 400);

  // Missing terminal emits channel_error (status 404) without breaking sibling channels
  const abortMissing = new AbortController();
  const missingRes = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=browser-title,terminal:missing-term", {
      headers: { host: "localhost" },
      signal: abortMissing.signal,
    }),
  );
  assert.equal(missingRes.status, 200);
  const missingSse = createSseReader(missingRes);
  await missingSse.nextFrame(); // connected
  const errFrame = await missingSse.nextMatching(
    (f) => f.data.type === "channel_error" && f.data.channel === "terminal:missing-term",
  );
  assert.ok(errFrame);
  assert.equal(errFrame.data.status, 404);
  const siblingTitle = await missingSse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "browser-title",
  );
  assert.ok(siblingTitle, "sibling browser-title channel stays alive despite terminal 404");
  abortMissing.abort();
  await missingSse.cancel();

  // Connect two subscribers to terminal:term-1 -> shared upstream subscribeTerminal (1 live listener + 1 one-shot snapshot)
  const abort1 = new AbortController();
  const res1 = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=terminal:term-1", {
      headers: { host: "localhost" },
      signal: abort1.signal,
    }),
  );
  const sse1 = createSseReader(res1);
  await sse1.nextFrame(); // connected
  const snap1 = await sse1.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "terminal:term-1",
  );
  assert.ok(snap1);
  assert.equal(snap1.data.snapshot, true);
  assert.deepEqual(snap1.data.data, { type: "output", data: "init> ", offset: 6, reset: true });
  assert.equal(listeners.size, 1);

  const abort2 = new AbortController();
  const res2 = await getMultiplex(
    new Request("http://localhost/api/events/multiplex?channels=terminal:term-1", {
      headers: { host: "localhost" },
      signal: abort2.signal,
    }),
  );
  const sse2 = createSseReader(res2);
  await sse2.nextFrame(); // connected
  const snap2 = await sse2.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "terminal:term-1",
  );
  assert.ok(snap2);
  assert.equal(listeners.size, 1, "hub shares single live terminal subscription across clients");

  // Push live output, exit, and closed events
  termState.backlog += "ls\n";
  termState.offset += 3;
  for (const fn of [...listeners.values()]) {
    fn({ type: "output", data: "ls\n", offset: 9 });
  }
  const out1 = await sse1.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "terminal:term-1" && f.data.data.offset === 9,
  );
  const out2 = await sse2.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "terminal:term-1" && f.data.data.offset === 9,
  );
  assert.ok(out1);
  assert.ok(out2);
  assert.equal(out1.data.data.data, "ls\n");

  termState.exited = true;
  termState.exitCode = 0;
  for (const fn of [...listeners.values()]) {
    fn({ type: "exit", exitCode: 0 });
    fn({ type: "closed" });
  }
  const exit1 = await sse1.nextMatching(
    (f) => f.data.type === "event" && f.data.data.type === "exit",
  );
  const closed1 = await sse1.nextMatching(
    (f) => f.data.type === "event" && f.data.data.type === "closed",
  );
  assert.ok(exit1);
  assert.equal(exit1.data.data.exitCode, 0);
  assert.ok(closed1);

  // Disconnect both clients -> upstream unsubscribe must be called cleanly
  abort1.abort();
  await sse1.cancel();
  assert.equal(listeners.size, 1, "upstream stays alive while second client remains");
  abort2.abort();
  await sse2.cancel();
  assert.equal(listeners.size, 0, "upstream unsubscribes when last client disconnects");
  assert.ok(unsubCount >= 1);
});

test("agent:<sessionId> preserves swarm_panel_open, durable AgentEvents, pending extension_ui_request, and connected snapshot when afterSeq > 0", async () => {
  let agentListener = null;
  const reg = getSharedMultiplexSequenceRegistry();
  // Advance global seq from an unrelated channel before opening agent:<sessionId>
  const prior = reg.publish("browser-title", { version: 1, revision: 1, title: "Init" });

  globalThis[TEST_HOOKS_SYMBOL] = {
    coalesceMs: 0,
    heartbeatMs: 60_000,
    resolveAgentSession: async () => ({
      isStreaming: true,
      streamingMessage: undefined,
      isAlive: () => true,
      getPendingExtensionUiRequests: () => [
        { type: "extension_ui_request", id: "ui-pending-1", method: "confirm", title: "Confirm?" },
      ],
      onEvent(listener) {
        agentListener = listener;
        return () => {
          agentListener = null;
        };
      },
    }),
  };

  const abort = new AbortController();
  const res = await getMultiplex(
    new Request(`http://localhost/api/events/multiplex?channels=agent:durable-s1&afterSeq=${prior.seq}`, {
      headers: { host: "localhost" },
      signal: abort.signal,
    }),
  );
  const sse = createSseReader(res);
  await sse.nextFrame(); // connected

  const connEvt = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === "agent:durable-s1" && f.data.data.type === "connected",
  );
  assert.ok(connEvt, "agent:<id> emits connected snapshot even when afterSeq > 0 from another channel");
  assert.deepEqual(connEvt.data.data.pendingExtensionUiIds, ["ui-pending-1"]);

  const pendingUiEvt = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.data.type === "extension_ui_request" && f.data.data.id === "ui-pending-1",
  );
  assert.ok(pendingUiEvt, "pre-existing pending extension_ui_request is replayed");

  assert.ok(typeof agentListener === "function");
  agentListener({ type: "agent_start", sessionId: "durable-s1", turnId: "t-1", turnStatus: "inProgress" });
  agentListener({ type: "swarm_panel_open", swarmId: "sw-1", sessionId: "durable-s1" });
  agentListener({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hi" } });
  agentListener({ type: "tool_execution_start", toolCallId: "tc-1", toolName: "bash", args: { command: "echo hi" } });
  agentListener({ type: "tool_execution_update", toolCallId: "tc-1", toolName: "bash", partialResult: { content: [{ type: "text", text: "hi" }] } });
  agentListener({ type: "tool_execution_end", toolCallId: "tc-1", toolName: "bash", isError: false, result: { huge: "omitted" } });
  agentListener({ type: "extension_ui_request", id: "ui-live-2", method: "notify", notifyType: "info", message: "ok" });
  agentListener({ type: "agent_end", sessionId: "durable-s1", turnId: "t-1", turnStatus: "completed" });

  const types = [];
  for (let i = 0; i < 8; i++) {
    const frame = await sse.nextMatching((f) => f.data.type === "event" && f.data.channel === "agent:durable-s1");
    assert.ok(frame);
    types.push(frame.data.data.type);
    if (frame.data.data.type === "tool_execution_end") {
      assert.equal("result" in frame.data.data, false);
    }
    if (frame.data.data.type === "swarm_panel_open") {
      assert.equal(frame.data.data.swarmId, "sw-1");
    }
  }
  assert.deepEqual(types, [
    "agent_start",
    "swarm_panel_open",
    "message_update",
    "tool_execution_start",
    "tool_execution_update",
    "tool_execution_end",
    "extension_ui_request",
    "agent_end",
  ]);

  abort.abort();
  await sse.cancel();
});

test("a resumed agent channel replays a live pending extension_ui_request without a fresh snapshot", async () => {
  const reg = getSharedMultiplexSequenceRegistry();
  const channel = "agent:resume-pending-s1";
  const seeded = reg.publish(channel, { type: "agent_start", sessionId: "resume-pending-s1" });

  globalThis[TEST_HOOKS_SYMBOL] = {
    coalesceMs: 0,
    heartbeatMs: 60_000,
    resolveAgentSession: async () => ({
      isStreaming: false,
      streamingMessage: undefined,
      isAlive: () => true,
      getPendingExtensionUiRequests: () => [
        { type: "extension_ui_request", id: "ui-resume-pending", method: "custom", lines: [],
          askUser: { toolCallId: "tool-1", question: "要执行哪些动作？", options: [{ title: "只读分析" }] } },
      ],
      onEvent() { return () => {}; },
    }),
  };

  const abort = new AbortController();
  const res = await getMultiplex(
    new Request(`http://localhost/api/events/multiplex?channels=${encodeURIComponent(channel)}&afterSeq=${seeded.seq - 1}`, {
      headers: { host: "localhost" },
      signal: abort.signal,
    }),
  );
  const sse = createSseReader(res);

  const pendingUiEvt = await sse.nextMatching(
    (f) => f.data.type === "event" && f.data.channel === channel
      && f.data.data?.type === "extension_ui_request" && f.data.data?.id === "ui-resume-pending",
  );
  assert.ok(pendingUiEvt, "resumed subscriber still receives the pre-existing pending question");

  let snapshotConnected = null;
  try {
    snapshotConnected = await sse.nextMatching(
      (f) => f.data.type === "event" && f.data.channel === channel && f.data.data?.type === "connected",
      300,
    );
  } catch {
    snapshotConnected = null;
  }
  assert.equal(snapshotConnected, null, "the resume path does not send a fresh snapshot");

  abort.abort();
  await sse.cancel();
});
