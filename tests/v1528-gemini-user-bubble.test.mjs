import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("v1.52.8 replaces vertical bottom mask with Gemini-style right-edge tail fade and dark capsule chevron", () => {
  const css = read("components/message/UserMessageBubble.css");
  assert.doesNotMatch(css, /linear-gradient\(to bottom, #000 58%, transparent 100%\)/);
  assert.match(css, /\.awp-user-bubble-collapse-fade\s*\{[\s\S]*linear-gradient\(\s*to right,/);
  assert.match(css, /background:\s*#1f1f1f;/);
  assert.match(css, /color:\s*#e6e6e6;/);
  assert.match(css, /width:\s*34px;/);
  assert.match(css, /height:\s*24px;/);
  assert.match(css, /border-radius:\s*999px;/);
  assert.match(css, /\[aria-expanded="true"\] \.awp-user-bubble-toggle-chevron\s*\{\s*transform:\s*rotate\(180deg\);/);
});

test("v1.52.8 renders bottom-right toggle button in both collapsed and expanded states with line-snapped height", () => {
  const tsx = read("components/message/UserMessageView.tsx");
  assert.match(tsx, /function measureCollapsedLineHeight\(/);
  assert.match(tsx, /className="awp-user-bubble-collapse-fade"/);
  assert.match(tsx, /data-user-message-toggle="true"/);
  assert.match(tsx, /aria-expanded="false"/);
  assert.match(tsx, /aria-expanded="true"/);
  assert.match(tsx, /aria-label="展开消息"/);
  assert.match(tsx, /aria-label="收起消息"/);
});
