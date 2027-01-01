import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  createAgentEventStream,
  extractSessionSnapshotEvents,
  DELTA_COALESCE_MS,
  listAgentEventStreams,
  TOOL_UPDATE_COALESCE_MS,
} = await jiti.import("./agent-event-stream.ts");
const { hasActiveSessionLivenessProvider } = await jiti.import("./session-liveness.ts");
const decoder = new TextDecoder();

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function readWithin(reader, timeoutMs = 1_000) {
  let timeout;
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Timed out reading SSE chunk")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function decodeData(chunk) {
  const text = decoder.decode(chunk.value);
  assert.match(text, /^data: /);
  return JSON.parse(text.slice("data: ".length));
}

test("opens the transport before a slow session is ready and snapshots after subscribing", async () => {
  const startup = deferred();
  const abortController = new AbortController();
  const stream = createAgentEventStream(
    new Request("http://localhost/events", { signal: abortController.signal }),
    "session-id",
    startup.promise,
  );
  const reader = stream.getReader();

  const transport = await readWithin(reader);
  assert.equal(decoder.decode(transport.value), ":\n\n");

  const snapshot = { role: "assistant", content: [{ type: "text", text: "Hello" }] };
  let listener;
  let subscribeCount = 0;
  let unsubscribeCount = 0;
  startup.resolve({
    isStreaming: true,
    streamingMessage: snapshot,
    onEvent(nextListener) {
      subscribeCount += 1;
      listener = nextListener;
      nextListener({
        type: "message_update",
        message: snapshot,
        assistantMessageEvent: { type: "text_delta", delta: "ignored" },
      });
      nextListener({ type: "agent_start" });
      return () => { unsubscribeCount += 1; };
    },
  });

  const connected = decodeData(await readWithin(reader));
  const messageStart = decodeData(await readWithin(reader));
  const replayedEvent = decodeData(await readWithin(reader));
  assert.equal(subscribeCount, 1);
  assert.equal(typeof connected.taskTimingObservedAt, "number");
  assert.deepEqual(connected, {
    taskTiming: null,
    taskTimingObservedAt: connected.taskTimingObservedAt,
    type: "connected",
    sessionId: "session-id",
    isStreaming: true,
    isRunning: true,
    pendingExtensionUiIds: [],
  });
  assert.deepEqual(messageStart, { type: "agent_start" });
  assert.deepEqual(replayedEvent, { type: "message_start", message: snapshot });
  assert.equal(hasActiveSessionLivenessProvider({ sessionId: "session-id" }), true);

  listener({
    type: "message_update",
    message: { ...snapshot },
    assistantMessageEvent: {
      type: "text_delta",
      delta: "!",
      partial: { ...snapshot },
    },
  });
  assert.deepEqual(decodeData(await readWithin(reader)), {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "!" },
  });

  abortController.abort();
  assert.equal(unsubscribeCount, 1);
  assert.equal(hasActiveSessionLivenessProvider({ sessionId: "session-id" }), false);
  assert.equal((await readWithin(reader)).done, true);
});

test("reports a startup failure in-band after opening the transport", async () => {
  const stream = createAgentEventStream(
    new Request("http://localhost/events"),
    "session-id",
    Promise.reject(new Error("broken config")),
  );
  const reader = stream.getReader();

  assert.equal(decoder.decode((await readWithin(reader)).value), ":\n\n");
  assert.deepEqual(decodeData(await readWithin(reader)), {
    type: "startup_error",
    errorMessage: "Failed to start agent: broken config",
  });
  assert.equal((await readWithin(reader)).done, true);
});

test("marks a retryable startup failure for the native event connection", async () => {
  const error = Object.assign(new Error("temporary bridge outage"), { retryable: true });
  const stream = createAgentEventStream(
    new Request("http://localhost/events"),
    "session-id",
    Promise.reject(error),
  );
  const reader = stream.getReader();

  assert.equal(decoder.decode((await readWithin(reader)).value), ":\n\n");
  assert.deepEqual(decodeData(await readWithin(reader)), {
    type: "startup_error",
    errorMessage: "Failed to start agent: temporary bridge outage",
    retryable: true,
  });
  assert.equal((await readWithin(reader)).done, true);
});

