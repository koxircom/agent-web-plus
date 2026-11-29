import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  GitHunkError,
  applyGitHunk,
  buildSingleHunkPatch,
  parseUnifiedDiffHunks,
} = await jiti.import("./git-hunk.ts");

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

async function createGitFixture(t) {
  const repo = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-git-hunk-test-")));
  t.after(async () => {
    await rm(repo, { recursive: true, force: true });
  });
  runGitSync(repo, ["init", "-b", "main"]);
  runGitSync(repo, ["config", "user.name", "Test User"]);
  runGitSync(repo, ["config", "user.email", "test@example.invalid"]);
  return repo;
}

test("parseUnifiedDiffHunks and buildSingleHunkPatch handle multi-hunk diffs and content starting with +++/---", () => {
  const samplePatch = [
    "diff --git a/sample.txt b/sample.txt",
    "index 1111111..2222222 100644",
    "--- a/sample.txt",
    "+++ b/sample.txt",
    "@@ -1,4 +1,4 @@",
    " line1",
    "-line2",
    "+--- line2-updated",
    " line3",
    " line4",
    "@@ -10,3 +10,3 @@",
    " line10",
    "-line11",
    "+++ line11-updated",
    " line12",
    "\\ No newline at end of file",
  ].join("\n");

  const parsed = parseUnifiedDiffHunks(samplePatch);
  assert.equal(parsed.oldPath, "a/sample.txt");
  assert.equal(parsed.newPath, "b/sample.txt");
  assert.equal(parsed.hunks.length, 2);
  assert.equal(parsed.hunks[0].oldStart, 1);
  assert.equal(parsed.hunks[1].oldStart, 10);
  assert.ok(parsed.hunks[1].lines.includes("\\ No newline at end of file"));

  const single0 = buildSingleHunkPatch(samplePatch, 0);
  assert.ok(single0.includes("@@ -1,4 +1,4 @@"));
  assert.ok(!single0.includes("@@ -10,3 +10,3 @@"));
  assert.ok(single0.endsWith("\n"));

  const single1 = buildSingleHunkPatch(samplePatch, 1);
  assert.ok(single1.includes("@@ -10,3 +10,3 @@"));
  assert.ok(!single1.includes("@@ -1,4 +1,4 @@"));

  assert.throws(
    () => buildSingleHunkPatch(samplePatch, 2),
    (err) => err instanceof GitHunkError && err.code === "hunk-not-found" && err.statusCode === 404,
  );
  assert.throws(
    () => parseUnifiedDiffHunks(`${samplePatch}\ndiff --git a/other.txt b/other.txt\n--- a/other.txt\n+++ b/other.txt\n@@ -1 +1 @@\n-a\n+b\n`),
    (err) => err instanceof GitHunkError && err.code === "invalid-patch",
  );
});

