import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { recallOptimisticSteerEntry } = await jiti.import("./optimistic-steer-recall.ts");

test("recallOptimisticSteerEntry tombstones identity and removes optimistic bubble on success", async () => {
  const marked = [];
  const removed = [];
  const entry = {
    sessionId: "sess-1",
    token: "tok-1",
    requestId: "req-1",
    text: "请先等等",
    timestamp: 1_700_000_000_000,
    status: "promoted",
  };
  const res = await recallOptimisticSteerEntry({
    entry,
    onRestoreRecall: async (payload) => {
      assert.equal(payload.entries[0]?.requestId, "req-1");
      return true;
    },
    recallFn: async ({ sessionId, token, onRestoreRecall }) => {
      assert.equal(sessionId, "sess-1");
      assert.equal(token, "tok-1");
      await onRestoreRecall({
        sessionId,
        targetDraftKey: sessionId,
        entries: [{ text: "请先等等" }],
      });
      return { token, text: "请先等等", images: [] };
    },
    markRecalledFn: (sid, tok, reqId) => marked.push([sid, tok, reqId]),
    removeEntryFn: (sid, tok) => removed.push([sid, tok]),
  });

  assert.deepEqual(res, { ok: true });
  assert.deepEqual(marked, [["sess-1", "tok-1", "req-1"]]);
  assert.deepEqual(removed, [["sess-1", "tok-1"]]);
});

test("recallOptimisticSteerEntry preserves bubble and returns error message on failure", async () => {
  const marked = [];
  const removed = [];
  const entry = {
    sessionId: "sess-2",
    token: "tok-2",
    requestId: "req-2",
    text: "保留我",
    timestamp: 1_700_000_000_000,
    status: "promoted",
  };
  const res = await recallOptimisticSteerEntry({
    entry,
    onRestoreRecall: async () => true,
    recallFn: async () => {
      throw new Error("消息已被模型消费");
    },
    markRecalledFn: (sid, tok, reqId) => marked.push([sid, tok, reqId]),
    removeEntryFn: (sid, tok) => removed.push([sid, tok]),
  });

  assert.equal(res.ok, false);
  assert.equal(res.error, "消息已被模型消费");
  assert.deepEqual(marked, []);
  assert.deepEqual(removed, []);
});
