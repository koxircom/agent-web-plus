import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_SNAPSHOT_IGNORED_NAMES,
  FS_CHECKPOINT_REF_ROOT,
  WorkspaceSnapshotError,
  captureWorkspaceSnapshot,
  listWorkspaceSnapshots,
  restoreWorkspaceSnapshot,
  sanitizeSnapshotSessionId,
  validateWorkspaceSnapshotRefForSession,
} from "./workspace-snapshot.ts";

async function createSnapshotFixture(t) {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-ws-snap-test-")));
  const agentDir = path.join(root, "agent");
  const workspaceDir = path.join(root, "workspace");
  const outsideDir = path.join(root, "outside");
  await mkdir(agentDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir };
  return { root, agentDir, workspaceDir, outsideDir, env };
}

test("captures content-addressed workspace snapshots, ignores heavy/VCS dirs, and skips escaping symlinks", async (t) => {
  const fx = await createSnapshotFixture(t);
  const sessionId = "ws-session-1";

  await writeFile(path.join(fx.workspaceDir, "app.txt"), "hello-v1\n", "utf8");
  await mkdir(path.join(fx.workspaceDir, "nested", "目录"), { recursive: true });
  await writeFile(path.join(fx.workspaceDir, "nested", "目录", "notes.md"), "中文笔记\n", "utf8");
  await writeFile(path.join(fx.workspaceDir, "run.sh"), "#!/bin/sh\necho ok\n", "utf8");
  await chmod(path.join(fx.workspaceDir, "run.sh"), 0o755);
  await symlink("app.txt", path.join(fx.workspaceDir, "internal-link.txt"));

  // Outside secret + escaping symlink (must be skipped)
  await writeFile(path.join(fx.outsideDir, "secret.txt"), "TOP_SECRET\n", "utf8");
  await symlink(path.join(fx.outsideDir, "secret.txt"), path.join(fx.workspaceDir, "escape-link.txt"));

  // Ignored directories & files
  for (const ignored of [".git", "node_modules", ".next", "dist", "build", "out", ".cache", ".turbo", "__pycache__", ".venv", "venv", "target"]) {
    assert.ok(DEFAULT_SNAPSHOT_IGNORED_NAMES.has(ignored));
    await mkdir(path.join(fx.workspaceDir, ignored), { recursive: true });
    await writeFile(path.join(fx.workspaceDir, ignored, "artifact.txt"), `keep-${ignored}\n`, "utf8");
  }
  await writeFile(path.join(fx.workspaceDir, ".DS_Store"), "mac-meta\n", "utf8");

  const cap = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "turn-1",
    summary: `Updated ${fx.workspaceDir}/app.txt with ghp_testfixture1234567890abcdef`,
    leafEntryId: "leaf-1",
    userEntryId: "user-1",
    env: fx.env,
  });

  assert.equal(cap.captured, true);
  assert.equal(cap.skipped, false);
  assert.equal(cap.checkpoint.ref, `${FS_CHECKPOINT_REF_ROOT}/${sessionId}/000001-turn-1`);
  assert.equal(cap.checkpoint.changedFilesCount, 4);
  assert.equal(cap.checkpoint.leafEntryId, "leaf-1");
  assert.equal(cap.checkpoint.userEntryId, "user-1");
  assert.ok(!cap.checkpoint.summary.includes(fx.workspaceDir));
  assert.ok(!cap.checkpoint.summary.includes("ghp_testfixture1234567890abcdef"));

  const safeId = sanitizeSnapshotSessionId(sessionId);
  const manifestPath = path.join(fx.agentDir, "state", "checkpoints", safeId, "manifests", "000001-turn-1.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const paths = manifest.files.map((f) => f.path);
  assert.ok(paths.includes("app.txt"));
  assert.ok(paths.includes("nested/目录/notes.md"));
  assert.ok(paths.includes("run.sh"));
  assert.ok(paths.includes("internal-link.txt"));
  assert.ok(!paths.includes("escape-link.txt"));
  assert.ok(!paths.some((p) => p.includes("node_modules") || p.includes(".git") || p === ".DS_Store"));

  const blobsDir = path.join(fx.agentDir, "state", "checkpoints", safeId, "blobs");
  const blobs = await readdir(blobsDir);
  assert.equal(blobs.length, 3);
});

