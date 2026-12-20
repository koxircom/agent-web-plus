import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("v1.52.10 preloads ModelSelector and never unmounts placeholder into dynamic null loading state", () => {
  const src = read("components/chat-input/ChatInputLazyControls.tsx");
  assert.match(src, /function loadModelSelectorComponent\(\)/);
  assert.match(src, /export const LazyModelSelector = dynamic\(/);

  const start = src.indexOf("export function LazyToolbarModelSelector");
  assert.ok(start > 0, "LazyToolbarModelSelector definition must exist");
  const toolbarSrc = src.slice(start);
  assert.match(toolbarSrc, /useEffect\(/);
  assert.match(toolbarSrc, /if \(resolvedSelector\) \{/);
  assert.doesNotMatch(toolbarSrc, /if \(activated\) \{/);
  assert.doesNotMatch(toolbarSrc, /setActivated\(true\)/);
  assert.doesNotMatch(toolbarSrc, /<LazyModelSelector\b/);
});
