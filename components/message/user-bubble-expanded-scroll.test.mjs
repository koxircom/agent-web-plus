import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("expanded long user bubbles scroll internally with a visible scrollbar", () => {
  const css = read("components/message/UserMessageBubble.css");
  const expandedRule = css.match(
    /\[data-user-message-bubble="true"\]\[data-user-message-expanded="true"\]\s*\{[\s\S]*?\}/,
  );
  assert.ok(expandedRule, "expanded bubble rule must exist");
  assert.match(expandedRule[0], /max-height:\s*min\(75vh,\s*600px\)/);
  assert.match(expandedRule[0], /overflow-y:\s*auto/);
  assert.match(expandedRule[0], /overflow-x:\s*hidden/);
  assert.match(expandedRule[0], /scrollbar-color:/);
  assert.match(
    css,
    /\[data-user-message-bubble="true"\]\[data-user-message-expanded="true"\]::-webkit-scrollbar-thumb\s*\{[\s\S]*?background:/,
  );
});

test("mobile enhancement styles no longer force max-height onto user bubble containers", () => {
  const css = read("app/enhancements.css");
  const mobileRule = css.match(
    /@media \(max-width: 768px\)\s*\{[\s\S]*?div\[style\*="maxHeight: 300"\][\s\S]*?\}/,
  );
  assert.ok(mobileRule, "legacy mobile max-height rule must still exist");
  assert.doesNotMatch(mobileRule[0], /var\(--user-bg\)/);
  assert.doesNotMatch(mobileRule[0], /var\(--bg-user\)/);
});