test("restores target snapshot, removes post-snapshot files, preserves ignored dirs, and supports pre-rollback undo", async (t) => {
  const fx = await createSnapshotFixture(t);
  const sessionId = "ws-restore-1";

  await writeFile(path.join(fx.workspaceDir, "main.txt"), "state-1\n", "utf8");
  await writeFile(path.join(fx.workspaceDir, "exec.sh"), "#!/bin/sh\necho 1\n", "utf8");
  await chmod(path.join(fx.workspaceDir, "exec.sh"), 0o755);
  await mkdir(path.join(fx.workspaceDir, "node_modules", "pkg"), { recursive: true });
  await writeFile(path.join(fx.workspaceDir, "node_modules", "pkg", "index.js"), "module.exports=1;\n", "utf8");
  await writeFile(path.join(fx.workspaceDir, "big.bin"), "x".repeat(200), "utf8");

  const cp1 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t1",
    maxFileBytes: 100, // big.bin (>100B) is gracefully skipped & preserved
    env: fx.env,
  });
  assert.equal(cp1.captured, true);
  assert.deepEqual(cp1.skippedOversizedFiles, ["big.bin"]);

  // Mutate in Turn 2
  await writeFile(path.join(fx.workspaceDir, "main.txt"), "state-2\n", "utf8");
  await chmod(path.join(fx.workspaceDir, "exec.sh"), 0o644);
  await mkdir(path.join(fx.workspaceDir, "extra-dir", "sub"), { recursive: true });
  await writeFile(path.join(fx.workspaceDir, "extra-dir", "sub", "new.txt"), "added-later\n", "utf8");
  await writeFile(path.join(fx.workspaceDir, "node_modules", "pkg", "index.js"), "module.exports=2;\n", "utf8");

  const restored = await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, cp1.checkpoint.ref, {
    preRollbackLeafEntryId: "leaf-t2",
    preRollbackUserEntryId: "user-t2",
    env: fx.env,
  });

  assert.equal(restored.ok, true);
  assert.equal(restored.restoredRef, cp1.checkpoint.ref);
  assert.match(restored.preRollbackRef, new RegExp(`^${FS_CHECKPOINT_REF_ROOT}/${sessionId}/000002-pre-rollback$`));
  assert.equal(restored.preRollbackLeafEntryId, "leaf-t2");
  assert.equal(restored.removedFilesCount, 1);

  assert.equal(await readFile(path.join(fx.workspaceDir, "main.txt"), "utf8"), "state-1\n");
  assert.notEqual((await stat(path.join(fx.workspaceDir, "exec.sh"))).mode & 0o111, 0);
  assert.equal(existsSync(path.join(fx.workspaceDir, "extra-dir")), false);
  assert.equal(await readFile(path.join(fx.workspaceDir, "node_modules", "pkg", "index.js"), "utf8"), "module.exports=2;\n");
  assert.equal(await readFile(path.join(fx.workspaceDir, "big.bin"), "utf8"), "x".repeat(200));

  // Undo rollback
  const undone = await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, restored.preRollbackRef, {
    env: fx.env,
  });
  assert.equal(undone.ok, true);
  assert.equal(await readFile(path.join(fx.workspaceDir, "main.txt"), "utf8"), "state-2\n");
  assert.equal(await readFile(path.join(fx.workspaceDir, "extra-dir", "sub", "new.txt"), "utf8"), "added-later\n");
});

