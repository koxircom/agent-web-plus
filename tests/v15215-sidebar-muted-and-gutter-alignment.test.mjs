import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("v1.52.15 unselected session titles use the muted token while selected titles stay white", () => {
  const overrides = read("app/sidebar-tag-overrides.css");
  assert.doesNotMatch(overrides, /color:\s*#e2e5ea/);
  assert.match(
    overrides,
    /:root\[data-theme="dark"\] \.pi-native-session-row \.pi-native-session-title,[\s\S]*?:root\[data-theme="black"\] \.pi-native-session-row \.pi-native-session-title\s*\{[^}]*color:\s*var\(--text-muted\);/,
  );
  assert.match(
    overrides,
    /:root\[data-theme="dark"\] \.pi-native-session-row\.is-selected \.pi-native-session-title,[\s\S]*?:root\[data-theme="black"\] \.pi-native-session-row\.is-batch-selected \.pi-native-session-title\s*\{[^}]*color:\s*#ffffff;/,
  );
});

test("v1.52.15 workspace picker compensates the actual sidebar scrollbar gutter so its right edge matches session rows", () => {
  const sidebar = read("components/SessionSidebar.tsx");
  const globals = read("app/globals.css");
  const overrides = read("app/sidebar-tag-overrides.css");
  assert.match(
    globals,
    /\.pi-native-workspace-picker\s*\{[^}]*margin-left:\s*-4px;[^}]*margin-right:\s*calc\(-4px \+ var\(--pi-sidebar-scrollbar-width, 0px\)\);/,
  );
  assert.match(sidebar, /scrollEl\.offsetWidth - scrollEl\.clientWidth/);
  assert.match(sidebar, /pickerEl\.style\.setProperty\("--pi-sidebar-scrollbar-width", `\$\{width\}px`\)/);
  assert.match(sidebar, /new ResizeObserver\(syncSidebarScrollbarWidth\)/);
  assert.doesNotMatch(overrides, /\.pi-native-workspace-picker\s*\{[^}]*margin-right:\s*2px;/);
  assert.match(
    overrides,
    /@media \(pointer: fine\)\s*\{[\s\S]*?\[data-pi-native-session-scroll\]::-webkit-scrollbar\s*\{[^}]*width:\s*6px;/,
  );
});
