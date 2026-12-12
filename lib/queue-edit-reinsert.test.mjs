import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const mod = await jiti.import("/app/lib/composer-queue-client.ts");

function memoryWindow() {
  const data = new Map();
  const original = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, String(v)),
      removeItem: (k) => data.delete(k),
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    restore() {
      if (original === undefined) delete globalThis.window;
      else globalThis.window = original;
    },
  };
}

test("a re-edited middle queued message returns to its original slot instead of the tail", async () => {
  const win = memoryWindow();
  try {
    const sid = "session-reinsert-middle";
    mod.clearQueueEditSlots(sid);
    const tokens = ["t-a", "t-b", "t-c"];
    // t-b is recalled from the middle of the follow-up class.
    mod.rememberQueueEditSlot({ sessionId: sid, kind: "follow-up", kindTokens: tokens, indexInKind: 1, text: "B text" });
    // After the recall the class holds [t-a, t-c]; the re-send appended a new token.
    const snapshot = {
      version: 2,
      reorder: true,
      steering: [],
      followUp: [
        { token: "t-a", text: "A text", imageCount: 0 },
        { token: "t-c", text: "C text", imageCount: 0 },
        { token: "t-new", text: "B text", imageCount: 0 },
      ],
    };
    const calls = [];
    const applied = await mod.applyQueueEditReinsert(sid, "follow-up", "B text", {
      fetchActions: async () => snapshot,
      reorder: async (sessionId, expectedTokens, token, beforeToken) => {
        calls.push({ sessionId, expectedTokens, token, beforeToken });
        return true;
      },
    });
    assert.equal(applied, true);
    assert.deepEqual(calls, [{
      sessionId: sid,
      expectedTokens: ["t-a", "t-c", "t-new"],
      token: "t-new",
      beforeToken: "t-c",
    }]);
    // Slot is consumed once applied, so a later send cannot move another row.
    assert.equal(await mod.applyQueueEditReinsert(sid, "follow-up", "B text", { fetchActions: async () => snapshot, reorder: async () => true }), false);
  } finally {
    win.restore();
  }
});

test("a recalled tail message needs no reorder because enqueue already reproduces its position", async () => {
  const win = memoryWindow();
  try {
    const sid = "session-reinsert-tail";
    mod.clearQueueEditSlots();
    const slot = mod.rememberQueueEditSlot({ sessionId: sid, kind: "follow-up", kindTokens: ["t-a", "t-tail"], indexInKind: 1, text: "tail text" });
    assert.equal(slot?.wasTail, true, "the recalled row must be recorded as the tail");
    let reorders = 0;
    let fetches = 0;
    const applied = await mod.applyQueueEditReinsert(sid, "follow-up", "tail text", {
      fetchActions: async () => { fetches += 1; return null; },
      reorder: async () => { reorders += 1; return true; },
    });
    assert.equal(applied, false);
    assert.equal(reorders, 0, "tail never reorders");
    assert.equal(fetches, 0, "tail never reads the queue");
  } finally {
    win.restore();
  }
});

test("a vanished neighbour or ambiguous new token never guesses a position", async () => {
  const win = memoryWindow();
  try {
    const sid = "session-reinsert-neighbour-gone";
    mod.clearQueueEditSlots(sid);
    mod.rememberQueueEditSlot({ sessionId: sid, kind: "follow-up", kindTokens: ["t-a", "t-b", "t-c"], indexInKind: 1, text: "B text" });
    let reorders = 0;
    const gone = await mod.applyQueueEditReinsert(sid, "follow-up", "B text", {
      fetchActions: async () => ({
        version: 2,
        reorder: true,
        steering: [],
        followUp: [
          { token: "t-a", text: "A text", imageCount: 0 },
          { token: "t-new", text: "B text", imageCount: 0 },
        ],
      }),
      reorder: async () => { reorders += 1; return true; },
    });
    assert.equal(gone, false);
    assert.equal(reorders, 0, "missing neighbour leaves the queue untouched");

    const sid2 = "session-reinsert-ambiguous";
    mod.clearQueueEditSlots();
    mod.rememberQueueEditSlot({ sessionId: sid2, kind: "follow-up", kindTokens: ["t-a", "t-b", "t-c"], indexInKind: 1, text: "B text" });
    const ambiguous = await mod.applyQueueEditReinsert(sid2, "follow-up", "B text", {
      fetchActions: async () => ({
        version: 2,
        reorder: true,
        steering: [],
        followUp: [
          { token: "t-a", text: "A text", imageCount: 0 },
          { token: "t-new-1", text: "B text", imageCount: 0 },
          { token: "t-c", text: "C text", imageCount: 0 },
          { token: "t-new-2", text: "B text", imageCount: 0 },
        ],
      }),
      reorder: async () => { reorders += 1; return true; },
    });
    assert.equal(ambiguous, false);
    assert.equal(reorders, 0, "two candidate tokens are never guessed");
  } finally {
    win.restore();
  }
});

test("slots are scoped per session and per kind, so other queues are never moved", async () => {
  const win = memoryWindow();
  try {
    const sid = "session-reinsert-scope";
    mod.clearQueueEditSlots();
    mod.rememberQueueEditSlot({ sessionId: sid, kind: "steer", kindTokens: ["s-a", "s-b", "s-c"], indexInKind: 1, text: "B text" });
    // A follow-up submission with the same text must not consume the steer slot.
    const wrongKind = await mod.applyQueueEditReinsert(sid, "follow-up", "B text", {
      fetchActions: async () => ({ version: 2, reorder: true, steering: [], followUp: [] }),
      reorder: async () => true,
    });
    assert.equal(wrongKind, false);
    // The steer slot is still recorded and applies when the steer re-send arrives.
    const applied = await mod.applyQueueEditReinsert(sid, "steer", "B text", {
      fetchActions: async () => ({
        version: 2,
        reorder: true,
        steering: [
          { token: "s-a", text: "A", imageCount: 0 },
          { token: "s-c", text: "C", imageCount: 0 },
          { token: "s-new", text: "B text", imageCount: 0 },
        ],
        followUp: [],
      }),
      reorder: async () => true,
    });
    assert.equal(applied, true);
  } finally {
    win.restore();
  }
});
