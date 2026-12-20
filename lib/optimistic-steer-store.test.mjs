import assert from "node:assert/strict";
import test from "node:test";
import {
  addOptimisticSteer,
  getOptimisticSteers,
  isOptimisticSteerActive,
  markOptimisticSteerPromoted,
  reconcileOptimisticSteers,
} from "./optimistic-steer-store.ts";

test("two consecutive identical-text steers reconcile 1-to-1 without bouncing the second back", () => {
  const sid = `steer-test-${Date.now()}-1`;
  const t0 = 1_700_000_000_000;

  addOptimisticSteer({ sessionId: sid, token: "tok-1", text: "测试下", timestamp: t0 });
  markOptimisticSteerPromoted(sid, "tok-1");
  addOptimisticSteer({ sessionId: sid, token: "tok-2", text: "测试下", timestamp: t0 + 800 });
  markOptimisticSteerPromoted(sid, "tok-2");

  // Server echoes ONLY the first "测试下" user message.
  const changed1 = reconcileOptimisticSteers(sid, [
    { role: "user", content: "测试下", timestamp: t0 + 1200 },
  ]);
  assert.equal(changed1, true);
  assert.equal(isOptimisticSteerActive(sid, "tok-1"), false, "first steer should reconcile");
  assert.equal(isOptimisticSteerActive(sid, "tok-2"), true, "second steer MUST stay hidden (not bounce back)");
  assert.equal(getOptimisticSteers(sid).length, 1);

  // Repeated reconcile with the same single echo must NOT drop the second steer.
  const changedRepeat = reconcileOptimisticSteers(sid, [
    { role: "user", content: "测试下", timestamp: t0 + 1200 },
  ]);
  assert.equal(changedRepeat, false);
  assert.equal(isOptimisticSteerActive(sid, "tok-2"), true);

  // Once the second "测试下" actually echoes, the second steer reconciles cleanly.
  const changed2 = reconcileOptimisticSteers(sid, [
    { role: "user", content: "测试下", timestamp: t0 + 1200 },
    { role: "user", content: "测试下", timestamp: t0 + 3500 },
  ]);
  assert.equal(changed2, true);
  assert.equal(isOptimisticSteerActive(sid, "tok-2"), false);
  assert.equal(getOptimisticSteers(sid).length, 0);
});

test("sequential identical-text steer added after first echo does not re-consume the first message", () => {
  const sid = `steer-test-${Date.now()}-2`;
  const t0 = 1_700_000_010_000;

  addOptimisticSteer({ sessionId: sid, token: "seq-1", text: "测试下", timestamp: t0 });
  assert.equal(
    reconcileOptimisticSteers(sid, [{ role: "user", content: "测试下", timestamp: t0 + 500 }]),
    true,
  );
  assert.equal(getOptimisticSteers(sid).length, 0);

  // User sends a second identical steer 2s later (inside the 10s window of msg1).
  addOptimisticSteer({ sessionId: sid, token: "seq-2", text: "测试下", timestamp: t0 + 2000 });
  assert.equal(
    reconcileOptimisticSteers(sid, [{ role: "user", content: "测试下", timestamp: t0 + 500 }]),
    false,
    "already-consumed first message must not prematurely reconcile second steer",
  );
  assert.equal(isOptimisticSteerActive(sid, "seq-2"), true);

  assert.equal(
    reconcileOptimisticSteers(sid, [
      { role: "user", content: "测试下", timestamp: t0 + 500 },
      { role: "user", content: "测试下", timestamp: t0 + 2600 },
    ]),
    true,
  );
  assert.equal(isOptimisticSteerActive(sid, "seq-2"), false);
});

test("requestId-matched steer never steals another identical-text steer", () => {
  const sid = `steer-test-${Date.now()}-3`;
  const t0 = 1_700_000_020_000;

  addOptimisticSteer({ sessionId: sid, token: "req-tok-1", requestId: "r1", text: "测试下", timestamp: t0 });
  addOptimisticSteer({ sessionId: sid, token: "req-tok-2", requestId: "r2", text: "测试下", timestamp: t0 + 100 });

  assert.equal(
    reconcileOptimisticSteers(sid, [{ role: "user", content: "测试下", requestId: "r2", timestamp: t0 + 500 }]),
    true,
  );
  assert.equal(isOptimisticSteerActive(sid, "req-tok-2", "r2"), false);
  assert.equal(isOptimisticSteerActive(sid, "req-tok-1", "r1"), true, "r1 must not be removed by r2 echo");
});

test("getMessageRequestId resolver clears duplicate steer bubble even when timestamp diverges", () => {
  const sid = `steer-test-${Date.now()}-4`;
  const t0 = 1_700_000_050_000;
  const reqMap = new WeakMap();
  const serverMsg = { role: "user", content: "调整一下排版", timestamp: t0 - 60_000 };
  reqMap.set(serverMsg, "req-weakmap-1");

  addOptimisticSteer({ sessionId: sid, token: "wm-tok-1", requestId: "req-weakmap-1", text: "调整一下排版", timestamp: t0 });
  markOptimisticSteerPromoted(sid, "wm-tok-1");

  assert.equal(reconcileOptimisticSteers(sid, [serverMsg]), false);
  assert.equal(isOptimisticSteerActive(sid, "wm-tok-1", "req-weakmap-1"), true);

  assert.equal(
    reconcileOptimisticSteers(sid, [serverMsg], {
      getMessageRequestId: (msg) => reqMap.get(msg),
    }),
    true,
  );
  assert.equal(isOptimisticSteerActive(sid, "wm-tok-1", "req-weakmap-1"), false);
});
