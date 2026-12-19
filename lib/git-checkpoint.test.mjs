import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  CHECKPOINT_REF_ROOT,
  FS_CHECKPOINT_REF_ROOT,
  CheckpointError,
  captureSessionCheckpoint,
  captureSessionCheckpointBestEffort,
  isAutoCheckpointEnabled,
  listSessionCheckpoints,
  restoreSessionCheckpoint,
  sanitizeCheckpointEntryId,
  sanitizeCheckpointSessionId,
  sanitizeCheckpointSummary,
  validateCheckpointRefForSession,
} = await jiti.import("./git-checkpoint.ts");

function runGitSync(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      LC_ALL: "C",
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();
}

async function createTempGitRepo(t, options = { withInitialCommit: true }) {
  const dir = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-git-cp-test-")));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  runGitSync(dir, ["init", "-b", "main"]);
  runGitSync(dir, ["config", "user.name", "Test User"]);
  runGitSync(dir, ["config", "user.email", "test@example.invalid"]);
  if (options.withInitialCommit) {
    await writeFile(path.join(dir, ".gitignore"), "ignored.log\nignored-dir/\n", "utf8");
    await writeFile(path.join(dir, "base.txt"), "base-v0\n", "utf8");
    await writeFile(path.join(dir, "keep.txt"), "keep-v0\n", "utf8");
    runGitSync(dir, ["add", ".gitignore", "base.txt", "keep.txt"]);
    runGitSync(dir, ["commit", "-m", "initial commit"]);
  }
  return dir;
}

test("auto-checkpoint captures worktree changes without polluting HEAD, branch, log, or real git index", async (t) => {
  const repo = await createTempGitRepo(t);
  const headBefore = runGitSync(repo, ["rev-parse", "HEAD"]);
  const branchBefore = runGitSync(repo, ["branch", "--show-current"]);
  const logBefore = runGitSync(repo, ["log", "--format=%H"]);

  // Stage one file in the real index, leave another modified in worktree, and add untracked + ignored files.
  await writeFile(path.join(repo, "staged.txt"), "staged-content\n", "utf8");
  runGitSync(repo, ["add", "staged.txt"]);
  await writeFile(path.join(repo, "base.txt"), "base-v1\n", "utf8");
  await writeFile(path.join(repo, "untracked.txt"), "untracked-v1\n", "utf8");
  await writeFile(path.join(repo, "ignored.log"), "secret-ignore\n", "utf8");
  await mkdir(path.join(repo, "ignored-dir"), { recursive: true });
  await writeFile(path.join(repo, "ignored-dir", "temp.bin"), "ignored-dir-data\n", "utf8");

  const statusBefore = runGitSync(repo, ["status", "--porcelain=v1"]);
  const indexBefore = await readFile(path.join(repo, ".git", "index"));

  const captured = await captureSessionCheckpoint({
    cwd: repo,
    sessionId: "session-alpha",
    turnId: "turn-01",
    summary: "回合 1 完成",
  });

  assert.equal(captured.captured, true);
  assert.equal(captured.skipped, false);
  assert.equal(captured.checkpoint.ref, `${CHECKPOINT_REF_ROOT}/session-alpha/000001-turn-01`);
  assert.equal(captured.checkpoint.turnId, "turn-01");
  assert.equal(captured.checkpoint.summary, "回合 1 完成");
  assert.equal(captured.checkpoint.changedFilesCount, 3);

  // HEAD, branch, log, status, and real .git/index must be byte-for-byte untouched.
  assert.equal(runGitSync(repo, ["rev-parse", "HEAD"]), headBefore);
  assert.equal(runGitSync(repo, ["branch", "--show-current"]), branchBefore);
  assert.equal(runGitSync(repo, ["branch", "-a"]), "* main");
  assert.equal(runGitSync(repo, ["tag", "-l"]), "");
  assert.equal(runGitSync(repo, ["log", "--format=%H"]), logBefore);
  assert.equal(runGitSync(repo, ["log", "--branches", "--tags", "--remotes", "--format=%H"]), logBefore);
  assert.equal(runGitSync(repo, ["status", "--porcelain=v1"]), statusBefore);
  const indexAfter = await readFile(path.join(repo, ".git", "index"));
  assert.deepEqual(indexAfter, indexBefore);

  // Verify ignored files were NOT stored in the checkpoint tree.
  const filesInTree = runGitSync(repo, ["ls-tree", "-r", "--name-only", captured.checkpoint.ref])
    .split("\n")
    .sort();
  assert.ok(filesInTree.includes("base.txt"));
  assert.ok(filesInTree.includes("staged.txt"));
  assert.ok(filesInTree.includes("untracked.txt"));
  assert.ok(!filesInTree.includes("ignored.log"));
  assert.ok(!filesInTree.some((name) => name.startsWith("ignored-dir/")));

  const listed = await listSessionCheckpoints(repo, "session-alpha");
  assert.equal(listed.isGitRepo, true);
  assert.equal(listed.checkpoints.length, 1);
  assert.equal(listed.checkpoints[0].ref, captured.checkpoint.ref);
  assert.equal(listed.checkpoints[0].changedFilesCount, 3);
});

