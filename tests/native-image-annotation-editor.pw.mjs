import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const harness = await build({
  stdin: {
    resolveDir: repo,
    loader: "tsx",
    contents: [
      'import { useState } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import { NativeImageAnnotationEditor } from "./components/NativeImageAnnotationEditor";',
      "function Harness({ src }) {",
      "  const [mounted, setMounted] = useState(true);",
      "  const [exitRequest, setExitRequest] = useState(0);",
      '  window.__test.requestExit = () => { window.__test.pending = "close"; setExitRequest(value => value + 1); };',
      '  if (!mounted) return <div data-testid="editor-closed">closed</div>;',
      "  return (",
      '    <div id="parent-key-handler" onKeyDown={event => window.__test.parentKeys.push(event.key)}>',
      "      <NativeImageAnnotationEditor",
      "        src={src}",
      "        exitRequest={exitRequest}",
      "        onDirtyChange={value => { window.__test.dirty = value; }}",
      '        onContinue={() => { window.__test.continued++; window.__test.pending = null; }}',
      '        onCancel={() => { window.__test.cancelled++; setMounted(false); }}',
      "        onSave={async replacement => {",
      "          window.__test.saved.push(replacement);",
      "          if (!window.__test.saveOutcome) return false;",
      "          setMounted(false);",
      "          return true;",
      "        }}",
      "      />",
      "    </div>",
      "  );",
      "}",
      'const root = createRoot(document.getElementById("root"));',
      "window.__test = {",
      "  saved: [], cancelled: 0, continued: 0, dirty: null, saveOutcome: false,",
      "  pending: null, parentKeys: [], requestExit: null,",
      '  mount: src => root.render(<Harness key={src + ":" + Math.random()} src={src} />),',
      "};",
      "window.__test.mount(window.TEST_IMAGE_SRC);",
    ].join("\n"),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  target: "chrome111",
  jsx: "automatic",
});

async function openHarness(t, storage = null) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'></head><body><div id='root'></div></body></html>");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.addStyleTag({ content: "html,body,#root{width:100%;height:100%;margin:0;overflow:hidden}#root{position:relative;background:#111;color:white}button:focus-visible,canvas:focus-visible{outline:2px solid #60a5fa;outline-offset:2px}" });
  if (storage) {
    await page.evaluate(values => {
      for (const [key, value] of Object.entries(values)) window.localStorage.setItem(key, value);
    }, storage);
  }
  const source = await page.evaluate(() => {
    const image = document.createElement("canvas");
    image.width = 320;
    image.height = 240;
    const context = image.getContext("2d");
    context.fillStyle = "rgb(40, 110, 180)";
    context.fillRect(0, 0, image.width, image.height);
    return image.toDataURL("image/png");
  });
  await page.evaluate(imageSource => { window.TEST_IMAGE_SRC = imageSource; }, source);
  await page.addScriptTag({ content: harness.outputFiles[0].text });
  try {
    await page.waitForSelector('[aria-label="图片标注画布"]', { state: "visible", timeout: 5000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      mountedHarness: Boolean(window.__test),
      sourcePrefix: window.TEST_IMAGE_SRC?.slice(0, 32),
      bodyText: document.body.innerText,
      canvas: document.querySelector('canvas[aria-label="图片标注画布"]')?.outerHTML,
      rootHtml: document.getElementById("root")?.innerHTML.slice(0, 500),
    }));
    console.error("Editor test startup state:", JSON.stringify(state));
    console.error("Editor test page errors:", JSON.stringify(pageErrors));
    throw error;
  }
  await page.waitForFunction(() => window.__test?.dirty === false);
  return { page, source, pageErrors };
}

async function canvasLocator(page) {
  const canvas = page.locator('canvas[aria-label="图片标注画布"]');
  await canvas.waitFor({ state: "visible" });
  return canvas;
}

