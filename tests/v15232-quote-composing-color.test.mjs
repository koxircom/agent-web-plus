import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const cssSource = fs.readFileSync(path.join(root, "app/inline-quote-chip.css"), "utf8");
const chatInputSource = fs.readFileSync(path.join(root, "components/ChatInput.tsx"), "utf8");

test("composing state keeps the quote mirror visible and textarea text transparent", () => {
  assert.equal(
    /\[data-composing="true"\][^{]*\.chat-input-quote-mirror[^{]*\{[^}]*visibility:\s*hidden/s.test(cssSource),
    false,
    "IME composing must not hide the quote mirror",
  );
  assert.equal(
    /\[data-composing="true"\][^{]*textarea\.chat-input-textarea--mirrored[^{]*\{[^}]*color:\s*var\(--text\)/s.test(cssSource),
    false,
    "IME composing must not restore white textarea text over the mirror",
  );
  assert.ok(
    chatInputSource.includes('color: hasInlineQuoteMirror ? "transparent" : "var(--text)"'),
    "mirrored textarea must stay transparent regardless of composing state",
  );
  assert.ok(cssSource.includes(".awp-inline-quote-mirror-token"), "quote mirror token styling must remain");
});

test("inserting an inline quote always keeps a trailing space for typed text", () => {
  const annotationSource = fs.readFileSync(path.join(root, "components/NativeQuoteAnnotations.tsx"), "utf8");
  assert.ok(
    annotationSource.includes('if (!/^[\\s\\n]/.test(after)) insert = insert + " ";'),
    "quote insertion must append a trailing space when the following text is empty or non-space",
  );
  assert.ok(annotationSource.includes("const caret = before.length + insert.length;"), "caret must land after the trailing space");
});

test("quote mirror paints above the textarea without intercepting input", () => {
  const mirrorBlock = cssSource.match(/\.chat-input-quote-mirror\s*\{[^}]*\}/)?.[0] || "";
  assert.ok(/z-index:\s*2\b/.test(mirrorBlock), "mirror must sit above the textarea so IME highlights cannot cover text");
  assert.ok(/pointer-events:\s*none/.test(mirrorBlock), "mirror must stay click-through");
  assert.ok(/user-select:\s*none/.test(mirrorBlock), "mirror text must not become selected");
});

test("quote mirror token inherits exact textarea font metrics so caret never drifts left", () => {
  const tokenBlock = cssSource.match(/\.awp-inline-quote-mirror-token\s*\{[^}]*\}/)?.[0] || "";
  assert.ok(/font-weight:\s*inherit\b/.test(tokenBlock), "mirror token must inherit textarea font-weight to prevent variable-font glyph advance drift");
  assert.equal(/font-weight:\s*[4-9]\d\d\b/.test(tokenBlock), false, "mirror token must not set heavier numeric font-weight than textarea");
  assert.ok(/letter-spacing:\s*inherit\b/.test(tokenBlock), "mirror token must inherit letter-spacing");
});