test("restore accurately reverts modified, added, deleted, nested, unicode, mode, and symlink changes with reversible pre-rollback backup", async (t) => {
  const repo = await createTempGitRepo(t);
  const sessionId = "session-restore-1";

  // State 1 (target checkpoint)
  await writeFile(path.join(repo, "base.txt"), "state-1\n", "utf8");
  await mkdir(path.join(repo, "nested", "目录"), { recursive: true });
  await writeFile(path.join(repo, "nested", "目录", "说明.txt"), "中文内容-v1\n", "utf8");
  await writeFile(path.join(repo, "script.sh"), "#!/bin/sh\necho v1\n", "utf8");
  await chmod(path.join(repo, "script.sh"), 0o755);
  await symlink("base.txt", path.join(repo, "alias.lnk"));
  await writeFile(path.join(repo, "ignored.log"), "ignored-v1\n", "utf8");

  const cp1 = await captureSessionCheckpoint({
    cwd: repo,
    sessionId,
    turnId: "t1",
    summary: "状态 1",
  });
  assert.equal(cp1.captured, true);

  // State 2 (subsequent turn edits: modify, delete, add nested, break symlink, change ignored file)
  await writeFile(path.join(repo, "base.txt"), "state-2-modified\n", "utf8");
  await rm(path.join(repo, "keep.txt"));
  await rm(path.join(repo, "nested", "目录", "说明.txt"));
  await mkdir(path.join(repo, "added-dir", "sub"), { recursive: true });
  await writeFile(path.join(repo, "added-dir", "sub", "extra.txt"), "added-in-t2\n", "utf8");
  await writeFile(path.join(repo, "script.sh"), "#!/bin/sh\necho v2\n", "utf8");
  await chmod(path.join(repo, "script.sh"), 0o644);
  await rm(path.join(repo, "alias.lnk"));
  await writeFile(path.join(repo, "alias.lnk"), "regular-file-now\n", "utf8");
  await writeFile(path.join(repo, "ignored.log"), "ignored-v2-keep-me\n", "utf8");

  const headBefore = runGitSync(repo, ["rev-parse", "HEAD"]);
  const restored = await restoreSessionCheckpoint(repo, sessionId, cp1.checkpoint.ref);

  assert.equal(restored.ok, true);
  assert.equal(restored.restoredRef, cp1.checkpoint.ref);
  assert.match(restored.preRollbackRef, new RegExp(`^${CHECKPOINT_REF_ROOT}/${sessionId}/000002-pre-rollback$`));

  // Verify exact restoration to state 1
  assert.equal(await readFile(path.join(repo, "base.txt"), "utf8"), "state-1\n");
  assert.equal(await readFile(path.join(repo, "keep.txt"), "utf8"), "keep-v0\n");
  assert.equal(await readFile(path.join(repo, "nested", "目录", "说明.txt"), "utf8"), "中文内容-v1\n");
  assert.equal(existsSync(path.join(repo, "added-dir", "sub", "extra.txt")), false);
  assert.equal(existsSync(path.join(repo, "added-dir")), false, "empty directory from removed files is pruned");
  assert.equal(await readFile(path.join(repo, "script.sh"), "utf8"), "#!/bin/sh\necho v1\n");
  assert.notEqual((await stat(path.join(repo, "script.sh"))).mode & 0o111, 0, "executable bit restored");
  assert.equal((await lstat(path.join(repo, "alias.lnk"))).isSymbolicLink(), true, "symlink restored");
  assert.equal(await readlink(path.join(repo, "alias.lnk")), "base.txt");
  assert.equal(await readFile(path.join(repo, "ignored.log"), "utf8"), "ignored-v2-keep-me\n", "ignored files remain untouched");
  assert.equal(runGitSync(repo, ["rev-parse", "HEAD"]), headBefore, "HEAD never moves on rollback");

  // Undo the rollback using the auto-captured preRollbackRef!
  const undone = await restoreSessionCheckpoint(repo, sessionId, restored.preRollbackRef);
  assert.equal(undone.ok, true);
  assert.equal(undone.restoredRef, restored.preRollbackRef);
  assert.equal(await readFile(path.join(repo, "base.txt"), "utf8"), "state-2-modified\n");
  assert.equal(existsSync(path.join(repo, "keep.txt")), false);
  assert.equal(await readFile(path.join(repo, "added-dir", "sub", "extra.txt"), "utf8"), "added-in-t2\n");
  assert.equal(await readFile(path.join(repo, "alias.lnk"), "utf8"), "regular-file-now\n");
  assert.equal(await readFile(path.join(repo, "ignored.log"), "utf8"), "ignored-v2-keep-me\n");
});

