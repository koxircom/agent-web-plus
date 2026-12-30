import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);

async function loadSubject() {
  const { createJiti } = await import("jiti");
  const jiti = createJiti(import.meta.url, {
    alias: { "@": process.cwd() },
    interopDefault: true,
  });
  const worktree = await jiti.import("./worktree.ts");
  const route = await jiti.import("../app/api/worktrees/route.ts");
  const allowedRoots = await jiti.import("./allowed-roots.ts");
  return { ...worktree, worktreesGET: route.GET, allowFileRoot: allowedRoots.allowFileRoot };
}

async function git(cwd, args) {
  await execFileAsync("git", ["-C", cwd, ...args]);
}

test("main and linked worktrees share one canonical project root", async (t) => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pi-web-worktree-"));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const repo = path.join(tempRoot, "repo");
  const linked = path.join(tempRoot, "linked");
  await execFileAsync("git", ["init", repo]);
  await git(repo, ["config", "user.name", "Agent Web Plus Test"]);
  await git(repo, ["config", "user.email", "pi-web-test@example.invalid"]);
  await git(repo, ["config", "commit.gpgsign", "false"]);
  await writeFile(path.join(repo, "README.md"), "# test\n");
  await git(repo, ["add", "README.md"]);
  await git(repo, ["commit", "-m", "initial"]);
  await git(repo, ["worktree", "add", "-b", "feature/test", linked]);

  const { diagnoseWorktrees, findCurrentWorktreePath, listWorktrees, resolveProject } = await loadSubject();
  const mainProject = await resolveProject(`${repo}${path.sep}`);
  const linkedProject = await resolveProject(linked);

  assert.equal(mainProject.isTopLevel, true);
  assert.equal(mainProject.isWorktree, false);
  assert.equal(linkedProject.isTopLevel, true);
  assert.equal(linkedProject.isWorktree, true);
  assert.equal(linkedProject.branch, "feature/test");
  assert.equal(mainProject.projectRoot, linkedProject.projectRoot);

  const worktrees = await listWorktrees(linked);
  const listedLinked = worktrees.find((worktree) => worktree.branch === "feature/test");
  assert.ok(listedLinked);
  assert.equal(findCurrentWorktreePath(worktrees, `${linked}${path.sep}`), listedLinked.path);

  const diagnosis = await diagnoseWorktrees(linked);
  assert.equal(diagnosis.isGit, true);
  assert.equal(diagnosis.gitAvailable, true);
  assert.equal(diagnosis.unavailableReason, null);
  assert.equal(diagnosis.unavailableMessage, null);
  assert.equal(diagnosis.worktrees.length, 2);
});

test("diagnoseWorktrees and GET /api/worktrees report not-git-repo cleanly", async (t) => {
  const nonGitDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-nongit-"));
  t.after(() => rm(nonGitDir, { recursive: true, force: true }));

  const { allowFileRoot, diagnoseWorktrees, invalidateProjectCache, worktreesGET } = await loadSubject();
  invalidateProjectCache();
  allowFileRoot(nonGitDir);

  const diag = await diagnoseWorktrees(nonGitDir);
  assert.equal(diag.isGit, false);
  assert.equal(diag.gitAvailable, true);
  assert.equal(diag.unavailableReason, "not-git-repo");
  assert.match(diag.unavailableMessage, /不是 Git 仓库/);
  assert.deepEqual(diag.worktrees, []);

  const res = await worktreesGET(
    new Request(`http://127.0.0.1:30141/api/worktrees?cwd=${encodeURIComponent(nonGitDir)}`),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.isGit, false);
  assert.equal(body.gitAvailable, true);
  assert.equal(body.unavailableReason, "not-git-repo");
  assert.match(body.unavailableMessage, /不是 Git 仓库/);
  assert.deepEqual(body.worktrees, []);
});

test("diagnoseWorktrees and GET /api/worktrees capture ENOENT when git is not installed", async (t) => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-nogit-bin-"));
  const origPath = process.env.PATH;
  t.after(() => {
    if (origPath === undefined) delete process.env.PATH;
    else process.env.PATH = origPath;
    return rm(tempDir, { recursive: true, force: true });
  });

  const {
    allowFileRoot,
    classifyWorktreeError,
    diagnoseWorktrees,
    invalidateProjectCache,
    worktreesGET,
  } = await loadSubject();

  const enoentDiag = classifyWorktreeError(Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }));
  assert.equal(enoentDiag.gitAvailable, false);
  assert.equal(enoentDiag.unavailableReason, "git-not-installed");
  assert.match(enoentDiag.unavailableMessage, /未安装 Git/);

  invalidateProjectCache();
  allowFileRoot(tempDir);
  process.env.PATH = "";

  const diag = await diagnoseWorktrees(tempDir);
  assert.equal(diag.isGit, false);
  assert.equal(diag.gitAvailable, false);
  assert.equal(diag.unavailableReason, "git-not-installed");
  assert.match(diag.unavailableMessage, /未安装 Git/);
  assert.deepEqual(diag.worktrees, []);

  const res = await worktreesGET(
    new Request(`http://127.0.0.1:30141/api/worktrees?cwd=${encodeURIComponent(tempDir)}`),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.isGit, false);
  assert.equal(body.gitAvailable, false);
  assert.equal(body.unavailableReason, "git-not-installed");
  assert.match(body.unavailableMessage, /未安装 Git/);
  assert.deepEqual(body.worktrees, []);
});