test("does not subscribe when the client cancels during startup", async () => {
  const startup = deferred();
  let subscribeCount = 0;
  const stream = createAgentEventStream(
    new Request("http://localhost/events"),
    "session-id",
    startup.promise,
  );
  const reader = stream.getReader();

  await readWithin(reader);
  await reader.cancel();
  startup.resolve({
    isStreaming: false,
    streamingMessage: undefined,
    onEvent() {
      subscribeCount += 1;
      return () => {};
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(subscribeCount, 0);
  assert.equal(hasActiveSessionLivenessProvider({ sessionId: "session-id" }), false);
});

test("session_shutdown from a live wrapper closes the SSE stream", async () => {
  const abortController = new AbortController();
  let listener;
  const stream = createAgentEventStream(
    new Request("http://localhost/events", { signal: abortController.signal }),
    "session-id",
    Promise.resolve({
      isStreaming: false,
      streamingMessage: undefined,
      isAlive: () => true,
      onEvent(nextListener) {
        listener = nextListener;
        return () => {};
      },
    }),
  );
  const reader = stream.getReader();
  await readWithin(reader);
  decodeData(await readWithin(reader));
  listener({ type: "session_shutdown" });
  assert.equal((await readWithin(reader)).done, true);
});

test("does not subscribe when the wrapper died before the snapshot", async () => {
  let subscribeCount = 0;
  const stream = createAgentEventStream(
    new Request("http://localhost/events"),
    "session-id",
    Promise.resolve({
      isStreaming: false,
      streamingMessage: undefined,
      isAlive: () => false,
      onEvent() {
        subscribeCount += 1;
        return () => {};
      },
    }),
  );
  const reader = stream.getReader();
  await readWithin(reader);
  assert.equal((await readWithin(reader)).done, true);
  assert.equal(subscribeCount, 0);
});

test("closes an already-aborted request and handles a later startup rejection", async () => {
  const abortController = new AbortController();
  abortController.abort();
  const stream = createAgentEventStream(
    new Request("http://localhost/events", { signal: abortController.signal }),
    "session-id",
    Promise.reject(new Error("startup failed after disconnect")),
  );

  assert.equal((await readWithin(stream.getReader())).done, true);
  await new Promise((resolve) => setImmediate(resolve));
});

test('idle streams emit observable heartbeats and cancel the heartbeat on disconnect',async t=>{
 t.mock.timers.enable({apis:['setInterval']});const abort=new AbortController();let unsubscribed=0;
 const stream=createAgentEventStream(new Request('http://localhost/events',{signal:abort.signal}),'heartbeat-fixture',Promise.resolve({isStreaming:false,onEvent(){return()=>{unsubscribed++}}}));
 const reader=stream.getReader();await readWithin(reader);await readWithin(reader);
 t.mock.timers.tick(15000);assert.deepEqual(decodeData(await readWithin(reader)),{type:'heartbeat'});
 abort.abort();assert.equal(unsubscribed,1);assert.equal((await reader.read()).done,true);
 t.mock.timers.tick(15000);
});

test("coalesces bursts of text_delta and thinking_delta within the 50ms window", async (t) => {
  assert.equal(DELTA_COALESCE_MS, 50);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const abort = new AbortController();
  let listener;
  const stream = createAgentEventStream(
    new Request("http://localhost/events", { signal: abort.signal }),
    "coalesce-burst",
    Promise.resolve({
      isStreaming: true,
      streamingMessage: undefined,
      onEvent(nextListener) {
        listener = nextListener;
        return () => {};
      },
    }),
  );
  const reader = stream.getReader();
  assert.equal(decoder.decode((await reader.read()).value), ":\n\n");
  assert.equal(decodeData(await reader.read()).type, "connected");

  for (const piece of ["Hel", "lo", ", ", "wor", "ld!"]) {
    listener({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: piece },
    });
  }

  // Nothing flushed before the 50ms window expires.
  t.mock.timers.tick(DELTA_COALESCE_MS - 1);
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: " :)" },
  });
  t.mock.timers.tick(1);

  assert.deepEqual(decodeData(await reader.read()), {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hello, world! :)" },
  });

  // Same for thinking_delta on a separate window.
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "step 1 " },
  });
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "step 2" },
  });
  t.mock.timers.tick(DELTA_COALESCE_MS);
  assert.deepEqual(decodeData(await reader.read()), {
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "step 1 step 2" },
  });

  abort.abort();
  assert.equal((await reader.read()).done, true);
});

test("flushes pending deltas immediately on type/contentIndex switch and boundary events", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const abort = new AbortController();
  let listener;
  const stream = createAgentEventStream(
    new Request("http://localhost/events", { signal: abort.signal }),
    "coalesce-boundaries",
    Promise.resolve({
      isStreaming: true,
      streamingMessage: undefined,
      onEvent(nextListener) {
        listener = nextListener;
        return () => {};
      },
    }),
  );
  const reader = stream.getReader();
  await reader.read();
  await reader.read();

  // 1. thinking_delta(0) -> text_delta(1) flushes thinking_delta first.
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "plan-" },
  });
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "ok" },
  });
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "plan-ok" },
  });
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "text_start", contentIndex: 1 },
  });
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "A" },
  });
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "B" },
  });
  // Switching contentIndex flushes contentIndex 1 immediately without waiting 50ms.
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 2, delta: "C" },
  });
  // tool_execution_start flushes contentIndex 2 immediately.
  listener({
    type: "tool_execution_start",
    toolCallId: "tc-1",
    toolName: "bash",
  });
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 3, delta: "D" },
  });
  // Omitted turn_end still flushes pending delta immediately.
  listener({ type: "turn_end" });
  listener({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 3, delta: "E" },
  });
  listener({ type: "agent_end" });

  const received = [];
  for (let i = 0; i < 9; i++) {
    received.push(decodeData(await reader.read()));
  }

  assert.deepEqual(received, [
    { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "plan-ok" } },
    { type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "plan-ok" } },
    { type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 1 } },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "AB" } },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 2, delta: "C" } },
    { type: "tool_execution_start", toolCallId: "tc-1", toolName: "bash" },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 3, delta: "D" } },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 3, delta: "E" } },
    { type: "agent_end" },
  ]);

  // Verify exact length (9 events emitted before abort).
  abort.abort();
  assert.equal((await reader.read()).done, true);
});

