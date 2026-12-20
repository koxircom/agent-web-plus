import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const tokenMod = await jiti.import("../lib/inline-quote-token.ts");
const annotationMod = await jiti.import("../components/NativeQuoteAnnotations.tsx");
const chatInputSource = fs.readFileSync(new URL("../components/ChatInput.tsx", import.meta.url), "utf8");
const annotationSource = fs.readFileSync(new URL("../components/NativeQuoteAnnotations.tsx", import.meta.url), "utf8");
const cssSource = fs.readFileSync(new URL("../app/inline-quote-chip.css", import.meta.url), "utf8");

const {
  formatInlineQuotePreview,
  formatInlineQuoteToken,
  hasInlineQuoteTokens,
  parseInlineQuoteSegments,
  serializeInlineQuoteAnnotations,
  INLINE_QUOTE_END,
} = tokenMod;

test("inline quote token preserves a single-line preview and parses back into text segments", () => {
  assert.equal(formatInlineQuotePreview("  第一行\n第二行  很长很长很长很长很长很长很长很长很长很长很长"), "第一行 第二行 很长很长很长很长很长很长很长很长很长...");
  const token = formatInlineQuoteToken("邮箱验证码那一步——我刚接管看了一眼，Cloudflare");
  assert.ok(token.startsWith("❝ "));
  assert.ok(token.endsWith(INLINE_QUOTE_END));
  assert.equal(hasInlineQuoteTokens(token), true);
  assert.equal(hasInlineQuoteTokens("普通文本"), false);
  const value = `请解释 ${token} 和 ${formatInlineQuoteToken("校验并点击「登录」；")} 谢谢`;
  const segments = parseInlineQuoteSegments(value);
  assert.deepEqual(segments.map((s) => s.kind), ["text", "quote", "text", "quote", "text"]);
  assert.equal(segments[1].preview, formatInlineQuotePreview("邮箱验证码那一步——我刚接管看了一眼，Cloudflare"));
  assert.equal(segments[3].preview, "校验并点击「登录」；");
  assert.equal(segments.map((s) => s.kind === "quote" ? `❝ ${s.preview}` : s.text).join(""), value.replace(/\u2063/g, ""));
});

test("inline quote serialization keeps quote blocks at their text-flow position", () => {
  const items = [
    { id: "1", quote: "邮箱验证码那一步——我刚接管看了一眼，Cloudflare", comment: "", createdAt: 1 },
    { id: "2", quote: "校验并点击「登录」；", comment: "引用2", createdAt: 2 },
  ];
  const body = `先看这段 ${formatInlineQuoteToken(items[0].quote)} 再看这段 ${formatInlineQuoteToken(items[1].quote)} 最后结论`;
  const output = serializeInlineQuoteAnnotations(items, body);
  assert.ok(output.startsWith("先看这段"), "quote blocks must not be hoisted above the leading text");
  assert.ok(output.includes("> **引用 [1]**：邮箱验证码那一步——我刚接管看了一眼，Cloudflare"));
  assert.ok(output.includes("> **引用 [2]**：校验并点击「登录」；"));
  assert.ok(output.includes("> **注释**：引用2"));
  assert.ok(output.indexOf("先看这段") < output.indexOf("> **引用 [1]**"));
  assert.ok(output.indexOf("> **引用 [1]**") < output.indexOf("再看这段"));
  assert.ok(output.indexOf("再看这段") < output.indexOf("> **引用 [2]**"));
  assert.ok(output.indexOf("> **引用 [2]**") < output.indexOf("最后结论"));
  assert.equal(output.includes("\u2063"), false);
  // Tokens that were deleted from the composer text are not emitted.
  const onlyText = serializeInlineQuoteAnnotations(items, "已经删除了引用");
  assert.equal(onlyText, "已经删除了引用");
});

test("prepareAnnotationSubmission uses inline serialization for inline tokens and keeps legacy top format for token-less bodies", () => {
  const items = [{ id: "1", quote: "校验并点击「登录」；", comment: "", createdAt: 1 }];
  const inlineBody = `请解释 ${formatInlineQuoteToken(items[0].quote)} 这一段`;
  const prepInline = annotationMod.prepareAnnotationSubmission(items, "send", inlineBody, true, "s1", () => {});
  assert.ok(prepInline);
  assert.ok(prepInline.text.startsWith("请解释"));
  assert.ok(prepInline.text.includes("> **引用 [1]**：校验并点击「登录」；"));
  assert.ok(prepInline.text.includes("这一段"));

  const prepLegacy = annotationMod.prepareAnnotationSubmission(items, "send", "只有正文", true, "s1", () => {});
  assert.ok(prepLegacy);
  assert.ok(prepLegacy.text.startsWith("> **引用 [1]**：校验并点击「登录」；"));
  assert.ok(prepLegacy.text.endsWith("只有正文"));
});

test("composer renders an inline mirror and no top quote rail", () => {
  assert.ok(chatInputSource.includes("hasInlineQuoteMirror"));
  assert.ok(chatInputSource.includes("chat-input-editor-field"));
  assert.ok(chatInputSource.includes("chat-input-quote-mirror"));
  assert.ok(chatInputSource.includes("chat-input-textarea--mirrored"));
  assert.ok(chatInputSource.includes("parseInlineQuoteSegments(value)"));
  assert.ok(chatInputSource.includes("awp-inline-quote-mirror-token"));
  assert.equal(chatInputSource.includes("textIndent"), false, "composer must not use text-indent to dodge top chips");
  assert.equal(annotationSource.includes('host.className = "awp-inline-quote-rail"'), false, "top rail must not be created");
  assert.equal(annotationSource.includes("insertBefore(host, textarea)"), false, "top rail must not be inserted above the textarea");
  assert.ok(annotationSource.includes("insertInlineQuoteTokenIntoComposer"));
  assert.ok(annotationSource.includes("composerSelectionMemory"));
  assert.ok(annotationSource.includes("rememberComposerSelection"));
  assert.ok(annotationSource.includes("formatInlineQuoteToken"));
  assert.ok(cssSource.includes(".chat-input-editor-field"));
  assert.ok(cssSource.includes(".chat-input-quote-mirror"));
  assert.ok(cssSource.includes(".awp-inline-quote-mirror-token"));
  assert.ok(cssSource.includes("grid-area: 3 / 1 / 4 / -1"));
});
