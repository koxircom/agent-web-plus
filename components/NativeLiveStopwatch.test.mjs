import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  NativeLiveStopwatch,
  formatLiveTaskElapsed,
  getLiveStopwatchText,
  startLiveStopwatchInterval,
} = await jiti.import("./NativeLiveStopwatch.tsx");

test("formats live elapsed time using the existing stopwatch units", () => {
  assert.equal(formatLiveTaskElapsed(1000, 13_345), "12.3s");
  assert.equal(formatLiveTaskElapsed(0, 119_600), "2分0秒");
  assert.equal(formatLiveTaskElapsed(0, 121_000), "2分1秒");
  assert.equal(formatLiveTaskElapsed(0, 3_599_600), "1小时0分");
  assert.equal(formatLiveTaskElapsed(0, 3_661_000), "1小时1分1秒");
  assert.equal(formatLiveTaskElapsed(0, 7_200_000), "2小时0分");
  assert.equal(formatLiveTaskElapsed(5000, 0), "0.0s");
});

test("switches visibility, timing identity, and approximate labeling without stale elapsed state", () => {
  const now = 10_000;
  const timing = { taskId: "task-a", startedAt: 0 };
  assert.equal(getLiveStopwatchText(true, timing, now), "⏱️ 运行中 10.0s");
  assert.equal(getLiveStopwatchText(false, timing, now), null);
  assert.equal(getLiveStopwatchText(true, null, now), null);
  assert.equal(getLiveStopwatchText(true, { taskId: "task-b", startedAt: 5000 }, now), "⏱️ 运行中 5.0s");
  assert.equal(getLiveStopwatchText(true, { ...timing, approximate: true }, now), "⏱️ 运行中 约10.0s");
  assert.equal(getLiveStopwatchText(true, { ...timing, approximate: false }, now), "⏱️ 运行中 10.0s");
});

test("only starts a 400ms interval while enabled and clears it on teardown", () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const events = [];
  const intervalHandle = { id: "live-timer" };
  try {
    globalThis.setInterval = (callback, delay) => {
      events.push(["start", callback, delay]);
      return intervalHandle;
    };
    globalThis.clearInterval = (handle) => events.push(["clear", handle]);

    startLiveStopwatchInterval(false, true, () => {});
    assert.equal(events.length, 0);
    startLiveStopwatchInterval(true, false, () => {});
    assert.equal(events.length, 0);

    const stop = startLiveStopwatchInterval(true, true, () => {});
    assert.equal(events[0][0], "start");
    assert.equal(events[0][2], 400);
    stop();
    assert.deepEqual(events[1], ["clear", intervalHandle]);
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

test("renders only when active timing is provided", () => {
  const timer = (timing) => renderToStaticMarkup(React.createElement(NativeLiveStopwatch, { timing }));
  assert.match(timer({ taskId: "task-a", startedAt: Date.now() - 1000 }), /class="pi-native-live-timer" data-pi-native-live-timer="true"/);
  assert.equal(timer(null), "");
});
