import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const {
  computePercentile,
  createRuntimeTelemetryController,
  DEFAULT_TEMP_CLEANUP_TTL_MS,
  getRuntimeTelemetrySnapshot,
  runSafeStorageCleanup,
  startRuntimeTelemetry,
  stopRuntimeTelemetry,
} = await jiti.import("./runtime-telemetry.ts");

test("samples memory and perf_hooks event-loop metrics and counts jank spikes", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let wall = 10_000;
  let perf = 1_000;
  let enabled = false;
  let disabled = false;

  const fakeHistogram = {
    count: 5,
    max: 145_000_000, // 145 ms
    enable() { enabled = true; return true; },
    disable() { disabled = true; return true; },
    reset() {},
    percentile(p) {
      if (p === 50) return 12_500_000; // 12.5 ms
      if (p === 95) return 84_200_000; // 84.2 ms
      return 0;
    },
  };

  const controller = createRuntimeTelemetryController({
    sampleIntervalMs: 100,
    jankThresholdMs: 100,
    cleanupEnabled: false,
    monitorEventLoopDelayFn: () => fakeHistogram,
    memoryUsageFn: () => ({
      rss: 100_000_000,
      heapUsed: 40_000_000,
      heapTotal: 60_000_000,
      external: 2_000_000,
      arrayBuffers: 1_000_000,
    }),
    nowFn: () => wall,
    perfNowFn: () => perf,
  });

  controller.start();
  assert.equal(enabled, true);
  assert.equal(controller.isActive(), true);

  // Tick 1: normal 105 ms elapsed -> 5 ms lag (no jank)
  wall += 105;
  perf += 105;
  t.mock.timers.tick(100);

  // Tick 2: stalled 260 ms elapsed -> 160 ms lag (jank!)
  wall += 260;
  perf += 260;
  t.mock.timers.tick(100);

  const snap = controller.getSnapshot();
  assert.equal(snap.sampledAt, wall);
  assert.deepEqual(snap.memory, {
    rssBytes: 100_000_000,
    heapUsedBytes: 40_000_000,
    heapTotalBytes: 60_000_000,
    externalBytes: 2_000_000,
    arrayBuffersBytes: 1_000_000,
  });
  assert.equal(snap.eventLoop.active, true);
  assert.equal(snap.eventLoop.source, "perf_hooks");
  assert.equal(snap.eventLoop.p50Ms, 12.5);
  assert.equal(snap.eventLoop.p95Ms, 84.2);
  assert.equal(snap.eventLoop.maxMs, 160);
  assert.equal(snap.eventLoop.jankCount, 1);
  assert.equal(snap.eventLoop.lastJankAt, wall);
  assert.equal(snap.eventLoop.lastJankMs, 160);

  controller.stop();
  assert.equal(disabled, true);
  assert.equal(controller.isActive(), false);
});

test("falls back cleanly to timer-based lag sampling when monitorEventLoopDelay is unavailable", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let wall = 50_000;
  let perf = 0;

  const controller = createRuntimeTelemetryController({
    sampleIntervalMs: 100,
    jankThresholdMs: 100,
    cleanupEnabled: false,
    monitorEventLoopDelayFn: () => {
      throw new Error("monitorEventLoopDelay unsupported");
    },
    nowFn: () => wall,
    perfNowFn: () => perf,
  });

  controller.start();
  const lags = [10, 20, 30, 140];
  for (const lag of lags) {
    wall += 100 + lag;
    perf += 100 + lag;
    t.mock.timers.tick(100);
  }

  const snap = controller.getSnapshot();
  assert.equal(snap.eventLoop.source, "timer_fallback");
  assert.equal(snap.eventLoop.sampleCount, 4);
  assert.equal(snap.eventLoop.p50Ms, computePercentile(lags, 50));
  assert.equal(snap.eventLoop.p95Ms, computePercentile(lags, 95));
  assert.equal(snap.eventLoop.maxMs, 140);
  assert.equal(snap.eventLoop.jankCount, 1);
  assert.equal(snap.eventLoop.lastJankMs, 140);
  controller.stop();
});

