import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("v1.52.6 keeps sliding pill glide active on Windows reduced-motion while keeping panel float off", () => {
  const hook = read("hooks/useLiquidGlassMenu.ts");
  assert.match(hook, /const top = Math\.round\(/);
  assert.match(hook, /const left = Math\.round\(/);
  assert.match(hook, /const width = Math\.round\(/);
  assert.match(hook, /const height = Math\.round\(/);
  assert.match(hook, /target\.classList\.contains\("is-confirming"\)/);
  assert.match(hook, /if \(immediate\) \{\s*pill\.style\.transition = "none";/);
  assert.doesNotMatch(hook, /if \(immediate \|\| reduced\) \{\s*pill\.style\.transition = "none";/);
  assert.match(hook, /if \(floatAmplitude > 0 && !reduced\)/);
});

test("v1.52.6 removes permanent compositor blur trap and renders crisp crimson confirm-delete button", () => {
  const lg = read("app/liquid-glass.css");
  assert.match(lg, /animation:\s*awp-lg-panel-enter var\(--awp-lg-duration\) var\(--awp-lg-jelly-ease\) backwards;/);
  assert.match(lg, /@media \(max-resolution:\s*1\.25dppx\)/);
  assert.match(lg, /background:\s*linear-gradient\(180deg,\s*#e53935 0%,\s*#c81e1e 100%\) !important;/);
  assert.match(lg, /\.pi-native-session-menu-item\.is-danger\.is-confirming :is\(span, svg, \.pi-native-session-menu-icon\)\s*\{\s*color:\s*#ffffff !important;/);
  assert.doesNotMatch(lg, /rgba\(255,\s*69,\s*58,\s*0\.16\)/);
  assert.doesNotMatch(lg, /color:\s*#ff6961 !important/);
});

test("v1.52.6 keeps SessionRowMenu delete row height uniform at 32px", () => {
  const menu = read("components/SessionRowMenu.tsx");
  assert.match(menu, /height:\s*32,\s*minHeight:\s*32,\s*whiteSpace:\s*"nowrap"/);
});
