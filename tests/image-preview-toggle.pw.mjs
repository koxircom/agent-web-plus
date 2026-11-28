import assert from "node:assert/strict";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const outputRoot = path.join(root, ".image-preview-toggle-bundle");
const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined;
const buildResult = await build({
  entryPoints: [path.join(root, "tests/image-preview-toggle.fixture.tsx")],
  bundle: true,
  splitting: true,
  write: false,
  format: "esm",
  platform: "browser",
  outdir: outputRoot,
  entryNames: "bundle",
  chunkNames: "chunks/[name]-[hash]",
  alias: { "@": root, "server-only": "next/dist/compiled/server-only/empty.js" },
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
});
const outputFiles = new Map(buildResult.outputFiles.map((file) => [
  `/${path.relative(outputRoot, file.path).split(path.sep).join("/")}`,
  file.contents,
]));
const dialogChunkPath = [...outputFiles.keys()].find((file) => /ImagePreviewDialog-[^/]+\.js$/.test(file));
assert.ok(dialogChunkPath, "esbuild must keep the native dialog lazy in a separate browser chunk");

let delayDialogChunk = false;
let heldDialogResponse = null;
let dialogChunkRequestWaiter = null;
const server = createServer((request, response) => {
  const requestUrl = new URL(request.url, "http://127.0.0.1");
  if (requestUrl.pathname === "/") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>`);
    return;
  }
  if (requestUrl.pathname === dialogChunkPath && delayDialogChunk) {
    heldDialogResponse = response;
    dialogChunkRequestWaiter?.();
    dialogChunkRequestWaiter = null;
    return;
  }
  const body = outputFiles.get(requestUrl.pathname);
  if (!body) {
    response.statusCode = 404;
    response.end("Not found");
    return;
  }
  response.setHeader("Content-Type", requestUrl.pathname.endsWith('.css') ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8");
  response.end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

function waitForDialogChunkRequest() {
  if (heldDialogResponse) return Promise.resolve();
  return new Promise((resolve) => { dialogChunkRequestWaiter = resolve; });
}

function releaseDialogChunk() {
  if (!heldDialogResponse) throw new Error("The native preview chunk was not held");
  heldDialogResponse.setHeader("Content-Type", "text/javascript; charset=utf-8");
  heldDialogResponse.end(outputFiles.get(dialogChunkPath));
  heldDialogResponse = null;
}

async function launchPage(context, url) {
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.__IMAGE_PREVIEW_FIXTURE__));
  return { page, pageErrors, consoleErrors };
}

test("composer image zoom setting routes native owners while ordinary previews and async teardown stay safe", async () => {
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: chromiumExecutable,
      args: ["--no-sandbox"],
    });
    const context = await browser.newContext({ viewport: { width: 900, height: 700 }, locale: "zh-CN" });
    const { page, pageErrors, consoleErrors } = await launchPage(context, `http://127.0.0.1:${server.address().port}/`);
    const composer = page.locator("button.composer-image-preview-trigger");
    const ordinary = page.locator("button.ordinary-image-preview-trigger");

    await composer.waitFor();
    assert.equal(await composer.getAttribute("data-pi-native-image-zoom-enabled"), "true");
    assert.equal(await ordinary.getAttribute("data-pi-native-image-zoom-enabled"), null);

    // A preference event may lag behind the write. The click must use the live helper.
    delayDialogChunk = true;
    await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.setEnabled(false));
    const requestedDialogChunk = waitForDialogChunkRequest();
    await composer.click();
    await requestedDialogChunk;
    await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.unmount());
    releaseDialogChunk();
    delayDialogChunk = false;
    await page.waitForTimeout(50);
    assert.equal(await page.locator("dialog.image-preview-dialog[open]").count(), 0, "unmount during lazy fallback loading must not open a stale dialog");

    await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.mount());
    await page.waitForFunction(() => Boolean(document.querySelector("button.composer-image-preview-trigger")));
    assert.equal(await composer.getAttribute("data-pi-native-image-zoom-enabled"), null);

    const pluginReadsBefore = await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.getPluginReads());
    await composer.click();
    await page.locator("dialog.image-preview-dialog[open]").waitFor();
    assert.equal(await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.getPluginReads()) > pluginReadsBefore, true, "disabled clicks must re-read the enhancement setting");
    assert.equal(await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.getOptionalLoads().includes("image-editor")), false, "disabled clicks must not preload the editor");
    assert.equal(await page.evaluate(() => window.__IMAGE_PREVIEW_OPEN_CALLS__.length), 0, "disabled clicks must not enter the enhanced editor");
    assert.equal(await page.locator("dialog.image-preview-dialog[open] img.image-preview-image").getAttribute("alt"), "合成附件");
    await page.getByRole("button", { name: "关闭", exact: true }).click();

    // Turning the setting on through storage updates the native hover marker.
    await page.evaluate(() => {
      window.__IMAGE_PREVIEW_FIXTURE__.setEnabled(true);
      window.dispatchEvent(new StorageEvent("storage", { key: "pi-enh-plugin-composer-image-zoom", newValue: "true" }));
    });
    await page.waitForFunction(() => document.querySelector("button.composer-image-preview-trigger")?.getAttribute("data-pi-native-image-zoom-enabled") === "true");
    await composer.click();
    const dialog = page.getByRole("dialog", { name: "图片预览" });
    await dialog.waitFor({ timeout: 5000 }).catch(async error => {
      throw new Error(`${error.message}; errors=${JSON.stringify(pageErrors)}; console=${JSON.stringify(consoleErrors)}; body=${(await page.locator('body').innerText()).slice(0, 300)}`);
    });
    assert.equal(await page.evaluate(() => window.__IMAGE_PREVIEW_OPEN_CALLS__.length), 0, "native editor must not call the legacy DOM editor");
    const draw = async () => {
      await page.getByRole("button", { name: "✍️ 画笔" }).click();
      const canvas = page.getByLabel("图片标注画布");
      const bounds = await canvas.boundingBox();
      assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
      await page.mouse.move(bounds.x + bounds.width * .2, bounds.y + bounds.height * .2);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width * .8, bounds.y + bounds.height * .8, { steps: 4 });
      await page.mouse.up();
    };
    await draw();
    await page.getByRole("button", { name: "保存 PNG" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.notEqual(await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.getAttachedImageData()), "fixture-original", "save must commit the edited PNG through the attachment callback");
    await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.resetAttachment());
    await composer.click();
    await dialog.waitFor();
    await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.makeAttachmentStale());
    await draw();
    await page.getByRole("button", { name: "保存 PNG" }).click();
    await page.getByText("保存失败，编辑仍保留，可重试或继续修改").waitFor();
    assert.equal(await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.getAttachedImageData()), "newer-attached-image");
    await page.evaluate(() => {
      window.__IMAGE_PREVIEW_FIXTURE__.setEnabled(false);
      window.dispatchEvent(new CustomEvent("pi:composer-image-zoom-preferences-change"));
    });
    await page.getByRole("button", { name: "继续编辑" }).click();
    assert.equal(await dialog.count(), 1, "disabling during edits must not silently discard them");
    await page.evaluate(() => {
      window.__IMAGE_PREVIEW_FIXTURE__.setEnabled(true);
      window.dispatchEvent(new CustomEvent("pi:composer-image-zoom-preferences-change"));
    });
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByRole("button", { name: "丢弃修改" }).click();
    await dialog.waitFor({ state: "detached" });

    // Non-native previews always use the read-only React dialog, independent of the setting.
    const opensBeforeOrdinary = await page.evaluate(() => window.__IMAGE_PREVIEW_OPEN_CALLS__.length);
    await ordinary.click();
    await page.locator("dialog.image-preview-dialog[open]").waitFor();
    assert.equal(await page.evaluate(() => window.__IMAGE_PREVIEW_OPEN_CALLS__.length), opensBeforeOrdinary);
    assert.equal(await ordinary.getAttribute("data-pi-native-image-zoom-enabled"), null);
    await page.getByRole("button", { name: "关闭", exact: true }).click();

    // Disable without notifying React: the marker can await the event, but the click cannot.
    await page.evaluate(() => window.__IMAGE_PREVIEW_FIXTURE__.setEnabled(false));
    await composer.click();
    await page.locator("dialog.image-preview-dialog[open]").waitFor();
    assert.equal(await page.evaluate(() => window.__IMAGE_PREVIEW_OPEN_CALLS__.length), opensBeforeOrdinary);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("pi:composer-image-zoom-preferences-change")));
    await page.waitForFunction(() => !document.querySelector("button.composer-image-preview-trigger")?.hasAttribute("data-pi-native-image-zoom-enabled"));

    // Re-enable via the same-page preferences event and verify the editor path returns.
    await page.evaluate(() => {
      window.__IMAGE_PREVIEW_FIXTURE__.setEnabled(true);
      window.dispatchEvent(new CustomEvent("pi:composer-image-zoom-preferences-change", { detail: { enabled: true } }));
    });
    await page.waitForFunction(() => document.querySelector("button.composer-image-preview-trigger")?.getAttribute("data-pi-native-image-zoom-enabled") === "true");
    await composer.click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor();
    assert.equal(await page.evaluate(() => window.__IMAGE_PREVIEW_OPEN_CALLS__.length), opensBeforeOrdinary);
    await page.evaluate(() => {
      window.__IMAGE_PREVIEW_FIXTURE__.setEnabled(false);
      window.dispatchEvent(new CustomEvent("pi:composer-image-zoom-preferences-change"));
    });
    await page.getByRole("dialog", { name: "图片预览" }).waitFor({ state: "detached" });

    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
    await context.close();
  } finally {
    await browser?.close();
  }
});

