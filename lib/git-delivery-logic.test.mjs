import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const {
  buildCommitAndPrSuggestion,
  nonRepositoryDeliveryStatus,
  parseAheadBehindCounts,
  parseCustomCommitMessage,
  resolveAutoFeatureBranchName,
  resolveGitQuickAction,
  sanitizeFeatureBranchName,
  parseGitNumstatOutput,
  splitUnifiedDiffByFile,
  buildSyntheticUntrackedDiff,
  buildMultiDiffReviewPrompt,
} = await jiti.import("./git-delivery-logic.ts");

test("resolveGitQuickAction matches T3 Code commit -> push -> PR state machine", () => {
  const base = {
    ...nonRepositoryDeliveryStatus(),
    isGitRepository: true,
    repositoryRoot: "/repo",
    branch: "feat/demo",
    defaultBranch: "main",
    isDefaultBranch: false,
    hasRemote: true,
    remoteName: "origin",
    ghAvailable: true,
  };

  assert.deepEqual(
    resolveGitQuickAction({ ...base, hasWorkingTreeChanges: true }, false),
    { kind: "run_action", action: "commit_push_pr", label: "提交并创建 PR", disabled: false },
  );
  assert.deepEqual(
    resolveGitQuickAction({ ...base, hasWorkingTreeChanges: true, isDefaultBranch: true }, false),
    { kind: "run_action", action: "commit_push", label: "提交并推送", disabled: false },
  );
  assert.deepEqual(
    resolveGitQuickAction({ ...base, hasWorkingTreeChanges: true, behindCount: 2 }, false),
    { kind: "run_action", action: "commit", label: "提交", disabled: false },
  );
  assert.equal(
    resolveGitQuickAction({ ...base, behindCount: 3 }, false).kind,
    "pull",
  );
  assert.deepEqual(
    resolveGitQuickAction({ ...base, aheadCount: 2 }, false),
    { kind: "run_action", action: "create_pr", label: "推送并创建 PR", disabled: false },
  );
  assert.deepEqual(
    resolveGitQuickAction({
      ...base,
      pr: { number: 42, title: "Demo", url: "https://github.com/a/b/pull/42", state: "open", baseBranch: "main", headBranch: "feat/demo", isDraft: false },
    }, false),
    { kind: "open_pr", label: "查看 PR #42", disabled: false },
  );
  assert.equal(resolveGitQuickAction({ ...base }, false).disabled, true);
});

test("sanitizeFeatureBranchName and resolveAutoFeatureBranchName avoid collisions", () => {
  assert.equal(sanitizeFeatureBranchName("Add Git PR Delivery Flow!"), "feat/add-git-pr-delivery-flow");
  assert.equal(
    resolveAutoFeatureBranchName(["main", "feat/demo", "feat/demo-2"], "Demo"),
    "feat/demo-3",
  );
});

test("buildCommitAndPrSuggestion and parsers format commit and PR templates", () => {
  const suggestion = buildCommitAndPrSuggestion({
    branch: "feat/git-pr",
    repositoryRoot: "/repo",
    totalAdditions: 200,
    totalDeletions: 5,
    files: [
      { filePath: "/repo/components/GitDeliveryPanel.tsx", status: "added" },
      { filePath: "/repo/lib/git-delivery.ts", status: "modified" },
    ],
    recentCommitSubjects: ["feat: initial scaffolding"],
  });
  assert.match(suggestion.commitSubject, /^feat: update components\/GitDeliveryPanel\.tsx, lib\/git-delivery\.ts/);
  assert.match(suggestion.prBody, /## 变更摘要/);
  assert.deepEqual(parseAheadBehindCounts("2\t5"), { behindCount: 2, aheadCount: 5 });
  assert.deepEqual(parseCustomCommitMessage("feat: hello\r\n\r\nbody line"), {
    subject: "feat: hello",
    body: "body line",
  });
});


test("parseGitNumstatOutput, splitUnifiedDiffByFile, buildSyntheticUntrackedDiff and buildMultiDiffReviewPrompt", () => {
  const numstat = parseGitNumstatOutput("12\t3\tsrc/a.ts\0-\t-\tassets/logo.png\0");
  assert.deepEqual(numstat.get("src/a.ts"), { additions: 12, deletions: 3, binary: false });
  assert.deepEqual(numstat.get("assets/logo.png"), { additions: 0, deletions: 0, binary: true });

  const split = splitUnifiedDiffByFile([
    "diff --git a/a.ts b/a.ts",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "diff --git a/b.ts b/b.ts",
    "--- a/b.ts",
    "+++ b/b.ts",
    "@@ -1 +1 @@",
    "-1",
    "+2",
  ].join("\n"));
  assert.equal(split.size, 2);
  assert.match(split.get("a.ts") ?? "", /\+new/);
  assert.match(split.get("b.ts") ?? "", /\+2/);

  const synth = buildSyntheticUntrackedDiff("new.ts", "const x = 1;\nconst y = 2;");
  assert.equal(synth.additions, 2);
  assert.equal(synth.truncated, false);
  assert.match(synth.diff, /\+const x = 1;/);

  const prompt = buildMultiDiffReviewPrompt({
    isGitRepository: true,
    rootPath: "/repo",
    scope: "branch",
    branch: "feat/diff-review",
    defaultBranch: "main",
    baseRef: "origin/main",
    aheadOfDefaultCount: 2,
    totalFiles: 1,
    totalAdditions: 5,
    totalDeletions: 1,
    truncated: false,
    files: [{ filePath: "src/a.ts", status: "modified", additions: 5, deletions: 1, diff: "+foo" }],
  });
  assert.match(prompt, /feat\/diff-review/);
  assert.match(prompt, /src\/a\.ts/);
});
