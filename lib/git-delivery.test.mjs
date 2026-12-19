import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const tempRoot = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-git-delivery-test-")));
const bareDir = path.join(tempRoot, "origin.git");
const workDir = path.join(tempRoot, "work");
const binDir = path.join(tempRoot, "bin");
await mkdir(bareDir, { recursive: true });
await mkdir(workDir, { recursive: true });
await mkdir(binDir, { recursive: true });

function gitSync(cwd, args) {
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

gitSync(bareDir, ["init", "--bare", "-b", "main"]);
gitSync(workDir, ["init", "-b", "main"]);
gitSync(workDir, ["config", "user.name", "Test User"]);
gitSync(workDir, ["config", "user.email", "test@example.invalid"]);
await writeFile(path.join(workDir, "README.md"), "# Demo\n", "utf8");
gitSync(workDir, ["add", "README.md"]);
gitSync(workDir, ["commit", "-m", "chore: initial commit"]);
gitSync(workDir, ["remote", "add", "origin", "https://github.com/example/demo.git"]);
// Point pushurl to local bare repo so push works offline while remoteUrl keeps github.com for gh detection
gitSync(workDir, ["config", "remote.origin.pushurl", bareDir]);
gitSync(workDir, ["push", "-u", "origin", "main"]);

const ghStatePath = path.join(tempRoot, "gh-pr.json");
const fakeGh = path.join(binDir, "gh");
await writeFile(fakeGh, `#!/usr/bin/env sh
set -eu
if [ "$1" = "--version" ]; then
  echo "gh version 2.62.0 (mock)"
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  if [ -f "${ghStatePath}" ]; then
    cat "${ghStatePath}"
    exit 0
  fi
  echo "no pull requests found" >&2
  exit 1
fi
if [ "$1" = "pr" ] && [ "$2" = "create" ]; then
  printf '{"number":99,"title":"Mock PR","url":"https://github.com/example/demo/pull/99","state":"OPEN","baseRefName":"main","headRefName":"feat/delivery","isDraft":false}\n' > "${ghStatePath}"
  echo "https://github.com/example/demo/pull/99"
  exit 0
fi
exit 1
`, "utf8");
await chmod(fakeGh, 0o755);

const prevPath = process.env.PATH ?? "";
process.env.PATH = `${binDir}:${prevPath}`;

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const { GitDeliveryError, getGitDeliveryStatus, getGitDiffBundle, runGitDeliveryAction } = await jiti.import("./git-delivery.ts");

after(async () => {
  process.env.PATH = prevPath;
  await rm(tempRoot, { recursive: true, force: true });
});

test("git-delivery supports branch check, suggest, feature branch + commit + push + create PR loop", async () => {
  const cleanStatus = await getGitDeliveryStatus(workDir);
  assert.equal(cleanStatus.isGitRepository, true);
  assert.equal(cleanStatus.branch, "main");
  assert.equal(cleanStatus.isDefaultBranch, true);
  assert.equal(cleanStatus.ghAvailable, true);
  assert.equal(cleanStatus.pr, null);

  await writeFile(path.join(workDir, "feature.ts"), "export const ok = true;\n", "utf8");

  const suggested = await runGitDeliveryAction(workDir, { action: "suggest" });
  assert.match(suggested.suggestion.commitSubject, /feature\.ts/);

  await assert.rejects(
    () => runGitDeliveryAction(workDir, { action: "commit", expectedBranch: "wrong-branch" }),
    (err) => err instanceof GitDeliveryError && err.code === "BRANCH_MISMATCH",
  );

  const delivered = await runGitDeliveryAction(workDir, {
    action: "commit_push_pr",
    expectedBranch: "main",
    createFeatureBranch: true,
    featureBranchHint: "delivery",
    commitMessage: "feat: add delivery flow",
  });

  assert.equal(delivered.branchCreated, "feat/delivery");
  assert.equal(delivered.commit?.status, "created");
  assert.equal(delivered.push?.status, "pushed");
  assert.equal(delivered.pr?.status, "created");
  assert.equal(delivered.pr?.number, 99);
  assert.equal(delivered.pr?.url, "https://github.com/example/demo/pull/99");
  assert.equal(delivered.status.branch, "feat/delivery");
  assert.equal(delivered.status.pr?.number, 99);

  // Calling create_pr again returns opened_existing without error
  const reopened = await runGitDeliveryAction(workDir, { action: "create_pr" });
  assert.equal(reopened.pr?.status, "opened_existing");
  assert.equal(reopened.pr?.number, 99);
});


test("getGitDiffBundle returns working and branch multi-file diffs", async () => {
  await writeFile(path.join(workDir, "untracked.txt"), "alpha\nbeta\n", "utf8");
  const workingBundle = await getGitDiffBundle(workDir, "working");
  assert.equal(workingBundle.isGitRepository, true);
  assert.equal(workingBundle.scope, "working");
  assert.ok(workingBundle.files.some((f) => f.filePath === "untracked.txt" && f.status === "untracked"));
  const untracked = workingBundle.files.find((f) => f.filePath === "untracked.txt");
  assert.match(untracked?.diff ?? "", /\+alpha/);

  const branchBundle = await getGitDiffBundle(workDir, "branch");
  assert.equal(branchBundle.scope, "branch");
  assert.equal(branchBundle.branch, "feat/delivery");
  assert.ok(branchBundle.files.some((f) => f.filePath === "untracked.txt"));
});
