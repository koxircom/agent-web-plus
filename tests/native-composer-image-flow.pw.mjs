import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const built = await build({
  entryPoints: [path.join(root, "tests/fixtures/native-composer-image-flow.tsx")],
  outdir: path.join(root, ".native-composer-flow"), bundle: true, write: false, platform: "browser", format: "iife",
  loader: { ".woff2": "empty", ".woff": "empty", ".ttf": "empty", ".svg": "text", ".png": "empty" },
  alias: { "@": root, "server-only": "next/dist/compiled/server-only/empty.js" },
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
});
const js = built.outputFiles.find(file => file.path.endsWith(".js"))?.text;
const css = built.outputFiles.filter(file => file.path.endsWith(".css")).map(file => file.text).join("\n");
assert.ok(js);
const server = createServer((request, response) => {
  if (request.url === "/bundle.js") { response.setHeader("content-type", "text/javascript"); response.end(js); return; }
  response.setHeader("content-type", "text/html");
  response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

test("real shared ChatInput saves an annotated attachment for Pi and Codex without an external ref", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 900 }]) {
    for (const engine of ["pi", "codex"]) {
      const context = await browser.newContext({ viewport, hasTouch: viewport.width === 390 });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${server.address().port}/?engine=${engine}`);
      const image = await page.evaluate(() => {
        const canvas = document.createElement("canvas"); canvas.width = 300; canvas.height = 200;
        const ctx = canvas.getContext("2d"); ctx.fillStyle = "white"; ctx.fillRect(0, 0, 300, 200);
        return canvas.toDataURL("image/png").split(",")[1];
      });
      await page.locator('input[data-pi-media-picker="true"]').setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: Buffer.from(image, "base64") });
      const attachment = page.locator('button[data-pi-native-image-owner="true"]');
      await attachment.waitFor();
      const before = await attachment.locator("img").getAttribute("src");
      await attachment.click();
      const canvas = page.getByLabel("图片标注画布");
      await canvas.waitFor({ state: "visible" });
      await page.getByRole("button", { name: "✍️ 画笔" }).click();
      const box = await canvas.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width * .2, box.y + box.height * .2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * .8, box.y + box.height * .8, { steps: 4 });
      await page.mouse.up();
      await page.getByRole("button", { name: "保存 PNG" }).click();
      await page.getByRole("dialog", { name: "图片预览" }).waitFor({ state: "detached" });
      const after = await attachment.locator("img").getAttribute("src");
      assert.notEqual(after, before, `${engine} attachment must change after save`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    }
  } finally { await browser.close(); }
});

test("real ChatInput rejects a stale image save after another attachment takes the same preview slot", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await page.goto(`http://127.0.0.1:${server.address().port}/?engine=codex&withRef=1`);
    const images = await page.evaluate(() => ["white", "blue"].map(color => {
      const canvas = document.createElement("canvas"); canvas.width = 300; canvas.height = 200;
      const ctx = canvas.getContext("2d"); ctx.fillStyle = color; ctx.fillRect(0, 0, 300, 200);
      return canvas.toDataURL("image/png").split(",")[1];
    }));
    await page.locator('input[data-pi-media-picker="true"]').setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: Buffer.from(images[0], "base64") });
    const attachment = page.locator('button[data-pi-native-image-owner="true"]');
    await attachment.waitFor();
    await page.waitForFunction(() => Boolean(window.__PI_NATIVE_COMPOSER_CONTEXT__?.getSnapshot()?.handle));
    const normalized = await page.evaluate(data => {
      const state = window.__PI_NATIVE_COMPOSER_CONTEXT__.getSnapshot();
      return state.handle.replaceAttachedImage(0, state.imagesRef.current[0], { data, mimeType: "image/png", previewUrl: `data:image/png;base64,${data}` });
    }, images[0]);
    assert.equal(normalized, true);
    await page.waitForFunction(() => document.querySelector('button[data-pi-native-image-owner="true"] img')?.getAttribute('src')?.startsWith('data:image/png'));
    await attachment.click();
    const canvas = page.getByLabel("图片标注画布");
    await canvas.waitFor({ state: "visible" });
    await page.getByRole("button", { name: "✍️ 画笔" }).click();
    const box = await canvas.boundingBox(); assert.ok(box);
    await page.mouse.move(box.x + box.width * .2, box.y + box.height * .2);
    await page.mouse.down(); await page.mouse.move(box.x + box.width * .8, box.y + box.height * .8, { steps: 4 }); await page.mouse.up();
    await page.evaluate(replacement => {
      const original = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        if (this.getAttribute("aria-label") === "图片标注画布") {
          HTMLCanvasElement.prototype.toDataURL = original;
          const state = window.__PI_NATIVE_COMPOSER_CONTEXT__.getSnapshot();
          const current = state.imagesRef.current[0];
          window.__syntheticRaceAccepted = state.handle.replaceAttachedImage(0, current, { data: replacement, mimeType: "image/png", previewUrl: current.previewUrl });
        }
        return original.apply(this, args);
      };
    }, images[1]);
    await page.getByRole("button", { name: "保存 PNG" }).click();
    await page.getByText("保存失败，编辑仍保留，可重试或继续修改").waitFor();
    const result = await page.evaluate(() => ({ accepted: window.__syntheticRaceAccepted, data: window.__PI_NATIVE_COMPOSER_CONTEXT__.getSnapshot().imagesRef.current[0].data }));
    assert.equal(result.accepted, true);
    assert.equal(result.data, images[1]);
  } finally { await browser.close(); }
});

test.after(async () => { await new Promise(resolve => server.close(resolve)); });