test("enforces file count/total bytes safety limits and prunes expired snapshots + unreferenced blobs", async (t) => {
  const fx = await createSnapshotFixture(t);
  const sessionId = "ws-limits";

  for (let i = 0; i < 4; i += 1) {
    await writeFile(path.join(fx.workspaceDir, `f-${i}.txt`), `data-${i}\n`, "utf8");
  }

  const tooManyFiles = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "too-many",
    maxFiles: 2,
    env: fx.env,
  });
  assert.deepEqual(tooManyFiles, { captured: false, skipped: true, reason: "workspace-too-large" });

  const tooManyBytes = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "too-big",
    maxTotalBytes: 10,
    env: fx.env,
  });
  assert.deepEqual(tooManyBytes, { captured: false, skipped: true, reason: "workspace-too-large" });

  // Capture 5 snapshots with maxCheckpoints: 3 and unique blob content each turn
  await rm(path.join(fx.workspaceDir, "f-1.txt"));
  await rm(path.join(fx.workspaceDir, "f-2.txt"));
  await rm(path.join(fx.workspaceDir, "f-3.txt"));

  const refs = [];
  for (let i = 1; i <= 5; i += 1) {
    await writeFile(path.join(fx.workspaceDir, "f-0.txt"), `unique-version-${i}\n`, "utf8");
    const cap = await captureWorkspaceSnapshot({
      cwd: fx.workspaceDir,
      sessionId,
      turnId: `t${i}`,
      maxCheckpoints: 3,
      env: fx.env,
    });
    assert.equal(cap.captured, true);
    refs.push(cap);
  }

  assert.deepEqual(refs[3].prunedRefs, [refs[0].checkpoint.ref]);
  assert.deepEqual(refs[4].prunedRefs, [refs[1].checkpoint.ref]);

  const listed = await listWorkspaceSnapshots(fx.workspaceDir, sessionId, { env: fx.env });
  assert.deepEqual(listed.map((c) => c.id), ["000005-t5", "000004-t4", "000003-t3"]);

  const safeId = sanitizeSnapshotSessionId(sessionId);
  const blobs = await readdir(path.join(fx.agentDir, "state", "checkpoints", safeId, "blobs"));
  assert.equal(blobs.length, 3, "unreferenced blobs from pruned snapshots must be garbage-collected");
});

test("rejects traversal, cross-session, and malformed filesystem snapshot refs", async (t) => {
  const fx = await createSnapshotFixture(t);
  for (const bad of [
    "",
    "refs/awp/checkpoints/s1/000001-t1",
    `${FS_CHECKPOINT_REF_ROOT}/other/000001-t1`,
    `${FS_CHECKPOINT_REF_ROOT}/s1/../other/000001-t1`,
    `${FS_CHECKPOINT_REF_ROOT}/s1/000001-t1/nested`,
    `${FS_CHECKPOINT_REF_ROOT}/s1/bad`,
  ]) {
    assert.equal(validateWorkspaceSnapshotRefForSession("s1", bad).valid, false);
    await assert.rejects(
      () => restoreWorkspaceSnapshot(fx.workspaceDir, "s1", bad, { env: fx.env }),
      (err) => err instanceof WorkspaceSnapshotError && err.code === "invalid-ref" && err.statusCode === 400,
    );
  }
});

test("excludes nested agentDir storage when cwd equals agentDir and honors AbortSignal", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "awp-snap-race-"));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(path.join(dir, "note.txt"), "v1", "utf8");
  await mkdir(path.join(dir, "sessions", "proj"), { recursive: true });
  await writeFile(path.join(dir, "sessions", "proj", "s1.jsonl"), "keep-me", "utf8");

  const snap1 = await captureWorkspaceSnapshot({
    cwd: dir,
    sessionId: "sess-nested",
    turnId: "t1",
    agentDir: dir,
  });
  assert.equal(snap1.captured, true);

  await writeFile(path.join(dir, "note.txt"), "v2", "utf8");
  await writeFile(path.join(dir, "extra.txt"), "remove-me", "utf8");

  const restored = await restoreWorkspaceSnapshot(dir, "sess-nested", snap1.checkpoint.ref);
  assert.equal(restored.ok, true);
  assert.equal(await readFile(path.join(dir, "note.txt"), "utf8"), "v1");
  assert.equal(existsSync(path.join(dir, "extra.txt")), false);
  assert.equal(await readFile(path.join(dir, "sessions", "proj", "s1.jsonl"), "utf8"), "keep-me");
  assert.equal(existsSync(path.join(dir, "state", "checkpoints", "sess-nested")), true);

  const ac = new AbortController();
  ac.abort();
  const aborted = await captureWorkspaceSnapshot({
    cwd: dir,
    sessionId: "sess-aborted",
    turnId: "t-abort",
    agentDir: dir,
    signal: ac.signal,
  });
  assert.equal(aborted.captured, false);
  assert.equal(aborted.skipped, true);
  assert.equal(aborted.reason, "aborted");
  assert.equal(existsSync(path.join(dir, "state", "checkpoints", "sess-aborted")), false);
});

