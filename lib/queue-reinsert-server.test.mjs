import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });

/**
 * Ends here: a recalled queued message must be able to return to its exact slot.
 * This uses the REAL server queue owner (AgentSessionWrapper + queue-actions
 * reorderQueued), not a mock, so the ordering semantics are the shipped ones.
 */
test("real queue: a quoted-slot reorder moves a re-sent item back to its original place", async () => {
  const queueActions = await jiti.import("/app/lib/queue-actions.ts");

  const makeSession = (id) => ({
    sessionId: id,
    agent: { steeringQueue: { messages: [] }, followUpQueue: { messages: [] } },
    _steeringMessages: [],
    _followUpMessages: [],
    emit: () => {},
    _emitQueueUpdate: () => {},
    isStreaming: true,
  });

  const inner = makeSession("synthetic-reinsert");
  for (const text of ["第一条排队任务", "第二条排队任务", "第三条排队任务"]) {
    inner.agent.followUpQueue.messages.push({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
    inner._followUpMessages.push(text);
  }
  const snap = queueActions.snapshot(inner);
  assert.deepEqual(snap.followUp.map((x) => x.text), ["第一条排队任务", "第二条排队任务", "第三条排队任务"]);
  const tokens = snap.followUp.map((x) => x.token);

  // The middle item is recalled; the re-send lands at the tail by FIFO enqueue.
  queueActions.recall(inner, tokens[1]);
  assert.deepEqual(queueActions.snapshot(inner).followUp.map((x) => x.text), ["第一条排队任务", "第三条排队任务"]);
  inner.agent.followUpQueue.messages.push({ role: "user", content: [{ type: "text", text: "第二条排队任务（已编辑）" }], timestamp: Date.now() });
  inner._followUpMessages.push("第二条排队任务（已编辑）");
  assert.deepEqual(queueActions.snapshot(inner).followUp.map((x) => x.text), ["第一条排队任务", "第三条排队任务", "第二条排队任务（已编辑）"]);

  // The edit-slot reorder: move the re-sent item in front of its recorded next neighbour.
  const afterRecall = queueActions.snapshot(inner).followUp.map((x) => x.token);
  assert.equal(afterRecall.length, 3);
  const reinserted = afterRecall[2];
  const nextNeighbour = afterRecall[1];
  const applied = queueActions.reorderQueued(inner, afterRecall, reinserted, nextNeighbour);
  assert.equal(applied.version, 2);
  assert.deepEqual(
    queueActions.snapshot(inner).followUp.map((x) => x.text),
    ["第一条排队任务", "第二条排队任务（已编辑）", "第三条排队任务"],
    "the re-edited message must return to its original middle slot",
  );

  // Raw queue objects keep their identity and attachment order through the move.
  const rawTexts = inner.agent.followUpQueue.messages.map((m) => m.content[0].text);
  assert.deepEqual(rawTexts, ["第一条排队任务", "第二条排队任务（已编辑）", "第三条排队任务"]);
});

test("real reorder rejects a stale token snapshot so a concurrent queue drain cannot misfile a message", async () => {
  const queueActions = await jiti.import("/app/lib/queue-actions.ts");
  const inner = {
    sessionId: "synthetic-stale",
    agent: { steeringQueue: { messages: [] }, followUpQueue: { messages: [] } },
    _steeringMessages: [],
    _followUpMessages: [],
    emit: () => {},
    _emitQueueUpdate: () => {},
    isStreaming: true,
  };
  for (const text of ["A", "B", "C"]) {
    inner.agent.followUpQueue.messages.push({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
    inner._followUpMessages.push(text);
  }
  const staleTokens = queueActions.snapshot(inner).followUp.map((x) => x.token);
  // A drain removes the first item; the captured snapshot is now stale.
  inner.agent.followUpQueue.messages.shift();
  inner._followUpMessages.shift();
  assert.throws(
    () => queueActions.reorderQueued(inner, staleTokens, staleTokens[2], staleTokens[1]),
    /expectedTokens/,
    "a stale snapshot must fail closed instead of moving the wrong row",
  );
});