test("unborn HEAD repository (zero commits) supports capture and restore cleanly", async (t) => {
  const repo = await createTempGitRepo(t, { withInitialCommit: false });
  await writeFile(path.join(repo, "draft.txt"), "first-draft\n", "utf8");

  const cp1 = await captureSessionCheckpoint({ cwd: repo, sessionId: "unborn-session", turnId: "t1" });
  assert.equal(cp1.captured, true);
  assert.equal(cp1.checkpoint.changedFilesCount, 1);
  assert.equal(existsSync(path.join(repo, ".git", "index")), false, "real git index must not be created");

  await writeFile(path.join(repo, "draft.txt"), "changed-draft\n", "utf8");
  await writeFile(path.join(repo, "extra.txt"), "remove-me\n", "utf8");

  const restored = await restoreSessionCheckpoint(repo, "unborn-session", cp1.checkpoint.ref);
  assert.equal(restored.ok, true);
  assert.equal(await readFile(path.join(repo, "draft.txt"), "utf8"), "first-draft\n");
  assert.equal(existsSync(path.join(repo, "extra.txt")), false);
  assert.equal(existsSync(path.join(repo, ".git", "index")), false);
});

test("rejects out-of-namespace, cross-session, and injected refs without modifying workspace", async (t) => {
  const repo = await createTempGitRepo(t);
  await writeFile(path.join(repo, "base.txt"), "original\n", "utf8");

  const otherCp = await captureSessionCheckpoint({ cwd: repo, sessionId: "other-session", turnId: "t1" });
  assert.equal(otherCp.captured, true);

  const badRefs = [
    "",
    "HEAD",
    "refs/heads/main",
    "refs/tags/v1.0.0",
    otherCp.checkpoint.ref,
    `${CHECKPOINT_REF_ROOT}/my-session/../other-session/000001-t1`,
    `${CHECKPOINT_REF_ROOT}/my-session/000001-t1/nested`,
    `${CHECKPOINT_REF_ROOT}/my-session/000001-t1.lock`,
    `${CHECKPOINT_REF_ROOT}/my-session/bad-seq`,
    `${CHECKPOINT_REF_ROOT}/my-session/000001-t1 --force`,
    `${CHECKPOINT_REF_ROOT}/my-session/000001-t1@{0}`,
  ];

  for (const badRef of badRefs) {
    assert.equal(validateCheckpointRefForSession("my-session", badRef).valid, false, `must reject ${badRef}`);
    await assert.rejects(
      () => restoreSessionCheckpoint(repo, "my-session", badRef),
      (err) => err instanceof CheckpointError && err.code === "invalid-ref" && err.statusCode === 400,
    );
  }

  // Missing but validly formatted ref -> 404
  await assert.rejects(
    () => restoreSessionCheckpoint(repo, "my-session", `${CHECKPOINT_REF_ROOT}/my-session/000999-missing`),
    (err) => err instanceof CheckpointError && err.code === "checkpoint-not-found" && err.statusCode === 404,
  );

  // No stray checkpoints created for my-session
  const listed = await listSessionCheckpoints(repo, "my-session");
  assert.equal(listed.checkpoints.length, 0);
  assert.equal(await readFile(path.join(repo, "base.txt"), "utf8"), "original\n");
});

