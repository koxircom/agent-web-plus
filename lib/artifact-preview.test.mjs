import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
});

const {
  artifactDownloadFilename,
  buildSandboxHtmlDocument,
  extractArtifactTitle,
  isHtmlArtifactLang,
  shouldAutoPreviewHtml,
} = await jiti.import("./artifact-preview.ts");

test("detects HTML artifact languages and auto-preview criteria accurately", () => {
  assert.equal(isHtmlArtifactLang("html"), true);
  assert.equal(isHtmlArtifactLang("HTML"), true);
  assert.equal(isHtmlArtifactLang("htm"), true);
  assert.equal(isHtmlArtifactLang("tsx"), false);

  assert.equal(shouldAutoPreviewHtml("<!DOCTYPE html><html><body>hi</body></html>"), true);
  assert.equal(shouldAutoPreviewHtml("<div>small</div>"), false);
  assert.equal(shouldAutoPreviewHtml("<style>.x{color:red}</style><div class='x'>hello world widget</div>"), true);
});

test("wraps HTML fragments in UTF-8 responsive document and preserves full documents", () => {
  const fragment = buildSandboxHtmlDocument("<h1>Counter</h1><script>console.log(1)</script>");
  assert.match(fragment, /^<!doctype html>/i);
  assert.match(fragment, /<meta charset="utf-8" \/>/i);
  assert.match(fragment, /<h1>Counter<\/h1>/);

  const fullDoc = "<!DOCTYPE html><html><head><title>Demo App</title></head><body>OK</body></html>";
  const builtFull = buildSandboxHtmlDocument(fullDoc);
  assert.match(builtFull, /<meta charset="utf-8" \/>/i);
  assert.match(builtFull, /<title>Demo App<\/title>/);
  assert.equal(extractArtifactTitle("html", fullDoc), "Demo App");
});

test("generates safe filenames and isolates HTML artifact iframes without allow-same-origin", async () => {
  assert.equal(artifactDownloadFilename("html", "Sales Dashboard 2026!"), "sales-dashboard-2026.html");
  assert.equal(artifactDownloadFilename("svg", "Flow"), "flow.svg");
  assert.equal(artifactDownloadFilename("mermaid", "Seq"), "seq.mmd");

  const blockSrc = await readFile(new URL("../components/HtmlArtifactBlock.tsx", import.meta.url), "utf8");
  const drawerSrc = await readFile(new URL("../components/ArtifactCanvasDrawer.tsx", import.meta.url), "utf8");
  for (const src of [blockSrc, drawerSrc]) {
    assert.match(src, /sandbox="allow-scripts"/);
    assert.doesNotMatch(src, /allow-same-origin/);
  }
});
