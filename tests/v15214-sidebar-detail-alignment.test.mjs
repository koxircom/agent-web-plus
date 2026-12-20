import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("v1.52.14 aligns sidebar header controls with the topbar sidebar toggle on desktop", () => {
  const sidebar = read("components/SessionSidebar.tsx");
  const globals = read("app/globals.css");
  assert.match(sidebar, /className="pi-native-sidebar-header"/);
  assert.doesNotMatch(sidebar, /padding:\s*"12px 10px 8px"/);
  assert.match(globals, /\.pi-native-sidebar-header\s*\{[^}]*padding:\s*12px 10px 8px;/);
  assert.match(
    globals,
    /@media \(min-width: 641px\)\s*\{\s*\.pi-native-sidebar-header\s*\{[^}]*padding-top:\s*4px;/,
  );
});

test("v1.52.14 aligns the workspace picker width with the session rows", () => {
  const sidebar = read("components/SessionSidebar.tsx");
  const globals = read("app/globals.css");
  assert.match(sidebar, /className="pi-native-workspace-picker"/);
  assert.match(
    globals,
    /\.pi-native-workspace-picker\s*\{[^}]*margin-left:\s*-4px;[^}]*margin-right:\s*(?:-4px|calc\(-4px \+ var\(--pi-sidebar-scrollbar-width, 0px\)\));/,
  );
  assert.match(globals, /\.pi-native-session-row\s*\{[^}]*margin:\s*0 6px;/);
});
