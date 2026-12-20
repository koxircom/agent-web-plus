import assert from "node:assert/strict";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const outputRoot = path.join(root, ".file-viewer-image-preview-bundle");
const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined;
const buildResult = await build({
  entryPoints: [path.join(root, "tests/file-viewer-image-preview.fixture.tsx")],
  bundle: true,
  splitting: true,
  write: false,
  format: "esm",
  platform: "browser",
  outdir: outputRoot,
  entryNames: "bundle",
  chunkNames: "chunks/[name]-[hash]",
  loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
  alias: { "@": root, "server-only": "next/dist/compiled/server-only/empty.js" },
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
});
const outputFiles = new Map(buildResult.outputFiles.map((file) => [
  `/${path.relative(outputRoot, file.path).split(path.sep).join("/")}`,
  file.contents,
]));
const bundleCss = buildResult.outputFiles.filter(file => file.path.endsWith(".css")).map(file => file.text).join("\n");

const server = createServer((request, response) => {
  const pathname = new URL(request.url, "http://127.0.0.1").pathname;
  if (pathname === "/") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}${bundleCss}</style></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>`);
    return;
  }
  const body = outputFiles.get(pathname);
  if (!body) {
    response.statusCode = 404;
    response.end("Not found");
    return;
  }
  response.setHeader("Content-Type", "text/javascript; charset=utf-8");
  response.end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

test("FileViewer owns file-image preview and preserves the image-dblclick setting contract", async () => {
  let browser;
  try {
    browser = await chromium.launch({ headless: true, executablePath: chromiumExecutable, args: ["--no-sandbox"] });
    const context = await browser.newContext({ viewport: { width: 900, height: 700 }, locale: "zh-CN" });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.route("**/api/files/**", (route) => {
      const requestUrl = route.request().url();
      const isTiny = requestUrl.includes("tiny.png");
      const isBroken = requestUrl.includes("broken.png");
      if (isBroken) return route.fulfill({ status: 404, body: "synthetic missing file" });
      const [width, height] = isTiny ? [1, 1]
        : requestUrl.includes("landscape.png") ? [2048, 1152]
          : requestUrl.includes("wide.png") ? [2400, 300]
            : requestUrl.includes("tall.png") ? [300, 2400]
              : [64, 64];
      return route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#3678a8"/></svg>`,
      });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => Boolean(window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__));

    const trigger = page.locator('#file-panel button[data-pi-native-file-image-preview="true"]');
    const image = trigger.locator("img");
    await image.waitFor();
    await page.waitForFunction(() => document.querySelector("#file-panel img")?.naturalWidth === 64);
    assert.equal(await image.getAttribute("class"), "pi-enh-dblclick-zoomable");
    assert.equal(await trigger.getAttribute("tabindex"), "0");
    assert.equal(await image.getAttribute("title"), "点击全屏预览");

    const readsBeforeKeyboard = await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.reads());
    await trigger.focus();
    await trigger.press("Enter");
    const gallery = page.getByRole("dialog", { name: "图片预览" });
    await gallery.waitFor({ state: "visible" });
    assert.equal(await gallery.locator("img").count(), 1, "the active file tab contributes one gallery item");
    assert.equal(await gallery.locator("img").getAttribute("alt"), "/workspace/first.png");
    assert.equal(await gallery.getByRole("button", { name: /添加到.*对话/ }).count(), 0);
    assert.equal((await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.calls())).length, 0, "the native gallery must not invoke the legacy DOM viewer");
    assert.ok(await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.reads()) > readsBeforeKeyboard,
      "activation re-reads the current plugin setting");

    await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.setEnabled(false));
    await page.waitForFunction(() => document.querySelector('#file-panel button[data-pi-native-file-image-preview="true"]')?.getAttribute("aria-disabled") === "true");
    await gallery.waitFor({ state: "detached" });
    assert.equal(await image.getAttribute("class"), null);
    assert.equal(await image.getAttribute("title"), null);
    assert.equal(await image.evaluate((node) => node.isConnected && node.naturalWidth === 64), true, "the inline image remains visible when the feature is off");
    const readsBeforeDisabledClick = await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.reads());
    await page.evaluate(() => document.querySelector('#file-panel button[data-pi-native-file-image-preview="true"]')?.click());
    assert.equal(await gallery.count(), 0, "a disabled feature leaves the inline file image unresponsive");
    assert.ok(await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.reads()) > readsBeforeDisabledClick);

    await page.evaluate(() => {
      window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.setEnabled(true, false);
      window.dispatchEvent(new StorageEvent("storage", { key: "pi-enh-plugin-image-dblclick-preview", newValue: "true" }));
    });
    await page.waitForFunction(() => document.querySelector('#file-panel img')?.classList.contains("pi-enh-dblclick-zoomable"));
    await trigger.click();
    await gallery.waitFor({ state: "visible" });

    await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.setFile("/workspace/second.png", "session-two"));
    await page.waitForFunction(() => {
      const img = document.querySelector("#file-panel img");
      return img?.alt === "/workspace/second.png" && img.naturalWidth === 64;
    });
    await gallery.waitFor({ state: "detached" });
    const secondFileSource = await image.getAttribute("src");
    assert.match(secondFileSource, /sessionId=session-two/);
    await trigger.click();
    await gallery.waitFor({ state: "visible" });
    assert.match(await gallery.locator("img").getAttribute("src"), /sessionId=session-two/);
    assert.equal(await gallery.locator("img").getAttribute("alt"), "/workspace/second.png");
    await page.keyboard.press("Escape");
    await gallery.waitFor({ state: "detached" });

    for (const engine of ["pi", "codex"]) {
      await page.evaluate(value => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.setEngine(value), engine);
      await page.waitForFunction(value => {
        const img = document.querySelector("#file-panel img");
        return img?.naturalWidth === 64 && new URL(img.src).searchParams.get("engine") === value;
      }, engine);
      for (const width of [390, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await trigger.click();
        await gallery.waitFor({ state: "visible" });
        const galleryImageUrl = new URL(await gallery.locator("img").getAttribute("src"), page.url());
        assert.equal(galleryImageUrl.searchParams.get("engine"), engine);
        assert.equal(galleryImageUrl.searchParams.get("sessionId"), "session-two");
        assert.equal(galleryImageUrl.searchParams.get("connectionId"), engine === "codex" ? "cc-fixture" : null);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${engine}/${width} must not overflow horizontally`);
        await page.keyboard.press("Escape");
        await gallery.waitFor({ state: "detached" });
      }
    }

    const assertImageFitsStage = async (fileName, expectedWidth, expectedHeight) => {
      await page.evaluate(({ fileName }) => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.setFile(`/workspace/${fileName}`, "session-two"), { fileName });
      await page.waitForFunction(([fileName, expectedWidth, expectedHeight]) => {
        const img = document.querySelector("#file-panel img");
        return img?.alt === `/workspace/${fileName}` && img.naturalWidth === expectedWidth && img.naturalHeight === expectedHeight;
      }, [fileName, expectedWidth, expectedHeight]);
      const layout = await page.evaluate(() => {
        const img = document.querySelector("#file-panel img");
        const button = img?.closest("button");
        const stage = document.querySelector("[data-pi-native-file-image-stage='true']");
        if (!img || !button || !stage) return null;
        const imageRect = img.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const style = getComputedStyle(stage);
        const horizontalPadding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        const verticalPadding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        return {
          imageWidth: imageRect.width,
          imageHeight: imageRect.height,
          buttonWidth: buttonRect.width,
          buttonHeight: buttonRect.height,
          contentWidth: stage.clientWidth - horizontalPadding,
          contentHeight: stage.clientHeight - verticalPadding,
          clientWidth: stage.clientWidth,
          clientHeight: stage.clientHeight,
          scrollWidth: stage.scrollWidth,
          scrollHeight: stage.scrollHeight,
        };
      });
      assert.ok(layout, `${fileName} should render inside the file image stage`);
      assert.ok(layout.imageWidth > 0 && layout.imageHeight > 0, `${fileName} should have visible dimensions`);
      assert.ok(layout.imageWidth <= layout.contentWidth + 1, `${fileName} should fit stage width`);
      assert.ok(layout.imageHeight <= layout.contentHeight + 1, `${fileName} should fit stage height`);
      assert.ok(Math.abs(layout.imageWidth - layout.buttonWidth) < 1, `${fileName} trigger should not widen the image`);
      assert.ok(Math.abs(layout.imageHeight - layout.buttonHeight) < 1, `${fileName} trigger should not heighten the image`);
      assert.ok(layout.scrollWidth <= layout.clientWidth + 1, `${fileName} should not add horizontal overflow`);
      assert.ok(layout.scrollHeight <= layout.clientHeight + 1, `${fileName} should not add vertical overflow`);
    };
    await assertImageFitsStage("landscape.png", 2048, 1152);
    await assertImageFitsStage("wide.png", 2400, 300);
    await assertImageFitsStage("tall.png", 300, 2400);

    await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.setFile("/workspace/tiny.png", "session-two"));
    await page.waitForFunction(() => {
      const img = document.querySelector("#file-panel img");
      return img?.alt === "/workspace/tiny.png" && img.naturalWidth === 1;
    });
    assert.equal(await trigger.getAttribute("tabindex"), "-1");
    assert.equal(await image.getAttribute("class"), null);
    await page.evaluate(() => document.querySelector('#file-panel button[data-pi-native-file-image-preview="true"]')?.click());
    assert.equal(await gallery.count(), 0, "small images remain excluded by the prior eligibility threshold");
    assert.equal((await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.calls())).length, 0);

    await page.evaluate(() => window.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__.setFile("/workspace/broken.png", "session-two"));
    await page.waitForFunction(() => document.querySelector("#file-panel")?.textContent?.includes("Failed to load image"));
    assert.equal(await page.locator('#file-panel button[data-pi-native-file-image-preview="true"]').count(), 0);
    assert.deepEqual(pageErrors, []);
    await context.close();
  } finally {
    await browser?.close();
  }
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});
