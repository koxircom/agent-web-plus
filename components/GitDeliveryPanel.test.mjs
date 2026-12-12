import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: "export default new Proxy({}, { get: (_, key) => String(key) });",
    };
  },
});

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { GitDeliveryPanel } = await jiti.import("./GitDeliveryPanel.tsx");
const { GitMultiDiffModal } = await jiti.import("./GitMultiDiffModal.tsx");

const explorerSource = await readFile(new URL("./FileExplorer.tsx", import.meta.url), "utf8");
const panelSource = await readFile(new URL("./GitDeliveryPanel.tsx", import.meta.url), "utf8");

const h = React.createElement;

function baseStatus(overrides = {}) {
  return {
    isGitRepository: true,
    rootPath: "/repo",
    branch: "feat/review-delivery",
    defaultBranch: "main",
    isDefaultBranch: false,
    upstreamRef: "origin/feat/review-delivery",
    hasRemote: true,
    hasUpstream: true,
    aheadCount: 0,
    behindCount: 0,
    aheadOfDefaultCount: 0,
    hasWorkingTreeChanges: true,
    ghAvailable: true,
    ghHint: null,
    pr: null,
    ...overrides,
  };
}

function sampleFiles() {
  return [
    { filePath: "src/app.ts", status: "modified", code: "M", indexStatus: "M", worktreeStatus: " " },
  ];
}

test("GitDeliveryPanel hides cleanly for non-repo or clean idle repo", () => {
  const nonRepoHtml = renderToStaticMarkup(h(GitDeliveryPanel, {
    cwd: "/tmp/plain",
    gitFiles: [],
    refreshToken: 0,
    onDeliveryComplete() {},
    initialStatus: { ...baseStatus({ isGitRepository: false, hasWorkingTreeChanges: false }), branch: null },
  }));
  assert.equal(nonRepoHtml, "");

  const cleanHtml = renderToStaticMarkup(h(GitDeliveryPanel, {
    cwd: "/repo",
    gitFiles: [],
    refreshToken: 0,
    onDeliveryComplete() {},
    initialStatus: baseStatus({ hasWorkingTreeChanges: false }),
  }));
  assert.equal(cleanHtml, "");
});

test("GitDeliveryPanel renders branch badge, ahead/behind indicators, PR link, and smart quick action", () => {
  const html = renderToStaticMarkup(h(GitDeliveryPanel, {
    cwd: "/repo",
    gitFiles: sampleFiles(),
    refreshToken: 1,
    onDeliveryComplete() {},
    initialStatus: baseStatus({
      aheadCount: 2,
      behindCount: 1,
      pr: {
        number: 42,
        title: "feat: single-thread delivery",
        url: "https://github.com/org/repo/pull/42",
        state: "open",
        headRefName: "feat/review-delivery",
        baseRefName: "main",
      },
    }),
  }));

  assert.match(html, /data-git-delivery-panel="true"/);
  assert.match(html, /feat\/review-delivery/);
  assert.match(html, /↑2/);
  assert.match(html, /↓1/);
  assert.match(html, /data-git-pr-link="true"/);
  assert.match(html, /PR #42/);
  assert.match(html, /data-git-quick-action="true"/);
});

test("GitDeliveryPanel drawer renders commit summary generator, commit/push/PR actions, and detached HEAD fallback", () => {
  const drawerHtml = renderToStaticMarkup(h(GitDeliveryPanel, {
    cwd: "/repo",
    gitFiles: sampleFiles(),
    refreshToken: 1,
    onDeliveryComplete() {},
    initialStatus: baseStatus({ branch: "main", isDefaultBranch: true }),
    initialDrawerOpen: true,
  }));

  assert.match(drawerHtml, /data-git-delivery-drawer="true"/);
  assert.match(drawerHtml, /data-git-generate-message="true"/);
  assert.match(drawerHtml, /data-git-commit-message="true"/);
  assert.match(drawerHtml, /data-git-action-commit-push="true"/);
  assert.match(drawerHtml, /生成摘要/);

  const detachedHtml = renderToStaticMarkup(h(GitDeliveryPanel, {
    cwd: "/repo",
    gitFiles: sampleFiles(),
    refreshToken: 1,
    onDeliveryComplete() {},
    initialStatus: baseStatus({ branch: null, hasUpstream: false, hasRemote: false, ghAvailable: false }),
  }));
  assert.match(detachedHtml, /Detached HEAD/);
});

test("FileExplorer wires GitDeliveryPanel for local repos without connectionId", () => {
  assert.match(explorerSource, /import\s+\{\s*GitDeliveryPanel\s*\}\s+from\s+"(?:@\/components\/|\.\/)GitDeliveryPanel"/);
  assert.match(explorerSource, /!changesCollapsed\s+&&\s+isGitRepo\s+&&\s+!connectionId/);
  assert.match(explorerSource, /<GitDeliveryPanel[\s\S]*onDeliveryComplete=\{handleGitFileActionComplete\}/);
  assert.match(panelSource, /resolveGitQuickAction/);
});

test("GitDeliveryPanel topbar capsule and GitMultiDiffModal render cleanly", () => {
  const topbarHtml = renderToStaticMarkup(h(GitDeliveryPanel, {
    variant: "topbar",
    cwd: "/repo",
    gitFiles: sampleFiles(),
    changedCount: 3,
    refreshToken: 1,
    onDeliveryComplete() {},
    onOpenDiffReview() {},
    initialStatus: baseStatus({ aheadCount: 1 }),
  }));
  assert.match(topbarHtml, /data-git-topbar-capsule="true"/);
  assert.match(topbarHtml, /data-git-review-diff-btn="true"/);
  assert.match(topbarHtml, />Diff</);
  assert.match(topbarHtml, />3</);

  const modalHtml = renderToStaticMarkup(h(GitMultiDiffModal, {
    open: true,
    cwd: "/repo",
    refreshToken: 1,
    onClose() {},
    onDeliveryComplete() {},
    onReviewWithAi() {},
    initialBundle: {
      isGitRepository: true,
      rootPath: "/repo",
      scope: "working",
      branch: "feat/review-delivery",
      defaultBranch: "main",
      baseRef: "origin/main",
      aheadOfDefaultCount: 1,
      totalFiles: 1,
      totalAdditions: 4,
      totalDeletions: 1,
      truncated: false,
      files: [{
        filePath: "src/app.ts",
        status: "modified",
        additions: 4,
        deletions: 1,
        diff: "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new",
      }],
    },
  }));
  assert.match(modalHtml, /data-git-multi-diff-modal="true"/);
  assert.match(modalHtml, /data-diff-ai-review="true"/);
  assert.match(modalHtml, /src\/app\.ts/);
  assert.match(modalHtml, /\+new/);
});

test("GitDeliveryPanel and GitMultiDiffModal enforce error banners, loadingStatus disable lock, ErrorBoundary, and stacked Escape", async () => {
  const multiDiffSource = await readFile(new URL("./GitMultiDiffModal.tsx", import.meta.url), "utf8");
  assert.match(panelSource, /setStatusError\(/);
  assert.match(panelSource, /data-git-delivery-error="true"/);
  assert.match(panelSource, /disabled=\{quickAction\.disabled \|\| loadingStatus \|\| busyAction !== null\}/);
  assert.match(panelSource, /class GitDeliveryErrorBoundary extends Component/);
  assert.match(multiDiffSource, /listenForStackedDialogEscape\(document, \(\) => onCloseRef\.current\(\)\)/);
  assert.match(multiDiffSource, /class GitMultiDiffErrorBoundary extends Component/);
});
