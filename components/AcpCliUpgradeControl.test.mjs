import test from "node:test";
import assert from "node:assert/strict";
import {
  formatAcpCompactProgressLabel,
  formatAcpTransferSizePair,
  formatAcpTransferSpeed,
} from "../lib/execution-engines/acp-cli-progress.ts";

test("AcpCliUpgradeControl formats live download size pair, speed, and resume attempts", () => {
  assert.equal(formatAcpTransferSizePair(50899778, 121189949), "48.5/115.6 MB");
  assert.equal(formatAcpTransferSpeed(139264), "136 KB/s");
  assert.equal(
    formatAcpCompactProgressLabel({
      state: "downloading",
      receivedBytes: 50899778,
      totalBytes: 121189949,
      percent: 42,
      speedBytesPerSec: 139264,
      attempt: 1,
      message: "",
      startedAt: 0,
      updatedAt: 0,
      error: null,
    }),
    "下载 42% · 48.5/115.6 MB · 136 KB/s",
  );
  assert.equal(
    formatAcpCompactProgressLabel({
      state: "downloading",
      receivedBytes: 60899778,
      totalBytes: 121189949,
      percent: 50,
      speedBytesPerSec: 2516582,
      attempt: 2,
      message: "",
      startedAt: 0,
      updatedAt: 0,
      error: null,
    }),
    "下载 50% · 58.1/115.6 MB · 2.4 MB/s · 续传#2",
  );
});