test("non-git directory automatically routes to filesystem snapshots with storageKind=filesystem and reversible restore", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-nongit-test-")));
  const agentDir = path.join(root, "agent");
  const nonGitDir = path.join(root, "workspace");
  await mkdir(agentDir, { recursive: true });
  await mkdir(nonGitDir, { recursive: true });
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir };

  await writeFile(path.join(nonGitDir, "notes.txt"), "v1\n", "utf8");
  await mkdir(path.join(nonGitDir, "node_modules", "dep"), { recursive: true });
  await writeFile(path.join(nonGitDir, "node_modules", "dep", "a.js"), "keep-me\n", "utf8");

  const emptyListed = await listSessionCheckpoints(nonGitDir, "s1", { env });
  assert.deepEqual(emptyListed, { isGitRepo: false, storageKind: "filesystem", checkpoints: [] });

  const cap = await captureSessionCheckpoint({
    cwd: nonGitDir,
    sessionId: "s1",
    turnId: "t1",
    summary: "非 Git 快照 1",
    leafEntryId: "leaf-1",
    env,
  });
  assert.equal(cap.captured, true);
  assert.equal(cap.checkpoint.ref, `${FS_CHECKPOINT_REF_ROOT}/s1/000001-t1`);
  assert.equal(validateCheckpointRefForSession("s1", cap.checkpoint.ref).valid, true);
  assert.equal(validateCheckpointRefForSession("s1", `${CHECKPOINT_REF_ROOT}/s1/000001-t1`).valid, true);

  const listed = await listSessionCheckpoints(nonGitDir, "s1", { env });
  assert.equal(listed.isGitRepo, false);
  assert.equal(listed.storageKind, "filesystem");
  assert.equal(listed.checkpoints.length, 1);
  assert.equal(listed.checkpoints[0].ref, cap.checkpoint.ref);

  await writeFile(path.join(nonGitDir, "notes.txt"), "v2\n", "utf8");
  await writeFile(path.join(nonGitDir, "extra.txt"), "remove-me\n", "utf8");

  const restored = await restoreSessionCheckpoint(nonGitDir, "s1", cap.checkpoint.ref, { env });
  assert.equal(restored.ok, true);
  assert.match(restored.preRollbackRef, new RegExp(`^${FS_CHECKPOINT_REF_ROOT}/s1/000002-pre-rollback$`));
  assert.equal(await readFile(path.join(nonGitDir, "notes.txt"), "utf8"), "v1\n");
  assert.equal(existsSync(path.join(nonGitDir, "extra.txt")), false);
  assert.equal(await readFile(path.join(nonGitDir, "node_modules", "dep", "a.js"), "utf8"), "keep-me\n");

  // Git ref against non-git workspace must still fail with not-a-git-repo 409
  await assert.rejects(
    () => restoreSessionCheckpoint(nonGitDir, "s1", `${CHECKPOINT_REF_ROOT}/s1/000001-t1`, { env }),
    (err) => err instanceof CheckpointError && err.code === "not-a-git-repo" && err.statusCode === 409,
  );
});

