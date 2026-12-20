import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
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
const { POST: probePost } = await jiti.import("../app/api/portals/probe/route.ts");
const { PortalPreviewBar, PortalCanvasDrawer, isPortalArtifactCanvas, PORTAL_ARTIFACT_LANG } = await jiti.import("../components/PortalPreviewBar.tsx");
const { GitMultiDiffModal } = await jiti.import("../components/GitMultiDiffModal.tsx");

function makeProbeRequest(body, headers = {}) {
  return new Request("http://127.0.0.1:30140/api/portals/probe", {
    method: "POST",
    headers: {
      host: "127.0.0.1:30140",
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("POST /api/portals/probe rejects untrusted host, non-JSON, and SSRF targets, and probes live local HTTP server", async () => {
  const untrustedRes = await probePost(
    makeProbeRequest({ url: "http://127.0.0.1:3000" }, { host: "evil.example.com" }),
  );
  assert.equal(untrustedRes.status, 403);

  const wrongTypeRes = await probePost(
    new Request("http://127.0.0.1:30140/api/portals/probe", {
      method: "POST",
      headers: { host: "127.0.0.1:30140", "content-type": "text/plain" },
      body: "{}",
    }),
  );
  assert.equal(wrongTypeRes.status, 415);

  const ssrfRes = await probePost(makeProbeRequest({ url: "http://169.254.169.254/latest/meta-data" }));
  assert.equal(ssrfRes.status, 400);

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><head><title>Vite Test App</title></head><body>ok</body></html>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");

  try {
    const liveRes = await probePost(
      makeProbeRequest({
        url: `http://10.0.0.2:${addr.port}`,
        probeUrl: `http://127.0.0.1:${addr.port}`,
      }),
    );
    assert.equal(liveRes.status, 200);
    const json = await liveRes.json();
    assert.deepEqual(json, {
      port: addr.port,
      url: `http://10.0.0.2:${addr.port}`,
      reachable: true,
      statusCode: 200,
      title: "Vite Test App",
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("PortalPreviewBar renders compact pill only when portals exist and PortalCanvasDrawer renders iframe", () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(PortalPreviewBar, {
      sessionId: "sess-1",
      initialPortals: [],
    }),
  );
  assert.equal(emptyHtml, "");

  const barHtml = renderToStaticMarkup(
    React.createElement(PortalPreviewBar, {
      sessionId: "sess-1",
      activeCwd: "/workspace",
      initialPortals: [
        {
          detected: {
            port: 5173,
            protocol: "http",
            originalHost: "localhost",
            displayHost: "10.0.0.2",
            url: "http://10.0.0.2:5173",
            probeUrl: "http://127.0.0.1:5173",
            serviceName: "Vite",
            source: "bash",
          },
          probe: {
            port: 5173,
            url: "http://10.0.0.2:5173",
            reachable: true,
            statusCode: 200,
            title: "Demo App",
          },
        },
      ],
    }),
  );
  assert.match(barHtml, /data-portal-preview-bar="true"/);
  assert.match(barHtml, /data-portal-preview-btn="5173"/);
  assert.match(barHtml, /:5173/);
  assert.match(barHtml, /Demo App/);
  assert.match(barHtml, /href="http:\/\/10\.0\.0\.2:5173"/);
  assert.match(barHtml, /data-portal-refresh="true"/);
  assert.match(barHtml, /data-portal-dismiss="true"/);

  assert.equal(
    isPortalArtifactCanvas({ kind: "html", lang: PORTAL_ARTIFACT_LANG, code: "http://10.0.0.2:5173" }),
    true,
  );
  assert.equal(
    isPortalArtifactCanvas({ kind: "html", lang: "html", code: "<div>hi</div>" }),
    false,
  );

  const drawerHtml = renderToStaticMarkup(
    React.createElement(PortalCanvasDrawer, {
      url: "http://10.0.0.2:5173",
      title: "Demo App (:5173)",
      onClose: () => {},
    }),
  );
  assert.match(drawerHtml, /data-portal-canvas-drawer="true"/);
  assert.match(drawerHtml, /<iframe[^>]+src="http:\/\/10\.0\.0\.2:5173"/);
  assert.match(drawerHtml, /新标签打开/);
});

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

test("Wiring and HTTP LAN security invariants hold across owned files", () => {
  const chatAreaSrc = readFileSync(
    new URL("../components/app-shell/AppShellChatWindowArea.tsx", import.meta.url),
    "utf8",
  );
  const modalsSrc = readFileSync(
    new URL("../components/app-shell/AppShellModals.tsx", import.meta.url),
    "utf8",
  );
  const portalBarSrc = readFileSync(
    new URL("../components/PortalPreviewBar.tsx", import.meta.url),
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

  assert.match(chatAreaSrc, /<PortalPreviewBar/);
  assert.match(modalsSrc, /PortalCanvasDrawer/);
  assert.match(modalsSrc, /onSendAnnotations=\{handleReviewDiffWithAi\}/);

  // HTTP LAN (!isSecureContext) safety: never call clipboard/subtle or unguarded randomUUID
  for (const src of [portalBarSrc, diffAnnSrc, diffModalSrc, chatAreaSrc, modalsSrc]) {
    assert.equal(src.includes("navigator.clipboard"), false);
    assert.equal(src.includes("crypto.subtle"), false);
  }
  assert.match(diffAnnSrc, /typeof globalThis\.crypto\.randomUUID === "function"/);
});