test("safe storage cleanup removes only expired temp/cache files and never touches .jsonl, fresh files, sessions, or symlinks", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "pi-web-telemetry-clean-"));
  try {
    const fakeAgentDir = join(sandbox, "agent");
    const fakeTmpRoot = join(sandbox, "tmp");
    const exportDir = join(fakeTmpRoot, "pi-web-export");
    const prefixOldDir = join(fakeTmpRoot, "pi-web-model-test-old");
    const prefixFreshDir = join(fakeTmpRoot, "pi-web-model-test-fresh");
    const agentCacheDir = join(fakeAgentDir, "cache");
    const sessionsDir = join(fakeAgentDir, "sessions");
    const outsideDir = join(sandbox, "outside");

    await mkdir(exportDir, { recursive: true });
    await mkdir(prefixOldDir, { recursive: true });
    await mkdir(prefixFreshDir, { recursive: true });
    await mkdir(agentCacheDir, { recursive: true });
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const nowMs = Date.now();
    const expiredDate = new Date(nowMs - DEFAULT_TEMP_CLEANUP_TTL_MS - 3_600_000);
    const freshDate = new Date(nowMs - 60_000);

    const oldExportFile = join(exportDir, "old.html");
    const freshExportFile = join(exportDir, "fresh.html");
    const protectedJsonlInCache = join(agentCacheDir, "never-delete.jsonl");
    const oldCacheFile = join(agentCacheDir, "stale.tmp");
    const sessionFile = join(sessionsDir, "user-session.jsonl");
    const oldPrefixFile = join(prefixOldDir, "probe.txt");
    const freshPrefixFile = join(prefixFreshDir, "probe.txt");
    const outsideTarget = join(outsideDir, "important.txt");
    const symlinkInCache = join(agentCacheDir, "link-to-outside.txt");

    await writeFile(oldExportFile, "old export content");
    await writeFile(freshExportFile, "fresh export content");
    await writeFile(protectedJsonlInCache, "{\"type\":\"message\"}\n");
    await writeFile(oldCacheFile, "stale cache bytes");
    await writeFile(sessionFile, "{\"type\":\"session\"}\n");
    await writeFile(oldPrefixFile, "old probe");
    await writeFile(freshPrefixFile, "fresh probe");
    await writeFile(outsideTarget, "must survive");
    await symlink(outsideTarget, symlinkInCache);

    for (const p of [oldExportFile, protectedJsonlInCache, oldCacheFile, sessionFile, oldPrefixFile, prefixOldDir]) {
      await utimes(p, expiredDate, expiredDate);
    }
    for (const p of [freshExportFile, freshPrefixFile, prefixFreshDir]) {
      await utimes(p, freshDate, freshDate);
    }

    const result = await runSafeStorageCleanup({
      agentDir: fakeAgentDir,
      tmpRoot: fakeTmpRoot,
      nowMs,
      ttlMs: DEFAULT_TEMP_CLEANUP_TTL_MS,
      targets: [
        { kind: "directory", root: exportDir },
        { kind: "prefix_dirs", parent: fakeTmpRoot, prefixes: ["pi-web-model-test-"] },
        { kind: "directory", root: agentCacheDir },
        // Even if explicitly misconfigured with sessions or agent root, safety guard refuses them!
        { kind: "directory", root: sessionsDir },
        { kind: "directory", root: fakeAgentDir },
      ],
    });

    assert.equal(existsSync(oldExportFile), false, "expired export html removed");
    assert.equal(existsSync(freshExportFile), true, "fresh export html preserved");
    assert.equal(existsSync(oldCacheFile), false, "expired cache file removed");
    assert.equal(existsSync(protectedJsonlInCache), true, ".jsonl file inside cache must never be touched");
    assert.equal(existsSync(sessionFile), true, "sessions/*.jsonl must never be touched");
    assert.equal(existsSync(prefixOldDir), false, "expired prefix temp dir removed");
    assert.equal(existsSync(prefixFreshDir), true, "fresh prefix temp dir preserved");
    assert.equal(existsSync(outsideTarget), true, "symlink target outside temp dir must never be touched");
    assert.equal(existsSync(symlinkInCache), true, "symlink itself skipped safely");

    assert.ok(result.removedEntries >= 3);
    assert.ok(result.reclaimedBytes > 0);
    assert.ok(result.skippedProtected >= 4);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("global singleton start/stop exposes non-sensitive telemetry without leaking paths", () => {
  stopRuntimeTelemetry();
  try {
    const idleSnap = getRuntimeTelemetrySnapshot(1_000);
    assert.equal(idleSnap.eventLoop.active, false);
    assert.equal(typeof idleSnap.memory.rssBytes, "number");

    startRuntimeTelemetry({ cleanupEnabled: false, sampleIntervalMs: 500 });
    const liveSnap = getRuntimeTelemetrySnapshot(2_000);
    assert.equal(liveSnap.eventLoop.active, true);
    assert.ok(["perf_hooks", "timer_fallback"].includes(liveSnap.eventLoop.source));
    const serialized = JSON.stringify(liveSnap);
    assert.equal(serialized.includes(process.cwd()), false);
    assert.equal(serialized.includes(homedir()), false);
    assert.equal(serialized.includes(tmpdir()), false);
  } finally {
    stopRuntimeTelemetry();
  }
});

test("event-loop stall ring buffer captures active route labels without leaking paths", async () => {
  const { createRuntimeTelemetryController, beginTrackedHttpRequest } = await import("./runtime-telemetry.ts");
  const logged = [];
  let fakePerf = 0;
  let fakeNow = 10_000;
  const controller = createRuntimeTelemetryController({
    cleanupEnabled: false,
    sampleIntervalMs: 100,
    jankThresholdMs: 50,
    stallThresholdMs: 500,
    monitorEventLoopDelayFn: null,
    nowFn: () => fakeNow,
    perfNowFn: () => fakePerf,
    memoryUsageFn: () => ({ rss: 128 * 1024 * 1024, heapUsed: 0, heapTotal: 0, external: 0, arrayBuffers: 0 }),
    onStall: (rec) => logged.push(rec),
  });
  const endReq = beginTrackedHttpRequest("GET /api/sessions");
  try {
    controller.start();
    fakePerf = 2_600;
    fakeNow = 12_600;
    await new Promise((r) => setTimeout(r, 150));
    const snap = controller.getSnapshot(fakeNow);
    assert.ok(snap.eventLoop.stallCount >= 1);
    assert.ok(snap.eventLoop.recentStalls.length >= 1);
    assert.equal(snap.eventLoop.recentStalls[0].activeRoutes["GET /api/sessions"], 1);
    assert.ok(logged.length >= 1);
  } finally {
    endReq();
    controller.stop();
  }
});