test("PI_WEB_AUTO_CHECKPOINT=0 disables automatic capture while preserving explicit rollback backup", async (t) => {
  const repo = await createTempGitRepo(t);
  const disabledEnv = { ...process.env, PI_WEB_AUTO_CHECKPOINT: "0" };

  assert.equal(isAutoCheckpointEnabled({}), true);
  assert.equal(isAutoCheckpointEnabled({ PI_WEB_AUTO_CHECKPOINT: "1" }), true);
  assert.equal(isAutoCheckpointEnabled({ PI_WEB_AUTO_CHECKPOINT: "0" }), false);
  assert.equal(isAutoCheckpointEnabled({ PI_WEB_AUTO_CHECKPOINT: "false" }), false);

  const skipped = await captureSessionCheckpointBestEffort({
    cwd: repo,
    sessionId: "env-session",
    turnId: "t1",
    env: disabledEnv,
  });
  assert.deepEqual(skipped, { captured: false, skipped: true, reason: "disabled" });

  // Create one checkpoint with default enabled env, mutate, then restore with disabled env: pre-rollback MUST still be taken.
  const cp1 = await captureSessionCheckpoint({ cwd: repo, sessionId: "env-session", turnId: "t1" });
  assert.equal(cp1.captured, true);
  await writeFile(path.join(repo, "base.txt"), "mutated\n", "utf8");

  const restored = await restoreSessionCheckpoint(repo, "env-session", cp1.checkpoint.ref, { env: disabledEnv });
  assert.equal(restored.ok, true);
  assert.match(restored.preRollbackRef, /000002-pre-rollback$/);
  assert.equal(await readFile(path.join(repo, "base.txt"), "utf8"), "base-v0\n");
});

test("retention cap prunes oldest refs and preserves target ref during rollback", async (t) => {
  const repo = await createTempGitRepo(t);
  const sessionId = "retention-session";
  const created = [];

  for (let i = 1; i <= 5; i += 1) {
    await writeFile(path.join(repo, "base.txt"), `v${i}\n`, "utf8");
    const res = await captureSessionCheckpoint({
      cwd: repo,
      sessionId,
      turnId: `t${i}`,
      maxCheckpoints: 3,
    });
    assert.equal(res.captured, true);
    created.push(res);
  }

  assert.deepEqual(created[3].prunedRefs, [created[0].checkpoint.ref]);
  assert.deepEqual(created[4].prunedRefs, [created[1].checkpoint.ref]);

  const listed = await listSessionCheckpoints(repo, sessionId);
  assert.deepEqual(
    listed.checkpoints.map((c) => c.id),
    ["000005-t5", "000004-t4", "000003-t3"],
  );

  // Restoring the oldest retained checkpoint (000003-t3) must NOT prune 000003-t3 during pre-rollback backup!
  const restored = await restoreSessionCheckpoint(repo, sessionId, created[2].checkpoint.ref, {
    maxCheckpoints: 3,
  });
  assert.equal(restored.ok, true);
  assert.equal(await readFile(path.join(repo, "base.txt"), "utf8"), "v3\n");
  const afterRestore = await listSessionCheckpoints(repo, sessionId);
  assert.equal(afterRestore.checkpoints.length, 3);
  assert.ok(afterRestore.checkpoints.some((c) => c.ref === created[2].checkpoint.ref));
  assert.ok(afterRestore.checkpoints.some((c) => c.ref === restored.preRollbackRef));
});

test("serializes concurrent captures on the same repository root with monotonic sequences", async (t) => {
  const repo = await createTempGitRepo(t);
  const sessionId = "concurrent-session";

  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      captureSessionCheckpoint({
        cwd: repo,
        sessionId,
        turnId: `c${i + 1}`,
      }),
    ),
  );

  assert.ok(results.every((r) => r.captured));
  const ids = results.map((r) => r.checkpoint.id).sort();
  const seqs = ids.map((id) => id.slice(0, 6));
  assert.deepEqual(seqs, ["000001", "000002", "000003", "000004", "000005", "000006"]);
});

