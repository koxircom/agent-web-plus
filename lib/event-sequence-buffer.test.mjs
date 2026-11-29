import assert from "node:assert/strict";
import test from "node:test";
import {
  ChannelSequenceBufferRegistry,
  DEFAULT_EVENT_BUFFER_MAX_BYTES,
  DEFAULT_EVENT_BUFFER_MAX_ITEMS,
  EventSequenceBuffer,
  estimateEventByteSize,
  getSharedMultiplexSequenceRegistry,
  resetSharedMultiplexSequenceRegistryForTesting,
} from "./event-sequence-buffer.ts";

test("defaults match LiveStreamBudget limits (1000 items, 8 MiB)", () => {
  assert.equal(DEFAULT_EVENT_BUFFER_MAX_ITEMS, 1000);
  assert.equal(DEFAULT_EVENT_BUFFER_MAX_BYTES, 8 * 1024 * 1024);
  const buf = new EventSequenceBuffer();
  assert.equal(buf.maxItems, 1000);
  assert.equal(buf.maxBytes, 8 * 1024 * 1024);
  assert.equal(buf.earliestSeq, null);
  assert.equal(buf.latestSeq, 0);
});

test("appends monotonically and replays exact missed events after cursor", () => {
  let clock = 1000;
  const buf = new EventSequenceBuffer({ maxItems: 10, maxBytes: 64 * 1024, now: () => ++clock });

  const e1 = buf.append("browser-title", { revision: 1, title: "A" });
  const e2 = buf.append("running", { runningSessionIds: ["s1"] });
  const e3 = buf.append("browser-title", { revision: 2, title: "B" });
  const e4 = buf.append("agent:s1", { type: "agent_start" });

  assert.deepEqual([e1.seq, e2.seq, e3.seq, e4.seq], [1, 2, 3, 4]);
  assert.equal(buf.earliestSeq, 1);
  assert.equal(buf.latestSeq, 4);

  const fromStart = buf.replayAfter(0);
  assert.equal(fromStart.gap, false);
  assert.deepEqual(fromStart.events.map((e) => e.seq), [1, 2, 3, 4]);

  const afterTwo = buf.replayAfter(2);
  assert.equal(afterTwo.gap, false);
  assert.deepEqual(afterTwo.events.map((e) => e.seq), [3, 4]);

  const filtered = buf.replayAfter(0, { channels: ["browser-title"] });
  assert.equal(filtered.gap, false);
  assert.deepEqual(filtered.events.map((e) => e.seq), [1, 3]);

  const upToDate = buf.replayAfter(4);
  assert.equal(upToDate.gap, false);
  assert.deepEqual(upToDate.events, []);
});

test("evicts oldest entries by maxItems budget and reports gap when cursor fell behind", () => {
  const buf = new EventSequenceBuffer({ maxItems: 4, maxBytes: 1024 * 1024 });
  for (let i = 1; i <= 7; i++) {
    buf.append("agent:s1", { idx: i });
  }

  // Retained window holds seq 4, 5, 6, 7; seq 1..3 evicted.
  assert.equal(buf.size, 4);
  assert.equal(buf.earliestSeq, 4);
  assert.equal(buf.latestSeq, 7);
  assert.equal(buf.evictedThroughSeq, 3);

  // Cursor at 2 missed seq 3 -> gap!
  const gapRes = buf.replayAfter(2);
  assert.equal(gapRes.gap, true);
  assert.equal(gapRes.reason, "evicted");
  assert.equal(gapRes.earliestSeq, 4);
  assert.equal(gapRes.latestSeq, 7);
  assert.deepEqual(gapRes.events, []);

  // Cursor at 3 (exact boundary: seq 3 already seen) -> exact replay 4..7, NO gap!
  const boundaryRes = buf.replayAfter(3);
  assert.equal(boundaryRes.gap, false);
  assert.deepEqual(boundaryRes.events.map((e) => e.seq), [4, 5, 6, 7]);
});

test("enforces UTF-8 byte budget eviction and handles oversized single events safely", () => {
  // Small byte cap: 500 bytes.
  const buf = new EventSequenceBuffer({ maxItems: 100, maxBytes: 500 });
  const chunk = "x".repeat(150);

  buf.append("agent:s1", { text: chunk }); // ~200 B -> retained
  buf.append("agent:s1", { text: chunk }); // ~400 B -> retained
  assert.equal(buf.size, 2);
  assert.ok(buf.totalBytes <= 500);

  buf.append("agent:s1", { text: chunk }); // pushes over 500 B -> evicts seq 1
  assert.equal(buf.size, 2);
  assert.equal(buf.earliestSeq, 2);
  assert.equal(buf.evictedThroughSeq, 1);
  assert.ok(buf.totalBytes <= 500);

  // Single oversized payload (>500 B) must NOT sit in buffer, must trigger gap for older cursors.
  const huge = buf.append("agent:s1", { text: "z".repeat(800) });
  assert.equal(huge.seq, 4);
  assert.equal(buf.size, 0);
  assert.equal(buf.totalBytes, 0);
  assert.equal(buf.evictedThroughSeq, 4);
  assert.equal(buf.getStats().oversizedCount, 1);

  const missedHuge = buf.replayAfter(3);
  assert.equal(missedHuge.gap, true);
  assert.equal(missedHuge.reason, "evicted");
  assert.equal(missedHuge.earliestSeq, null);
  assert.equal(missedHuge.latestSeq, 4);

  // Client already at seq 4 is caught up; next small event seq 5 replays cleanly.
  assert.equal(buf.replayAfter(4).gap, false);
  buf.append("agent:s1", { text: "small" });
  const afterHuge = buf.replayAfter(4);
  assert.equal(afterHuge.gap, false);
  assert.deepEqual(afterHuge.events.map((e) => e.seq), [5]);
});

