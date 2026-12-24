import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("NativeReadonlyImageGallery exposes a copy-image action beside download", async () => {
  const source = await readFile(new URL("./NativeReadonlyImageGallery.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("./NativeReadonlyImageGallery.module.css", import.meta.url), "utf8");
  assert.match(source, /aria-label="下载图片"[\s\S]*aria-label="复制图片"[\s\S]*aria-label="添加到对话"/);
  assert.match(source, /title="复制图片到剪贴板"/);
  assert.match(source, /navigator\.clipboard/);
  assert.match(source, /ClipboardItem/);
  assert.match(source, /"image\/png"/);
  assert.match(source, /imageBlobToPng/);
  assert.match(source, /createImageBitmap/);
  assert.match(source, /已复制图片到剪贴板/);
  assert.match(source, /复制失败，请检查剪贴板权限或使用下载/);
  assert.match(source, /当前浏览器不支持复制图片，请使用下载/);
  assert.match(source, /无法复制此图片来源/);
  assert.match(source, /复制中…/);
  assert.match(css, /\.textButton\s*\{[^}]*min-width:\s*74px;/);
  assert.match(css, /\.message\[data-tone="success"\]\s*\{[^}]*color:\s*#4ade80;/);
  assert.match(source, /aria-label="编辑图片"/);
  assert.match(source, /NativeImageAnnotationEditor/);
  assert.match(source, /handleEditorSave/);
  assert.match(source, /已编辑/);
  assert.match(css, /\.dialogEditing\s*\{[^}]*width:\s*100vw;/);
  assert.match(source, /data-tone=\{message === "已复制图片到剪贴板。" \? "success" : undefined\}/);
});
