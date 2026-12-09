import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const cssStub = fileURLToPath(new URL("./NativeTurnUsage.tsx", import.meta.url));

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "@": projectRoot,
    "./NativeTurnUsage.css": cssStub,
  },
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { NativeTurnUsage } = await jiti.import("./NativeTurnUsage.tsx");

const SAMPLE_USAGE = {
  input: 250,
  output: 698,
  cacheRead: 345600,
  cacheWrite: 0,
  totalTokens: 346548,
  cost: 0.0806,
  stepCount: 2,
  toolStepCount: 1,
  model: "google/gemini-2.5-pro",
  lastStep: { input: 100, output: 200, cacheRead: 1000, cacheWrite: 0, cost: 0.02 },
  subagent: null,
  subagentIncomplete: false,
};

test("NativeTurnUsage SSR renders right-side trigger button with compact token units", () => {
  const html = renderToStaticMarkup(React.createElement(NativeTurnUsage, { usage: SAMPLE_USAGE }));
  assert.match(html, /data-pi-native-turn-usage="true"/);
  assert.match(html, /346\.5K tokens/);
  assert.doesNotMatch(html, /主会话 346,548/);
});

test("NativeTurnUsage decouples toggleFromElement from turn-usage-total toggle so inline click always works", () => {
  const src = readFileSync(new URL("./NativeTurnUsage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(
    src,
    /toggleFromElement\([^)]*\)\s*\{\s*if\s*\(!enabled\)\s*return/,
    "toggleFromElement must not abort when turn-usage-total is disabled",
  );
  assert.match(
    src,
    /if\s*\(!enabled\s*&&\s*!externalAnchorRef\.current\)\s*setOpen\(false\)/,
    "disabling turn-usage-total must preserve open external anchor popovers",
  );
  assert.match(
    src,
    /if\s*\(!enabled\)\s*\{\s*return\s+open\s*&&\s*externalAnchorRef\.current\s*\?\s*renderPopoverPortal\(\)\s*:\s*null/,
    "disabled right badge must still portal the popover when triggered via external inline anchor",
  );
});
