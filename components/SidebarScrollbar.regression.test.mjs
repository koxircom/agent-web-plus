import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const overrides = readFileSync(new URL("../app/sidebar-tag-overrides.css", import.meta.url), "utf8");

test("sidebar scrollbar matches the compact mobile 6px rail with a 4px content-box pill", () => {
  assert.match(
    overrides,
    /\[data-pi-native-session-scroll\]::-webkit-scrollbar\s*\{[^}]*width:\s*6px;/,
  );
  assert.match(
    overrides,
    /\[data-pi-native-session-scroll\]::-webkit-scrollbar-thumb\s*\{[^}]*background-clip:\s*content-box;[^}]*border:\s*1px\s+solid\s+transparent;/,
  );
});

test("sidebar resize handle is narrowed to 6px and sits strictly outside the sidebar scrollbar", () => {
  const match = overrides.match(
    /\.panel-resize-handle\.sidebar-resize-handle\s*\{([^}]*)\}/,
  );
  assert.ok(match, "sidebar resize handle rule must exist");
  const body = match[1];
  assert.match(body, /width:\s*6px;/);
  assert.match(body, /flex:\s*0\s+0\s+6px;/);
  assert.match(body, /margin:\s*0\s+-6px\s+0\s+0;/);
});