test("incremental stat-cache snapshot reuses sha256 across 300 unchanged files, stays backward-compatible without mtimeMs, and restores single-file edit", async (t) => {
  const fx = await createSnapshotFixture(t);
  const sessionId = "ws-stat-cache";
  const safeId = sanitizeSnapshotSessionId(sessionId);

  // Create 300 ~16KB files (~4.8MB total) to benchmark full vs stat-cache capture
  const fileCount = 300;
  const payload = "x".repeat(16 * 1024);
  for (let i = 0; i < fileCount; i += 1) {
    const dir = path.join(fx.workspaceDir, `pkg-${i % 10}`);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `file-${i}.txt`), `${i}:${payload}`, "utf8");
  }

  const t0 = performance.now();
  const snap1 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t1",
    env: fx.env,
  });
  const firstMs = performance.now() - t0;
  assert.equal(snap1.captured, true);
  assert.equal(snap1.checkpoint.changedFilesCount, fileCount);

  const manifestsDir = path.join(fx.agentDir, "state", "checkpoints", safeId, "manifests");
  const m1Path = path.join(manifestsDir, "000001-t1.json");
  const m1 = JSON.parse(await readFile(m1Path, "utf8"));
  assert.equal(m1.files.length, fileCount);
  assert.ok(m1.files.every((f) => typeof f.mtimeMs === "number" && /^[0-9a-f]{64}$/.test(f.sha256)));

  // Second capture with 0 changes: must reuse all sha256 and be much faster than initial full read+hash
  const t1 = performance.now();
  const snap2 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t2",
    env: fx.env,
  });
  const secondMs = performance.now() - t1;
  assert.equal(snap2.captured, true);
  assert.equal(snap2.checkpoint.changedFilesCount, 0);
  const m2 = JSON.parse(await readFile(path.join(manifestsDir, "000002-t2.json"), "utf8"));
  assert.deepEqual(
    m2.files.map((f) => ({ path: f.path, sha256: f.sha256, mtimeMs: f.mtimeMs })),
    m1.files.map((f) => ({ path: f.path, sha256: f.sha256, mtimeMs: f.mtimeMs })),
  );
  assert.ok(secondMs < firstMs, `expected stat-cache capture (${secondMs.toFixed(1)}ms) < initial capture (${firstMs.toFixed(1)}ms)`);

  // Backward compatibility: strip mtimeMs from latest manifest -> falls back safely and repopulates mtimeMs
  const stripped = {
    ...m2,
    files: m2.files.map(({ mtimeMs: _drop, ...rest }) => rest),
  };
  await writeFile(path.join(manifestsDir, "000002-t2.json"), JSON.stringify(stripped, null, 2), "utf8");
  const snap3 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t3",
    env: fx.env,
  });
  assert.equal(snap3.captured, true);
  assert.equal(snap3.checkpoint.changedFilesCount, 0);
  const m3 = JSON.parse(await readFile(path.join(manifestsDir, "000003-t3.json"), "utf8"));
  assert.ok(m3.files.every((f) => typeof f.mtimeMs === "number"));

  // Modify a single file -> recomputes only that file and restores cleanly
  const targetFile = path.join(fx.workspaceDir, "pkg-0", "file-0.txt");
  await writeFile(targetFile, "0:MODIFIED_CONTENT", "utf8");
  const snap4 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t4",
    env: fx.env,
  });
  assert.equal(snap4.captured, true);
  assert.equal(snap4.checkpoint.changedFilesCount, 1);

  const restored = await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, snap1.checkpoint.ref, {
    env: fx.env,
  });
  assert.equal(restored.ok, true);
  assert.equal(await readFile(targetFile, "utf8"), `0:${payload}`);
});

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