test("applyGitHunk accepts (stages) one hunk and rejects (reverts) another hunk while preserving remaining edits", async (t) => {
  const repo = await createGitFixture(t);
  const filePath = path.join(repo, "multi.txt");
  const initialLines = Array.from({ length: 16 }, (_, i) => `line-${i + 1}`).join("\n") + "\n";
  await writeFile(filePath, initialLines, "utf8");
  runGitSync(repo, ["add", "multi.txt"]);
  runGitSync(repo, ["commit", "-m", "initial"]);

  // Modify line 2 (hunk 0) and line 15 (hunk 1)
  const modifiedLines = Array.from({ length: 16 }, (_, i) => {
    if (i === 1) return "line-2-edited";
    if (i === 14) return "line-15-edited";
    return `line-${i + 1}`;
  }).join("\n") + "\n";
  await writeFile(filePath, modifiedLines, "utf8");

  // Inject poisoned GIT_DIR/GIT_WORK_TREE in env to prove applyGitHunk clears inherited GIT_* variables
  const poisonedEnv = {
    ...process.env,
    GIT_DIR: "/nonexistent/poisoned-git-dir",
    GIT_WORK_TREE: "/nonexistent/poisoned-work-tree",
  };

  // Accept hunk 0 -> stages only line-2-edited
  const accepted = await applyGitHunk({
    cwd: repo,
    filePath,
    action: "accept",
    hunkIndex: 0,
    env: poisonedEnv,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.action, "accept");
  assert.equal(accepted.hunksCount, 2);

  const stagedDiff = runGitSync(repo, ["diff", "--cached", "--unified=1", "multi.txt"]);
  assert.match(stagedDiff, /\+line-2-edited/);
  assert.doesNotMatch(stagedDiff, /\+line-15-edited/);

  // Reject hunk 1 -> reverts line-15-edited back to line-15 in worktree, keeping line-2-edited!
  const rejected = await applyGitHunk({
    cwd: repo,
    filePath,
    action: "reject",
    hunkIndex: 1,
    env: poisonedEnv,
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.action, "reject");

  const finalDisk = await readFile(filePath, "utf8");
  assert.ok(finalDisk.includes("line-2-edited"));
  assert.ok(!finalDisk.includes("line-15-edited"));
  assert.ok(finalDisk.includes("line-15"));
});

test("applyGitHunk supports untracked file accept and reject, and rejects mismatched patch target", async (t) => {
  const repo = await createGitFixture(t);
  await writeFile(path.join(repo, "init.txt"), "base\n", "utf8");
  runGitSync(repo, ["add", "init.txt"]);
  runGitSync(repo, ["commit", "-m", "init"]);

  const untrackedPath = path.join(repo, "brand-new.txt");
  await writeFile(untrackedPath, "hello\nworld\n", "utf8");

  const staged = await applyGitHunk({
    cwd: repo,
    filePath: untrackedPath,
    action: "accept",
    hunkIndex: 0,
  });
  assert.equal(staged.ok, true);
  assert.match(runGitSync(repo, ["status", "--short", "brand-new.txt"]), /^A\s+brand-new\.txt/);

  // Unstage so we can test rejecting the untracked file removal
  runGitSync(repo, ["reset", "HEAD", "--", "brand-new.txt"]);
  const reverted = await applyGitHunk({
    cwd: repo,
    filePath: untrackedPath,
    action: "reject",
    hunkIndex: 0,
  });
  assert.equal(reverted.ok, true);
  assert.equal(existsSync(untrackedPath), false);

  await assert.rejects(
    () =>
      applyGitHunk({
        cwd: repo,
        filePath: path.join(repo, "init.txt"),
        action: "reject",
        hunkIndex: 0,
        patch: [
          "diff --git a/other.txt b/other.txt",
          "--- a/other.txt",
          "+++ b/other.txt",
          "@@ -1 +1 @@",
          "-a",
          "+b",
        ].join("\n"),
      }),
    (err) => err instanceof GitHunkError && err.code === "invalid-patch",
  );
});

test("applyGitFileAction stages, unstages (with and without HEAD), discards tracked/untracked, and guards boundaries", async (t) => {
  const { applyGitFileAction } = await jiti.import("./git-hunk.ts");
  const { mkdir, symlink } = await import("node:fs/promises");

  // 1. Repo with no HEAD yet (initial commit) -> stage & unstage via git rm --cached
  const unbornRepo = await createGitFixture(t);
  const firstFile = path.join(unbornRepo, "first.txt");
  await writeFile(firstFile, "hello\n", "utf8");

  await applyGitFileAction({ cwd: unbornRepo, filePath: firstFile, action: "stage" });
  assert.match(runGitSync(unbornRepo, ["status", "--short", "first.txt"]), /^A\s+first\.txt/);

  await applyGitFileAction({ cwd: unbornRepo, filePath: firstFile, action: "unstage" });
  assert.match(runGitSync(unbornRepo, ["status", "--short", "first.txt"]), /^\?\?\s+first\.txt/);

  // 2. Repo with HEAD -> poisoned GIT_* env, stage, unstage, discard tracked & untracked
  const repo = await createGitFixture(t);
  const trackedFile = path.join(repo, "app.ts");
  await writeFile(trackedFile, "export const v = 1;\n", "utf8");
  runGitSync(repo, ["add", "app.ts"]);
  runGitSync(repo, ["commit", "-m", "init"]);

  await writeFile(trackedFile, "export const v = 2;\n", "utf8");
  const poisonedEnv = {
    ...process.env,
    GIT_DIR: "/nonexistent/poisoned",
    GIT_WORK_TREE: "/nonexistent/poisoned-wt",
  };

  const staged = await applyGitFileAction({ cwd: repo, filePath: trackedFile, action: "stage", env: poisonedEnv });
  assert.deepEqual(staged, { ok: true, action: "stage", relativePath: "app.ts" });
  assert.match(runGitSync(repo, ["status", "--short", "app.ts"]), /^M\s+app\.ts/);

  const unstaged = await applyGitFileAction({ cwd: repo, filePath: trackedFile, action: "unstage", env: poisonedEnv });
  assert.deepEqual(unstaged, { ok: true, action: "unstage", relativePath: "app.ts" });
  assert.equal(runGitSync(repo, ["diff", "--cached", "--name-only", "app.ts"]), "");
  assert.equal(runGitSync(repo, ["diff", "--name-only", "app.ts"]), "app.ts");

  const discarded = await applyGitFileAction({ cwd: repo, filePath: trackedFile, action: "discard", env: poisonedEnv });
  assert.deepEqual(discarded, { ok: true, action: "discard", relativePath: "app.ts" });
  assert.equal(await readFile(trackedFile, "utf8"), "export const v = 1;\n");

  const untracked = path.join(repo, "scratch.txt");
  await writeFile(untracked, "temp\n", "utf8");
  await applyGitFileAction({ cwd: repo, filePath: untracked, action: "discard", env: poisonedEnv });
  assert.equal(existsSync(untracked), false);

  // Reject directory discard
  const subDir = path.join(repo, "sub");
  await mkdir(subDir);
  await assert.rejects(
    () => applyGitFileAction({ cwd: repo, filePath: subDir, action: "discard" }),
    (err) => err instanceof GitHunkError && err.statusCode === 400,
  );

  // Reject symlink / outside path
  const outsideFile = path.join(unbornRepo, "outside.txt");
  await writeFile(outsideFile, "secret\n", "utf8");
  const escapeLink = path.join(repo, "escape.txt");
  await symlink(outsideFile, escapeLink);
  await assert.rejects(
    () => applyGitFileAction({ cwd: repo, filePath: escapeLink, action: "discard" }),
    (err) => err instanceof GitHunkError && err.statusCode === 403,
  );
  await assert.rejects(
    () => applyGitFileAction({ cwd: repo, filePath: outsideFile, action: "stage" }),
    (err) => err instanceof GitHunkError && err.statusCode === 403,
  );
});