test("detects server restart (afterSeq ahead of latestSeq) and invalid cursors", () => {
  const buf = new EventSequenceBuffer({ maxItems: 10, maxBytes: 4096 });
  assert.equal(buf.replayAfter(0).gap, false);

  const aheadEmpty = buf.replayAfter(5);
  assert.equal(aheadEmpty.gap, true);
  assert.equal(aheadEmpty.reason, "ahead");

  buf.append("running", { v: 1 });
  const aheadPopulated = buf.replayAfter(2);
  assert.equal(aheadPopulated.gap, true);
  assert.equal(aheadPopulated.reason, "ahead");

  const invalidNeg = buf.replayAfter(-1);
  assert.equal(invalidNeg.gap, true);
  assert.equal(invalidNeg.reason, "invalid");

  const invalidNan = buf.replayAfter(Number.NaN);
  assert.equal(invalidNan.gap, true);
  assert.equal(invalidNan.reason, "invalid");
});

test("estimateEventByteSize handles multibyte UTF-8 and circular objects safely", () => {
  const ascii = estimateEventByteSize({ text: "hello" }, "running");
  const cjk = estimateEventByteSize({ text: "你好世界测试" }, "browser-title");
  assert.ok(cjk > ascii);

  const circular = {};
  circular.self = circular;
  assert.ok(estimateEventByteSize(circular, "agent:1") > 0);
});

test("ChannelSequenceBufferRegistry isolates quiet channels from noisy channel eviction under global budget", () => {
  const reg = new ChannelSequenceBufferRegistry({ maxItems: 6, maxBytes: 4096 });

  const t1 = reg.publish("browser-title", { revision: 1, title: "Workspace" }); // seq 1
  const r1 = reg.publish("running", { runningSessionIds: ["s1"] }); // seq 2
  assert.equal(t1.seq, 1);
  assert.equal(r1.seq, 2);

  // Flood noisy agent channel past global maxItems = 6.
  for (let i = 0; i < 8; i++) {
    reg.publish("agent:s1", { delta: `chunk-${i}` }); // seq 3..10
  }

  const globalStats = reg.getGlobalStats();
  assert.equal(globalStats.latestSeq, 10);
  assert.ok(globalStats.totalItems <= 6);
  assert.ok(globalStats.totalBytes <= 4096);

  // Quiet channel `browser-title` still retains seq 1; client reconnecting at afterSeq=0 gets no gap!
  const titleReplay = reg.replayAfter(0, ["browser-title"]);
  assert.equal(titleReplay.gap, false);
  assert.deepEqual(titleReplay.events.map((e) => e.seq), [1]);

  // Client subscribed to `browser-title` + `running` with afterSeq=10 (from global seq) is up to date!
  const upToDate = reg.replayAfter(10, ["browser-title", "running"]);
  assert.equal(upToDate.gap, false);
  assert.deepEqual(upToDate.events, []);

  // Client subscribed to noisy `agent:s1` with afterSeq=2 sees gap on `agent:s1` only.
  const mixed = reg.replayAfter(2, ["browser-title", "agent:s1"]);
  assert.equal(mixed.gap, true);
  assert.equal(mixed.reason, "evicted");
  assert.deepEqual(mixed.gapChannels.map((g) => g.channel), ["agent:s1"]);
});

test("ChannelSequenceBufferRegistry merges multi-channel replay in strict seq order and shares singleton", () => {
  const reg = resetSharedMultiplexSequenceRegistryForTesting({ maxItems: 50, maxBytes: 64 * 1024 });
  assert.equal(getSharedMultiplexSequenceRegistry(), reg);

  reg.publish("browser-title", { revision: 1 }); // 1
  reg.publish("running", { count: 1 }); // 2
  reg.publish("agent:a", { type: "agent_start" }); // 3
  reg.publish("browser-title", { revision: 2 }); // 4
  reg.publish("agent:b", { type: "agent_start" }); // 5

  const replay = reg.replayAfter(1, ["browser-title", "agent:a"]);
  assert.equal(replay.gap, false);
  assert.deepEqual(
    replay.events.map((e) => [e.seq, e.channel]),
    [
      [3, "agent:a"],
      [4, "browser-title"],
    ],
  );
});
