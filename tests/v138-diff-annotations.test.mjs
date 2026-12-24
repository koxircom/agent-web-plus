import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
globalThis.React = React;
import { renderToStaticMarkup } from "react-dom/server";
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

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { GitMultiDiffModal } = await jiti.import("../components/GitMultiDiffModal.tsx");

test("GitMultiDiffModal renders line-level annotation triggers, annotation count badge, and send button", () => {
  const bundle = {
    isGitRepository: true,
    rootPath: "/repo",
    scope: "working",
    branch: "feat/test",
    defaultBranch: "main",
    baseRef: "main",
    aheadOfDefaultCount: 1,
    totalFiles: 1,
    totalAdditions: 2,
    totalDeletions: 1,
    truncated: false,
    files: [
      {
        filePath: "src/index.ts",
        status: "modified",
        additions: 2,
        deletions: 1,
        diff: [
          "diff --git a/src/index.ts b/src/index.ts",
          "--- a/src/index.ts",
          "+++ b/src/index.ts",
          "@@ -1,2 +1,3 @@",
          "-const x = 1;",
          "+const x = 2;",
          "+const y = 3;",
          " export { x };",
        ].join("\n"),
      },
    ],
  };

  const html = renderToStaticMarkup(
    React.createElement(GitMultiDiffModal, {
      open: true,
      cwd: "",
      refreshToken: 0,
      onClose: () => {},
      onDeliveryComplete: () => {},
      onReviewWithAi: () => {},
      initialBundle: bundle,
      initialAnnotations: [
        {
          id: "ann-1",
          filePath: "src/index.ts",
          lineNumber: 1,
          side: "add",
          lineContent: "const x = 2;",
          comment: "改回常量命名",
        },
      ],
    }),
  );

  assert.match(html, /data-diff-annotate-trigger="add:1"/);
  assert.match(html, /data-diff-annotate-trigger="del:1"/);
  assert.match(html, /data-diff-annotation-count="1"/);
  assert.match(html, /1 条批注/);
  assert.match(html, /data-diff-send-annotations="true"/);
  assert.match(html, /发送批注修改/);
  assert.match(html, /改回常量命名/);
});

test("Wiring, portal removal, and HTTP LAN security invariants hold across owned files", () => {
  const chatAreaSrc = readFileSync(
    new URL("../components/app-shell/AppShellChatWindowArea.tsx", import.meta.url),
    "utf8",
  );
  const modalsSrc = readFileSync(
    new URL("../components/app-shell/AppShellModals.tsx", import.meta.url),
    "utf8",
  );
  const diffAnnSrc = readFileSync(
    new URL("../lib/diff-annotations.ts", import.meta.url),
    "utf8",
  );
  const diffModalSrc = readFileSync(
    new URL("../components/GitMultiDiffModal.tsx", import.meta.url),
    "utf8",
  );

  assert.match(modalsSrc, /onSendAnnotations=\{handleReviewDiffWithAi\}/);
  assert.equal(chatAreaSrc.includes("PortalPreviewBar"), false);
  assert.equal(modalsSrc.includes("PortalCanvasDrawer"), false);
  assert.equal(existsSync(new URL("../components/PortalPreviewBar.tsx", import.meta.url)), false);
  assert.equal(existsSync(new URL("../lib/portal-detector.ts", import.meta.url)), false);
  assert.equal(existsSync(new URL("../app/api/portals", import.meta.url)), false);

  // HTTP LAN (!isSecureContext) safety: never call clipboard/subtle or unguarded randomUUID
  for (const src of [diffAnnSrc, diffModalSrc, chatAreaSrc, modalsSrc]) {
    assert.equal(src.includes("navigator.clipboard"), false);
    assert.equal(src.includes("crypto.subtle"), false);
  }
  assert.match(diffAnnSrc, /typeof globalThis\.crypto\.randomUUID === "function"/);
});
