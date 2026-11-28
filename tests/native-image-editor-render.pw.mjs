import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));

test("native drawing retains the visible pen width when the image is scaled", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    const bundle = await build({
      stdin: { contents: 'import { drawEditorMark } from "./lib/image-editor-render"; window.drawEditorMark = drawEditorMark;', resolveDir: repo },
      bundle: true, write: false, platform: "browser", format: "iife",
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const pixels = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 100;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 100, 100);
      window.drawEditorMark(ctx, { type: "pen", points: [{ x: 20, y: 50 }, { x: 80, y: 50 }], color: "#ff0000", lineWidth: 4 }, 100, 50);
      return [50, 53, 55].map(y => Array.from(ctx.getImageData(50, y, 1, 1).data));
    });
    assert.deepEqual(pixels[0], [255, 0, 0, 255]);
    assert.deepEqual(pixels[1], [255, 0, 0, 255]);
    assert.deepEqual(pixels[2], [255, 255, 255, 255]);
  } finally {
    await browser.close();
  }
});