test("skips oversized repositories and timed-out captures cleanly", async (t) => {
  const repo = await createTempGitRepo(t);
  for (let i = 0; i < 6; i += 1) {
    await writeFile(path.join(repo, `file-${i}.txt`), `content-${i}\n`, "utf8");
  }

  const tooLarge = await captureSessionCheckpoint({
    cwd: repo,
    sessionId: "large-session",
    turnId: "t1",
    maxFiles: 3,
  });
  assert.deepEqual(tooLarge, { captured: false, skipped: true, reason: "repo-too-large" });

  // Timeout guard: tiny 1ms budget must skip cleanly without throwing
  const timedOut = await captureSessionCheckpointBestEffort({
    cwd: repo,
    sessionId: "timeout-session",
    turnId: "t1",
    timeoutMs: 1,
  });
  assert.equal(timedOut.skipped, true);
  assert.equal(timedOut.reason, "timeout");
});

test("sanitizes special session ids and strips sensitive paths or token patterns from summaries", () => {
  const safeA = sanitizeCheckpointSessionId("weird/session:1..2");
  const safeB = sanitizeCheckpointSessionId("weird:session/1..2");
  assert.notEqual(safeA, safeB);
  assert.match(safeA, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);

  const cleaned = sanitizeCheckpointSummary(
    "Fixed /Users/example/secret/file.ts with token ghp_testfixture1234567890abcdef and Bearer test_fixture_token_12345",
  );
  assert.ok(!cleaned.includes("/Users/example/secret/file.ts"));
  assert.ok(!cleaned.includes("ghp_testfixture1234567890abcdef"));
  assert.ok(!cleaned.includes("test_fixture_token_12345"));
});

test("persists and parses AWP-Leaf-Entry-Id and AWP-User-Entry-Id trailers while sanitizing unsafe ids", async (t) => {
  const repo = await createTempGitRepo(t);
  await writeFile(path.join(repo, "base.txt"), "anchored-v1\n", "utf8");

  const captured = await captureSessionCheckpoint({
    cwd: repo,
    sessionId: "anchor-session",
    turnId: "turn-anchor",
    leafEntryId: "a1b2c3d4",
    userEntryId: "u1v2w3x4",
    summary: "带锚点快照",
  });
  assert.equal(captured.captured, true);
  assert.equal(captured.checkpoint.leafEntryId, "a1b2c3d4");
  assert.equal(captured.checkpoint.userEntryId, "u1v2w3x4");

  const commitBody = runGitSync(repo, ["log", "-1", "--format=%B", captured.checkpoint.ref]);
  assert.match(commitBody, /AWP-Leaf-Entry-Id: a1b2c3d4/);
  assert.match(commitBody, /AWP-User-Entry-Id: u1v2w3x4/);

  const listed = await listSessionCheckpoints(repo, "anchor-session");
  assert.equal(listed.checkpoints[0].leafEntryId, "a1b2c3d4");
  assert.equal(listed.checkpoints[0].userEntryId, "u1v2w3x4");

  await writeFile(path.join(repo, "base.txt"), "anchored-v2\n", "utf8");
  const restored = await restoreSessionCheckpoint(repo, "anchor-session", captured.checkpoint.ref, {
    preRollbackLeafEntryId: "leaf-prev-99",
    preRollbackUserEntryId: "user-prev-88",
  });
  assert.equal(restored.preRollbackLeafEntryId, "leaf-prev-99");
  assert.equal(restored.preRollbackUserEntryId, "user-prev-88");

  const afterList = await listSessionCheckpoints(repo, "anchor-session");
  const preRecord = afterList.checkpoints.find((c) => c.ref === restored.preRollbackRef);
  assert.equal(preRecord?.leafEntryId, "leaf-prev-99");
  assert.equal(preRecord?.userEntryId, "user-prev-88");

  assert.equal(sanitizeCheckpointEntryId("  valid-id_01  "), "valid-id_01");
  assert.equal(sanitizeCheckpointEntryId("bad\nid"), undefined);
  assert.equal(sanitizeCheckpointEntryId("../escape"), undefined);
  assert.equal(sanitizeCheckpointEntryId("   "), undefined);
});
