import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const repo = fileURLToPath(new URL("..", import.meta.url));
const harness = await build({
  stdin: {
    resolveDir: repo,
    loader: "tsx",
    contents: [
      'import { useState } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import { NativeImageAnnotationEditor } from "./components/NativeImageAnnotationEditor";',
      "function Harness() {",
      "  const [src, setSrc] = useState(null);",
      "  const [mountKey, setMountKey] = useState(0);",
      "  window.__openEditor = (nextSrc) => { window.__saved = null; setSrc(nextSrc); setMountKey((k) => k + 1); };",
      "  if (!src) return null;",
      "  return (",
      '    <div style={{ position: "fixed", inset: 0 }}>',
      "      <NativeImageAnnotationEditor",
      "        key={mountKey}",
      "        src={src}",
      "        onCancel={() => setSrc(null)}",
      "        onSave={async (replacement) => { window.__saved = replacement; setSrc(null); return true; }}",
      "      />",
      "    </div>",
      "  );",
      "}",
      'createRoot(document.getElementById("root")).render(<Harness />);',
    ].join("\n"),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  target: "chrome111",
  jsx: "automatic",
});

const js = harness.outputFiles[0].text;
const server = createServer((req, res) => {
  if (req.url === "/bundle.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    res.end(js);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end('<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><style>html,body,#root{margin:0;width:100%;height:100%;background:#181818;color:#eee;font-family:system-ui}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

const evidence = process.env.IMAGE_EDITOR_EVIDENCE;

test("mobile native image editor exports committed shapes only after pointer interruption", async (t) => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);

  const open = async () => {
    await page.evaluate(() => {
      const original = document.createElement("canvas");
      original.width = 1000;
      original.height = 650;
      const ctx = original.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, 1000, 650);
      window.__openEditor(original.toDataURL("image/png"));
    });
    await page.waitForFunction(() => document.querySelector('canvas[aria-label="图片标注画布"]')?.width === 1000);
  };

  const pointer = async (type, x, y, extra = {}) =>
    page.locator('canvas[aria-label="图片标注画布"]').evaluate((canvas, { type, x, y, extra }) => {
      const bounds = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        pointerId: 9,
        pointerType: extra.pointerType || "touch",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: bounds.left + (x * bounds.width) / 1000,
        clientY: bounds.top + (y * bounds.height) / 650,
        ...extra,
      }));
    }, { type, x, y, extra });

  const rect = async () => {
    await pointer("pointerdown", 100, 100);
    await pointer("pointermove", 400, 280);
    await pointer("pointerup", 400, 280);
  };

  const redPixels = async (saved = false) =>
    page.evaluate(async (saved) => {
      let canvas = document.querySelector('canvas[aria-label="图片标注画布"]');
      if (saved) {
        const img = new Image();
        img.src = window.__saved.previewUrl;
        await img.decode();
        canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        canvas.getContext("2d").drawImage(img, 0, 0);
      }
      const ctx = canvas.getContext("2d");
      const count = (x, y, w, h) => {
        const data = ctx.getImageData(x, y, w, h).data;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 1] < 130 && data[i + 2] < 130) n++;
        return n;
      };
      return { intended: count(50, 50, 410, 290), unwanted: count(600, 360, 400, 290) };
    }, saved);

  const save = async () => {
    await page.getByRole("button", { name: "保存 PNG", exact: true }).click();
    await page.waitForFunction(() => Boolean(window.__saved));
    return redPixels(true);
  };

  const results = [];
  for (const interruption of ["lostpointercapture", "pointercancel", "blur", "released-buttons", "save-during-drag"]) {
    await open();
    await rect();
    assert((await redPixels()).intended > 0);
    await pointer("pointerdown", 650, 420);
    await pointer("pointermove", 970, 620);
    if (interruption === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    else if (interruption === "released-buttons") await pointer("pointermove", 990, 640, { pointerType: "mouse", buttons: 0 });
    else if (interruption !== "save-during-drag") await pointer(interruption, 970, 620);
    const preview = await redPixels();
    const pixels = await save();
    assert(pixels.intended > 0, `${interruption} keeps completed annotation`);
    assert.equal(pixels.unwanted, 0, `${interruption} must not export uncommitted drag shape`);
    results.push({ interruption, previewUnwanted: preview.unwanted, ...pixels });
    if (evidence && interruption === "save-during-drag") {
      await mkdir(evidence, { recursive: true });
      await writeFile(resolve(evidence, "exported.png"), Buffer.from(await page.evaluate(() => window.__saved.previewUrl.split(",")[1]), "base64"));
      await writeFile(resolve(evidence, "report.json"), JSON.stringify({ results, errors }, null, 2));
    }
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(results));
});

test.after(() => new Promise((r) => server.close(r)));