test("preserves 512KB high-water-mark backpressure dropping for coalesced deltas", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const abort = new AbortController();
  let listener;
  const stream = createAgentEventStream(
    new Request("http://localhost/events", { signal: abort.signal }),
    "coalesce-backpressure",
    Promise.resolve({
      isStreaming: true,
      streamingMessage: undefined,
      onEvent(nextListener) {
        listener = nextListener;
        return () => {};
      },
    }),
  );
  // Wait for publishSession microtasks without reading, so queuedBytes builds up.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  // Push > 512KB of non-droppable message_end payload to exceed STREAM_HIGH_WATER_MARK_BYTES.
  const filler = "x".repeat(600 * 1024);
  listener({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: filler }] },
  });

  // Now send a burst of coalescible text deltas and advance 50ms -> coalesced frame must be dropped.
  for (let i = 0; i < 20; i++) {
    listener({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: `chunk-${i}` },
    });
  }
  t.mock.timers.tick(DELTA_COALESCE_MS);

  const info = listAgentEventStreams().find((entry) => entry.sessionId === "coalesce-backpressure");
  assert.ok(info, "stream info should be registered");
  assert.ok(info.droppedEvents >= 1, `expected droppedEvents >= 1, got ${info.droppedEvents}`);

  // Also verify TOOL_UPDATE_COALESCE_MS remains exported and unchanged.
  assert.equal(TOOL_UPDATE_COALESCE_MS, 150);

  abort.abort();
});

test("extractSessionSnapshotEvents emits isRunning true when non-streaming wrapper run is active", () => {
  const { snapshotEvents } = extractSessionSnapshotEvents(
    {
      isStreaming: false,
      streamingMessage: undefined,
      isRunning: () => true,
      onEvent: () => () => {},
    },
    "non-streaming-running",
    [],
  );
  const connected = snapshotEvents.find((event) => event.type === "connected");
  assert.ok(connected);
  assert.equal(connected.isStreaming, false);
  assert.equal(connected.isRunning, true);
});

test("extractSessionSnapshotEvents replays live pending UI requests emitted before the subscriber attached", () => {
  const pending = [
    { type: "extension_ui_request", id: "ask-pending-1", method: "custom", lines: [],
      askUser: { toolCallId: "tool-1", question: "要执行哪些动作？", options: [{ title: "只读分析" }] } },
    { type: "extension_ui_request", id: "confirm-pending-2", method: "confirm", title: "确认执行？" },
  ];
  const session = {
    isStreaming: false,
    streamingMessage: undefined,
    getPendingExtensionUiRequests: () => pending,
    onEvent: () => () => {},
  };

  const { snapshotEvents } = extractSessionSnapshotEvents(session, "pending-replay", []);
  const connected = snapshotEvents.find((event) => event.type === "connected");
  assert.deepEqual(connected.pendingExtensionUiIds, ["ask-pending-1", "confirm-pending-2"]);
  assert.deepEqual(
    snapshotEvents.filter((event) => event.type === "extension_ui_request").map((event) => event.id),
    ["ask-pending-1", "confirm-pending-2"],
  );
});

test("extractSessionSnapshotEvents does not duplicate a pending request that is already buffered", () => {
  const request = { type: "extension_ui_request", id: "ask-buffered", method: "confirm", title: "确认执行？" };
  const session = {
    isStreaming: false,
    streamingMessage: undefined,
    getPendingExtensionUiRequests: () => [request],
    onEvent: () => () => {},
  };

  const { snapshotEvents } = extractSessionSnapshotEvents(session, "pending-dedupe", [request]);
  assert.deepEqual(
    snapshotEvents.filter((event) => event.type === "extension_ui_request").map((event) => event.id),
    ["ask-buffered"],
  );
  assert.deepEqual(
    snapshotEvents.find((event) => event.type === "connected").pendingExtensionUiIds,
    ["ask-buffered"],
  );
});