async function dragOnCanvas(page, canvas, start, end) {
  const box = await canvas.boundingBox();
  const size = await canvas.evaluate(element => ({ width: element.width, height: element.height }));
  const client = point => ({
    x: box.x + (point.x / size.width) * box.width,
    y: box.y + (point.y / size.height) * box.height,
  });
  const from = client(start);
  const to = client(end);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

async function readPixel(canvas, x, y) {
  return canvas.evaluate((element, point) => {
    const pixel = element.getContext("2d").getImageData(point.x, point.y, 1, 1).data;
    return Array.from(pixel);
  }, { x, y });
}

async function canvasSize(canvas) {
  return canvas.evaluate(element => [element.width, element.height]);
}

test("draw, undo, crop preview and history, clear-after-crop, and PNG save recovery", async t => {
  const { page, pageErrors } = await openHarness(t);
  const canvas = await canvasLocator(page);

  await page.getByRole("button", { name: "✍️ 画笔" }).click();
  await dragOnCanvas(page, canvas, { x: 20, y: 30 }, { x: 90, y: 30 });
  assert.deepEqual(await readPixel(canvas, 55, 30), [239, 68, 68, 255], "the pen stroke is rendered in the canvas");
  assert.equal(await page.evaluate(() => window.__test.dirty), true);

  await page.getByRole("button", { name: "▭ 矩形" }).click();
  await dragOnCanvas(page, canvas, { x: 70, y: 70 }, { x: 160, y: 150 });
  assert.deepEqual(await readPixel(canvas, 115, 70), [239, 68, 68, 255], "the rectangle outline is rendered");

  await page.getByRole("button", { name: "✂ 裁剪" }).click();
  await dragOnCanvas(page, canvas, { x: 5, y: 5 }, { x: 20, y: 20 });
  assert.equal(await page.getByRole("button", { name: "✓ 确认裁剪" }).isDisabled(), true, "crop areas smaller than 16 canvas pixels are rejected");
  await dragOnCanvas(page, canvas, { x: 20, y: 20 }, { x: 250, y: 180 });
  const selectedPixel = await readPixel(canvas, 100, 100);
  const outsidePixel = await readPixel(canvas, 280, 220);
  assert.deepEqual(selectedPixel, [40, 110, 180, 255], "crop selection preserves the original interior pixels");
  assert.notDeepEqual(outsidePixel.slice(0, 3), [40, 110, 180], "the outside of the crop selection is dimmed");

  await page.getByRole("button", { name: "✓ 确认裁剪" }).click();
  assert.deepEqual(await canvasSize(canvas), [230, 160], "confirmed crop updates canvas dimensions");
  await page.getByRole("button", { name: "↶ 撤销" }).click();
  assert.deepEqual(await canvasSize(canvas), [320, 240], "undoing crop restores original dimensions");
  await page.getByRole("button", { name: "↶ 撤销" }).click();
  assert.deepEqual(await readPixel(canvas, 115, 70), [40, 110, 180, 255], "undo after crop undo still removes the earlier rectangle");
  assert.deepEqual(await readPixel(canvas, 55, 30), [239, 68, 68, 255], "the earlier pen remains after rectangle undo");

  await page.getByRole("button", { name: "✂ 裁剪" }).click();
  await dragOnCanvas(page, canvas, { x: 20, y: 20 }, { x: 250, y: 180 });
  await page.getByRole("button", { name: "✓ 确认裁剪" }).click();
  assert.deepEqual(await canvasSize(canvas), [230, 160]);
  await page.getByRole("button", { name: "▭ 矩形" }).click();
  await dragOnCanvas(page, canvas, { x: 60, y: 60 }, { x: 150, y: 120 });
  await page.getByRole("button", { name: "清除" }).click();
  assert.deepEqual(await canvasSize(canvas), [230, 160], "clear removes marks but keeps the applied crop");
  assert.equal(await page.evaluate(() => window.__test.dirty), false);
  assert.equal(await page.getByRole("button", { name: "↶ 撤销" }).isDisabled(), true);

  await page.getByRole("button", { name: "✍️ 画笔" }).click();
  await dragOnCanvas(page, canvas, { x: 40, y: 80 }, { x: 100, y: 80 });
  await page.getByRole("button", { name: "保存 PNG" }).click();
  await page.waitForFunction(() => window.__test.saved.length === 1);
  await page.getByText("保存失败，编辑仍保留，可重试或继续修改").waitFor();
  assert.equal(await canvas.isVisible(), true, "a rejected save leaves the editor open");
  assert.equal(await page.evaluate(() => window.__test.dirty), true, "a rejected save keeps dirty state");
  const failedAttempt = await page.evaluate(() => window.__test.saved[0]);
  assert.equal(failedAttempt.mimeType, "image/png");
  assert.match(failedAttempt.previewUrl, /^data:image\/png;base64,/);

  await page.evaluate(() => { window.__test.saveOutcome = true; });
  await page.getByRole("button", { name: "保存 PNG" }).click();
  await page.getByTestId("editor-closed").waitFor();
  const savedDimensions = await page.evaluate(async () => {
    const saved = window.__test.saved[1];
    const image = new Image();
    image.src = saved.previewUrl;
    await image.decode();
    return { mimeType: saved.mimeType, width: image.naturalWidth, height: image.naturalHeight };
  });
  assert.deepEqual(savedDimensions, { mimeType: "image/png", width: 230, height: 160 });
  assert.deepEqual(pageErrors, []);
});

test("pointer capture cancellation, exit confirmation, keyboard routing, and image load failure", async t => {
  const { page, source, pageErrors } = await openHarness(t);
  const canvas = await canvasLocator(page);

  await canvas.evaluate(element => {
    element.addEventListener("pointerdown", event => {
      window.__test.downPointerId = event.pointerId;
    });
  });
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 35, box.y + 35);
  await page.mouse.down();
  await page.waitForFunction(() => Number.isInteger(window.__test.downPointerId), { timeout: 3000 });
  const pointerId = await page.evaluate(() => window.__test.downPointerId);
  assert.equal(await canvas.evaluate((element, id) => element.hasPointerCapture(id), pointerId), true);
  await page.mouse.move(box.x + 90, box.y + 90);
  await canvas.evaluate((element, id) => {
    element.dispatchEvent(new PointerEvent("pointercancel", {
      pointerId: id, pointerType: "mouse", isPrimary: true, bubbles: true, cancelable: true,
    }));
  }, pointerId);
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.__test.dirty), false, "a cancelled pointer draft is not committed");
  assert.deepEqual(await readPixel(canvas, 60, 60), [40, 110, 180, 255], "pointer cancel redraws the original pixels");

  await canvas.focus();
  await page.keyboard.press("ArrowRight");
  assert.ok(await page.evaluate(() => window.__test.parentKeys.includes("ArrowRight")), "normal gallery navigation reaches the parent");
  const imeEscapePrevented = await canvas.evaluate(element => {
    const event = new KeyboardEvent("keydown", {
      key: "Escape", keyCode: 229, isComposing: true, bubbles: true, cancelable: true,
    });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(imeEscapePrevented, false, "IME Escape is allowed to cancel composition without becoming editor cancellation");
  assert.equal(await page.evaluate(() => window.__test.cancelled), 0, "IME Escape does not exit the editor");
  assert.equal(await canvas.isVisible(), true);

  await page.getByRole("button", { name: "✍️ 画笔" }).click();
  await dragOnCanvas(page, canvas, { x: 35, y: 50 }, { x: 100, y: 50 });
  await page.evaluate(() => window.__test.requestExit());
  await page.getByRole("alertdialog").waitFor();
  const parentKeyCount = await page.evaluate(() => window.__test.parentKeys.length);
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => window.__test.parentKeys.length), parentKeyCount, "arrows do not navigate while confirmation is open");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.__test.continued), 1, "Escape in confirmation only resumes editing");
  assert.equal(await page.evaluate(() => window.__test.cancelled), 0);
  assert.equal(await page.evaluate(() => window.__test.pending), null, "continue clears the pending parent action");

  await page.getByRole("button", { name: "取消" }).click();
  await page.getByRole("alertdialog").waitFor();
  await page.getByRole("button", { name: "继续编辑" }).click();
  assert.equal(await page.evaluate(() => window.__test.continued), 2);
  await page.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "丢弃修改" }).click();
  await page.getByTestId("editor-closed").waitFor();
  assert.equal(await page.evaluate(() => window.__test.cancelled), 1);

  await page.evaluate(imageSource => window.__test.mount(imageSource), source);
  await page.locator('canvas[aria-label="图片标注画布"]').waitFor({ state: "visible" });
  await page.evaluate(() => window.__test.requestExit());
  await page.getByTestId("editor-closed").waitFor();
  assert.equal(await page.evaluate(() => window.__test.cancelled), 2, "a clean external exit closes without confirmation");

  await page.evaluate(() => window.__test.mount("data:image/png;base64,AA=="));
  await page.getByRole("alert").getByText("图片载入失败，原图未修改").waitFor();
  assert.equal(await page.getByRole("button", { name: "保存 PNG" }).isDisabled(), true);
  assert.equal(await page.locator('canvas[aria-label="图片标注画布"]').isVisible(), false);
  assert.deepEqual(pageErrors, []);
});