test("T1(1): 11 MiB added file is deleted on rollback and restored byte-for-byte via preRollbackRef undo", async (t) => {
  const fx = await createSnapshotFixture(t);
  const sessionId = "ws-large-added";
  await writeFile(path.join(fx.workspaceDir, "base.txt"), "base-v1\n", "utf8");

  const snap1 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t1",
    env: fx.env,
  });
  assert.equal(snap1.captured, true);

  // Add an 11 MiB file (> 10 MiB default single-file limit)
  const bigBuf = Buffer.alloc(11 * 1024 * 1024, 0x5a);
  bigBuf.write("HEADER-11MB", 0, "utf8");
  bigBuf.write("FOOTER-11MB", bigBuf.length - 11, "utf8");
  const expectedSha = sha256Hex(bigBuf);
  const bigPath = path.join(fx.workspaceDir, "added-11mb.bin");
  await writeFile(bigPath, bigBuf);

  // Rollback to snap1: added 11 MiB file must be backed up in preRollbackRef before removal
  const rb = await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, snap1.checkpoint.ref, {
    env: fx.env,
  });
  assert.equal(rb.ok, true);
  assert.equal(existsSync(bigPath), false);
  assert.equal(await readFile(path.join(fx.workspaceDir, "base.txt"), "utf8"), "base-v1\n");

  // Undo via preRollbackRef: 11 MiB file must come back with identical SHA256
  const undo = await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, rb.preRollbackRef, {
    env: fx.env,
  });
  assert.equal(undo.ok, true);
  assert.equal(existsSync(bigPath), true);
  const restoredBuf = await readFile(bigPath);
  assert.equal(sha256Hex(restoredBuf), expectedSha);
});

test("T1(2): small file that later grows >10 MiB is restored on rollback and recovered byte-for-byte on undo", async (t) => {
  const fx = await createSnapshotFixture(t);
  const sessionId = "ws-grown-11mb";
  const targetPath = path.join(fx.workspaceDir, "artifact.dat");
  await writeFile(targetPath, "small-v1\n", "utf8");

  const snap1 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t1",
    env: fx.env,
  });
  assert.equal(snap1.captured, true);

  // Grow file past 10 MiB
  const grownBuf = Buffer.alloc(11 * 1024 * 1024 + 123, 0x3c);
  grownBuf.write("GROWN-START", 0, "utf8");
  const grownSha = sha256Hex(grownBuf);
  await writeFile(targetPath, grownBuf);

  // Rollback to snap1 restores small-v1
  const rb = await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, snap1.checkpoint.ref, {
    env: fx.env,
  });
  assert.equal(rb.ok, true);
  assert.equal(await readFile(targetPath, "utf8"), "small-v1\n");

  // Undo via preRollbackRef restores grown 11 MiB file with identical SHA256
  const undo = await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, rb.preRollbackRef, {
    env: fx.env,
  });
  assert.equal(undo.ok, true);
  const restoredGrown = await readFile(targetPath);
  assert.equal(sha256Hex(restoredGrown), grownSha);
});

