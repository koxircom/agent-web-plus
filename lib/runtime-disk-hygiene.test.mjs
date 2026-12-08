import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { pruneCodexAutoUpdateDir } = await jiti.import("./runtime-disk-hygiene.ts");

test("pruneCodexAutoUpdateDir keeps newest 2 semver versions, active symlink target, and purges old .tmp/.part", () => {
  const root = mkdtempSync(join(tmpdir(), "codex-hygiene-"));
  try {
    for (const ver of ["0.99.0", "0.101.0", "0.102.0", "0.103.0"]) {
      const dir = join(root, ver);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "codex"), ver.repeat(100));
    }
    // Pin an older version via symlink to ensure active release is preserved.
    try {
      symlinkSync(join(root, "0.99.0"), join(root, "current"));
    } catch {
      // On environments where symlinks are restricted, skip symlink check gracefully.
    }

    const oldTmp = join(root, "download.tmp");
    const freshPart = join(root, "fresh.part");
    writeFileSync(oldTmp, "stale");
    writeFileSync(freshPart, "fresh");
    const now = Date.now();
    const staleDate = new Date(now - 26 * 60 * 60 * 1000);
    utimesSync(oldTmp, staleDate, staleDate);

    const res = pruneCodexAutoUpdateDir({ rootDir: root, keepVersions: 2, tempMaxAgeMs: 24 * 60 * 60 * 1000, nowMs: now });
    assert.equal(existsSync(join(root, "0.103.0")), true);
    assert.equal(existsSync(join(root, "0.102.0")), true);
    assert.equal(existsSync(join(root, "0.101.0")), false);
    if (existsSync(join(root, "current"))) {
      assert.equal(existsSync(join(root, "0.99.0")), true);
    }
    assert.equal(existsSync(oldTmp), false);
    assert.equal(existsSync(freshPart), true);
    assert.ok(res.removedVersions.includes("0.101.0"));
    assert.ok(res.removedTempEntries.includes("download.tmp"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