test("legacy tool preferences, wheel and two-finger width adjustment, and 50-step undo cap", async t => {
  const { page, pageErrors } = await openHarness(t, {
    "pi-enh-image-editor-tool": "pen",
    "pi-enh-image-editor-line-width": "13",
    "pi-enh-image-editor-tips-dismissed": "true",
  });
  const canvas = await canvasLocator(page);
  const stage = canvas.locator("xpath=..");

  assert.equal(await page.getByRole("button", { name: "✍️ 画笔" }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator('[aria-label="当前线宽"]').textContent(), "13px");
  assert.equal(await page.getByRole("note").count(), 0, "the saved dismissed-guide preference is restored");
  assert.equal(await page.getByRole("button", { name: "显示或隐藏快捷功能提示" }).getAttribute("aria-pressed"), "false");
  await page.getByRole("button", { name: "显示或隐藏快捷功能提示" }).click();
  await page.getByRole("note").waitFor();
  assert.equal(await page.evaluate(() => window.localStorage.getItem("pi-enh-image-editor-tips-dismissed")), null);

  await stage.dispatchEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
  assert.equal(await page.locator('[aria-label="当前线宽"]').textContent(), "15px", "the wheel increases the active visible width");
  assert.equal(await page.evaluate(() => window.localStorage.getItem("pi-enh-image-editor-line-width")), "15");
  await page.getByRole("button", { name: "▭ 矩形" }).click();
  assert.equal(await page.evaluate(() => window.localStorage.getItem("pi-enh-image-editor-tool")), "rect");

  await canvas.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    element.dispatchEvent(new PointerEvent("pointerdown", {
      clientX: bounds.left + 80, clientY: bounds.top + 100,
      pointerId: 77, pointerType: "touch", isPrimary: true, button: 0, bubbles: true, cancelable: true,
    }));
  });
  await stage.evaluate(element => {
    const first = new Touch({ identifier: 11, target: element, clientX: 120, clientY: 100 });
    const second = new Touch({ identifier: 12, target: element, clientX: 150, clientY: 120 });
    element.dispatchEvent(new TouchEvent("touchstart", { touches: [first, second], changedTouches: [first, second], bubbles: true, cancelable: true }));
    const movedFirst = new Touch({ identifier: 11, target: element, clientX: 120, clientY: 88 });
    const movedSecond = new Touch({ identifier: 12, target: element, clientX: 150, clientY: 108 });
    element.dispatchEvent(new TouchEvent("touchmove", { touches: [movedFirst, movedSecond], changedTouches: [movedFirst, movedSecond], bubbles: true, cancelable: true }));
    element.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [movedFirst, movedSecond], bubbles: true, cancelable: true }));
  });
  await canvas.evaluate(element => {
    element.dispatchEvent(new PointerEvent("pointerup", {
      pointerId: 77, pointerType: "touch", isPrimary: true, button: 0, bubbles: true, cancelable: true,
    }));
  });
  assert.equal(await page.locator('[aria-label="当前线宽"]').textContent(), "17px", "two-finger movement changes visible width");
  assert.equal(await page.evaluate(() => window.localStorage.getItem("pi-enh-image-editor-line-width")), "17");
  assert.equal(await page.evaluate(() => window.__test.dirty), false, "a two-finger gesture interrupts an uncommitted single-finger draft");
  assert.deepEqual(await readPixel(canvas, 80, 100), [40, 110, 180, 255]);

  await page.waitForTimeout(350);
  await page.getByRole("button", { name: "✍️ 画笔" }).click();
  await canvas.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const size = { width: element.width, height: element.height };
    const toClient = (x, y) => ({
      clientX: bounds.left + (x / size.width) * bounds.width,
      clientY: bounds.top + (y / size.height) * bounds.height,
    });
    for (let index = 0; index < 51; index++) {
      const x = 20 + (index % 10) * 27;
      const y = 20 + Math.floor(index / 10) * 35;
      const start = toClient(x, y);
      const end = toClient(x + 2, y + 2);
      element.dispatchEvent(new PointerEvent("pointerdown", {
        ...start, pointerId: index + 100, pointerType: "mouse", isPrimary: true, button: 0, bubbles: true, cancelable: true,
      }));
      element.dispatchEvent(new PointerEvent("pointermove", {
        ...end, pointerId: index + 100, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true,
      }));
      element.dispatchEvent(new PointerEvent("pointerup", {
        ...end, pointerId: index + 100, pointerType: "mouse", isPrimary: true, button: 0, bubbles: true, cancelable: true,
      }));
    }
  });
  assert.equal(await page.evaluate(() => window.__test.dirty), true);
  for (let index = 0; index < 50; index++) {
    await page.getByRole("button", { name: "↶ 撤销" }).click();
  }
  assert.equal(await page.evaluate(() => window.__test.dirty), false, "history is capped at the most recent 50 actions");
  const finalMarkPixel = await readPixel(canvas, 20, 195);
  assert.deepEqual(finalMarkPixel, [40, 110, 180, 255], "undoing the 50 retained marks removes their rendered pixels");
  assert.deepEqual(pageErrors, []);
});
