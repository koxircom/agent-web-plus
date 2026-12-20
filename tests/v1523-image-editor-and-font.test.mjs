import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const editorTsx = fs.readFileSync(path.join(ROOT, "components/NativeImageAnnotationEditor.tsx"), "utf8");
const editorCss = fs.readFileSync(path.join(ROOT, "components/NativeImageAnnotationEditor.module.css"), "utf8");
const dialogTsx = fs.readFileSync(path.join(ROOT, "components/NativeComposerImageDialog.tsx"), "utf8");
const globalsCss = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");

test("NativeImageAnnotationEditor renders compact single-row top/bottom bars without permanent tips", () => {
  assert.match(editorTsx, /data-editor-bar="top"/);
  assert.match(editorTsx, /data-editor-bar="bottom"/);
  assert.match(editorTsx, /data-editor-style-trigger="true"/);
  assert.match(editorTsx, /data-editor-style-popover="true"/);
  assert.match(editorTsx, /data-editor-hud="true"/);
  assert.doesNotMatch(editorTsx, /TIPS_STORAGE_KEY/);
  assert.doesNotMatch(editorTsx, /toggleTips/);
  assert.doesNotMatch(editorTsx, /padding:\s*"4px 58px"/);
  assert.match(editorTsx, /\{ value: 2, label: "细" \}/);
  assert.match(editorTsx, /\{ value: 4, label: "中" \}/);
  assert.match(editorTsx, /\{ value: 8, label: "粗" \}/);
  assert.match(editorTsx, /DEFAULT_LINE_WIDTH = 4/);
  assert.match(editorTsx, /aria-label="保存 PNG"[\s\S]{0,320}>\s*\{saving \? "保存中…" : "保存"\}/);
  assert.match(editorTsx, /closeButtonRef/);
  assert.match(editorTsx, /onRequestClose/);
  assert.match(editorTsx, /if \(styleOpen\) \{\s*setStyleOpen\(false\);\s*return;\s*\}/);
});

test("NativeImageAnnotationEditor CSS enforces 48/52px rows, 10px side padding, and 360px icon-only fallback", () => {
  assert.match(editorCss, /height:\s*48px/);
  assert.match(editorCss, /min-height:\s*52px/);
  assert.match(editorCss, /padding:\s*4px 10px/);
  assert.match(editorCss, /@media \(max-width:\s*360px\)/);
  assert.match(editorCss, /\.toolLabel\s*\{\s*display:\s*none;/);
  assert.match(editorCss, /font-family:\s*var\(--font-sans/);
});

test("NativeComposerImageDialog delegates close button to editor top row without duplicate floating close", () => {
  assert.doesNotMatch(dialogTsx, /className=\{styles\.close\}/);
  assert.doesNotMatch(dialogTsx, /className=\{styles\.counter\}/);
  assert.match(dialogTsx, /closeButtonRef=\{closeRef\}/);
  assert.match(dialogTsx, /onRequestClose=\{\(\) => request\(\{ type: "close" \}\)\}/);
  assert.match(dialogTsx, /galleryLabel=\{items\.length > 1 \?/);
});

test("Global typography matches Antigravity Inter + Noto Sans SC crisp hierarchy", () => {
  const fontSansMatch = globalsCss.match(/--font-sans:\s*([^;]+);/);
  assert.ok(fontSansMatch, "Expected --font-sans token");
  const val = fontSansMatch[1];
  const idxInter = val.indexOf("var(--font-inter)");
  const idxNoto = val.indexOf("'Noto Sans SC'");
  const idxHarmony = val.indexOf("'HarmonyOS Sans SC'");
  const idxYahei = val.indexOf("'Microsoft YaHei UI'");
  assert.ok(idxInter >= 0 && idxNoto > idxInter, "Noto Sans SC must follow Inter");
  assert.ok(idxHarmony > idxNoto && idxYahei > idxNoto, "Noto Sans SC must precede HarmonyOS/YaHei");
  assert.match(globalsCss, /\.markdown-body\s*\{[\s\S]*?font-weight:\s*350;/);
  assert.match(globalsCss, /\.markdown-body strong\s*\{[\s\S]*?font-weight:\s*650;/);
});
