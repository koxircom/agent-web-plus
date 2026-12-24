import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const toolbarSource = fs.readFileSync(new URL("./QuoteSelectionToolbar.tsx", import.meta.url), "utf8");

test("Ctrl+L is the only quote selection shortcut and respects modifiers/composition", () => {
  const helper = toolbarSource.match(/export function isQuoteSelectionShortcut[\s\S]*?\n\}/);
  assert.ok(helper, "expected exported isQuoteSelectionShortcut helper");
  assert.match(helper[0], /event\.isComposing \|\| event\.keyCode === 229/);
  assert.match(helper[0], /!event\.ctrlKey \|\| event\.metaKey \|\| event\.altKey \|\| event\.shiftKey/);
  assert.match(helper[0], /event\.key\?\.toLowerCase\(\) === "l" \|\| event\.code === "KeyL"/);
  assert.equal(/KeyE|"e"/.test(helper[0]), false, "Ctrl+E must not be bound by the quote shortcut");
});

test("Ctrl+L is captured in-page, prevents default, and reuses the Quote action", () => {
  assert.match(toolbarSource, /window\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(toolbarSource, /isQuoteSelectionShortcut\(event\)/);
  assert.match(toolbarSource, /event\.preventDefault\(\)/);
  assert.match(toolbarSource, /event\.stopPropagation\(\)/);
  assert.match(toolbarSource, /detail: \{ action: "quote", text: snapshot\.text, range: snapshot\.range, rect: snapshot\.rect \}/);
  assert.match(toolbarSource, /readMessageSelection\(messageContentRef\.current\)/);
});

test("selection toolbar renders no visible shortcut hint text", () => {
  assert.equal(toolbarSource.includes("Ctrl+E"), false, "no Ctrl+E hint in toolbar");
  assert.equal(/Ctrl\+L\s*<\/(?:span|kbd|button)>/.test(toolbarSource), false, "no Ctrl+L hint text in toolbar markup");
  assert.match(toolbarSource, />复制<\/button>/);
  assert.match(toolbarSource, />引用<\/button>/);
  assert.match(toolbarSource, /aria-keyshortcuts="Control\+L"/);
});
