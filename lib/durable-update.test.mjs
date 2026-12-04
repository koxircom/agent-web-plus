import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createDurableReleaseChecker,
  getDurableUpdateStatus,
  readInstalledDurableVersion,
  readRunningDurableSidecarVersion,
} from "./durable-update.ts";

test("reads installed durable SDK version and sidecar runtime descriptor version cleanly", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-durable-ver-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const pkgDir = path.join(dir, "node_modules", "@earendil-works", "pi-durable");
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ version: "1.7.0" }), "utf8");

  const durableDir = path.join(dir, "agent", "durable");
  fs.mkdirSync(durableDir, { recursive: true });
  fs.writeFileSync(path.join(durableDir, "worker-runtime.json"), JSON.stringify({ durableVersion: "1.6.9" }), "utf8");

  assert.equal(readInstalledDurableVersion(dir), "1.7.0");
  assert.equal(readRunningDurableSidecarVersion(path.join(dir, "agent")), "1.6.9");
});

test("createDurableReleaseChecker caches responses and reports newer npm version", async () => {
  let calls = 0;
  let nowMs = 1_000_000;
  const checker = createDurableReleaseChecker({
    now: () => nowMs,
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ version: "1.8.0" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-durable-upd-"));
  try {
    const pkgDir = path.join(dir, "node_modules", "@earendil-works", "pi-durable");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ version: "1.7.0" }), "utf8");

    const r1 = await getDurableUpdateStatus({ cwd: dir, agentDir: dir, checker });
    assert.equal(r1.installedVersion, "1.7.0");
    assert.equal(r1.latestVersion, "1.8.0");
    assert.equal(r1.updateAvailable, true);
    assert.match(r1.releaseUrl, /1\.8\.0/);

    const r2 = await getDurableUpdateStatus({ cwd: dir, agentDir: dir, checker });
    assert.equal(r2.latestVersion, "1.8.0");
    assert.equal(calls, 1, "cache hit must avoid extra network request");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
