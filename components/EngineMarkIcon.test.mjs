import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { EngineMarkIcon, EngineBrandLockup } = await jiti.import("./EngineMarkIcon.tsx");

test("EngineMarkIcon renders official crisp vector SVGs for pi, codex, acp, and project", () => {
  for (const kind of ["pi", "codex", "acp", "project"]) {
    const html = renderToStaticMarkup(React.createElement(EngineMarkIcon, { kind, size: 14 }));
    assert.match(html, new RegExp(`data-pi-engine-mark="${kind}"`));
    if (kind === "pi") {
      assert.match(html, /viewBox="0 0 4 4"/);
      assert.match(html, /M0 0H3V2H2V1H1V2H2V3H1V4H0Z/);
      assert.match(html, /M3 2H4V4H3Z/);
    } else {
      assert.match(html, /viewBox="0 0 24 24"/);
    }
  }
  const acpHtml = renderToStaticMarkup(React.createElement(EngineMarkIcon, { kind: "acp", size: 20 }));
  assert.doesNotMatch(acpHtml, /fill-rule="evenodd"/, "Antigravity logo must be the solid sweeping arch without an A-triangle cutout");
});

test("EngineBrandLockup renders compact SVG logo + official-font wordmark for all three engines", () => {
  for (const [kind, expected] of [["acp", "Antigravity"], ["codex", "Codex"], ["pi", "Pi Agent"]]) {
    const html = renderToStaticMarkup(React.createElement(EngineBrandLockup, { kind }));
    assert.match(html, new RegExp(`data-pi-engine-lockup="${kind}"`));
    assert.match(html, new RegExp(`data-pi-engine-mark="${kind}"`));
    assert.match(html, new RegExp(`>${expected}</text>`));
  }
});
