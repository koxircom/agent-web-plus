import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("v1.52.7 suppresses autofocus on hover-close of tags submenu so pill never jumps to pin", () => {
  const menu = read("components/SessionRowMenu.tsx");
  assert.match(menu, /const hoverClose = useRef\(false\);/);
  assert.match(menu, /closeTags = setTimeout\(\(\) => \{ hoverClose\.current = true; setView\("main"\); closeTagEditor\(\); \}, 180\);/);
  assert.match(menu, /if \(hoverClose\.current && view === "main"\) \{ hoverClose\.current = false; return; \}/);
  assert.match(menu, /returnToTagsTrigger\.current && view === "main"\) \{ returnToTagsTrigger\.current = false; hoverClose\.current = false;/);
});

test("v1.52.7 guards pill onFocusIn with :focus-visible and resets awpPlaced after leave fade", () => {
  const hook = read("hooks/useLiquidGlassMenu.ts");
  assert.match(hook, /const LEAVE_RESET_MS = 180;/);
  assert.match(hook, /el\.matches\(":focus-visible"\)/);
  assert.match(hook, /if \(!isKeyboardFocus\(item\) && hoveredItem !== item\) return;/);
  assert.match(hook, /delete pill\.dataset\.awpPlaced;/);
  assert.match(hook, /clearLeaveReset\(\);/);
});

test("v1.52.7 hides pill immediately while hovering armed crimson delete confirm button", () => {
  const css = read("app/liquid-glass.css");
  assert.match(css, /:has\(\.pi-native-session-menu-item\.is-danger\.is-confirming:hover\) > \.awp-lg-pill\s*\{\s*opacity:\s*0 !important;/);
});