test("T1(3): injected read failure on affected file aborts with unbacked-affected-files before any workspace mutation", async (t) => {
  const fx = await createSnapshotFixture(t);
  const sessionId = "ws-read-fail";
  const fileA = path.join(fx.workspaceDir, "a.txt");
  const fileB = path.join(fx.workspaceDir, "b.txt");
  await writeFile(fileA, "a-v1\n", "utf8");
  await writeFile(fileB, "b-v1\n", "utf8");

  const snap1 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t1",
    env: fx.env,
  });
  assert.equal(snap1.captured, true);

  // Modify both files and add an extra file
  await writeFile(fileA, "a-v2-dirty\n", "utf8");
  await writeFile(fileB, "b-v2-dirty\n", "utf8");
  const extraFile = path.join(fx.workspaceDir, "extra.txt");
  await writeFile(extraFile, "extra-v2\n", "utf8");

  await assert.rejects(
    () =>
      restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, snap1.checkpoint.ref, {
        env: fx.env,
        deps: {
          readFile: async (p, ...rest) => {
            if (String(p) === fileB) {
              throw new Error("EIO: simulated read failure on b.txt");
            }
            return await readFile(p, ...rest);
          },
        },
      }),
    (err) => err instanceof WorkspaceSnapshotError && err.code === "unbacked-affected-files" && err.statusCode === 409,
  );

  // Zero mutations occurred: dirty files and extra file remain untouched!
  assert.equal(await readFile(fileA, "utf8"), "a-v2-dirty\n");
  assert.equal(await readFile(fileB, "utf8"), "b-v2-dirty\n");
  assert.equal(await readFile(extraFile, "utf8"), "extra-v2\n");
});

test("T1(4): injected mid-restore write failure never reports ok:true, compensates/preserves preRollbackRef, and preRollbackRef restores pre-rollback state", async (t) => {
  const fx = await createSnapshotFixture(t);
  const sessionId = "ws-write-fail";
  const fileA = path.join(fx.workspaceDir, "a.txt");
  const fileB = path.join(fx.workspaceDir, "b.txt");
  await writeFile(fileA, "a-v1\n", "utf8");
  await writeFile(fileB, "b-v1\n", "utf8");

  const snap1 = await captureWorkspaceSnapshot({
    cwd: fx.workspaceDir,
    sessionId,
    turnId: "t1",
    env: fx.env,
  });
  assert.equal(snap1.captured, true);

  await writeFile(fileA, "a-v2\n", "utf8");
  await writeFile(fileB, "b-v2\n", "utf8");
  const extraFile = path.join(fx.workspaceDir, "added.txt");
  await writeFile(extraFile, "added-v2\n", "utf8");

  let restoreWriteCount = 0;
  let caughtErr = null;
  try {
    await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, snap1.checkpoint.ref, {
      env: fx.env,
      deps: {
        writeFile: async (p, data, ...rest) => {
          restoreWriteCount += 1;
          if (restoreWriteCount === 2) {
            throw new Error("ENOSPC: simulated mid-restore write failure");
          }
          return await writeFile(p, data, ...rest);
        },
      },
    });
    assert.fail("Expected restoreWorkspaceSnapshot to reject on mid-restore write failure");
  } catch (err) {
    caughtErr = err;
  }

  assert.ok(caughtErr instanceof WorkspaceSnapshotError);
  assert.ok(typeof caughtErr.preRollbackRef === "string" && caughtErr.preRollbackRef.includes("pre-rollback"));
  assert.ok(caughtErr.message.includes(caughtErr.preRollbackRef));

  // Automatic compensation already restored pre-rollback state, AND explicit restore via preRollbackRef also works
  assert.equal(await readFile(fileA, "utf8"), "a-v2\n");
  assert.equal(await readFile(fileB, "utf8"), "b-v2\n");
  assert.equal(await readFile(extraFile, "utf8"), "added-v2\n");

  const manualRecover = await restoreWorkspaceSnapshot(fx.workspaceDir, sessionId, caughtErr.preRollbackRef, {
    env: fx.env,
  });
  assert.equal(manualRecover.ok, true);
  assert.equal(await readFile(fileA, "utf8"), "a-v2\n");
  assert.equal(await readFile(fileB, "utf8"), "b-v2\n");
  assert.equal(await readFile(extraFile, "utf8"), "added-v2\n");
});