test("native composer editor stays usable at phone, tablet and desktop widths", async () => {
  const browser = await chromium.launch({ headless: true, executablePath: chromiumExecutable, args: ["--no-sandbox"] });
  try {
    for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 900 }]) {
      const context = await browser.newContext({ viewport, locale: "zh-CN", hasTouch: viewport.width === 390 });
      const { page, pageErrors, consoleErrors } = await launchPage(context, `http://127.0.0.1:${server.address().port}/`);
      await page.locator("button.composer-image-preview-trigger").click();
      const canvas = page.getByLabel("图片标注画布");
      await canvas.waitFor({ state: "visible" });
      if (process.env.AWP_EDITOR_SCREENSHOT_DIR) {
        await page.screenshot({ path: path.join(process.env.AWP_EDITOR_SCREENSHOT_DIR, `native-composer-editor-${viewport.width}.png`) });
      }
      const measurements = await page.evaluate(() => {
        const canvas = document.querySelector('canvas[aria-label="图片标注画布"]').getBoundingClientRect();
        const save = [...document.querySelectorAll('button')].find(button => button.textContent === '保存 PNG').getBoundingClientRect();
        return { canvas: { left: canvas.left, right: canvas.right, top: canvas.top, bottom: canvas.bottom },
          save: { left: save.left, right: save.right, top: save.top, bottom: save.bottom },
          scrollWidth: document.documentElement.scrollWidth, width: innerWidth, height: innerHeight };
      });
      assert.ok(measurements.canvas.left >= 0 && measurements.canvas.right <= viewport.width, `canvas horizontal bounds at ${viewport.width}`);
      assert.ok(measurements.canvas.bottom <= viewport.height && measurements.canvas.top >= 0, `canvas vertical bounds at ${viewport.width}`);
      assert.ok(measurements.save.left >= 0 && measurements.save.right <= viewport.width && measurements.save.bottom <= viewport.height, `save control bounds at ${viewport.width}`);
      assert.ok(measurements.scrollWidth <= measurements.width, `no document overflow at ${viewport.width}`);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
      await context.close();
    }
  } finally { await browser.close(); }
});

test.after(async () => {
  if (heldDialogResponse) {
    try { releaseDialogChunk(); } catch {}
  }
  await new Promise((resolve) => server.close(resolve));
});

