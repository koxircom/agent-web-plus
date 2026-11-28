import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const outputRoot = "/home/koxir/Work/tmp";
const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  || undefined;
const fixture = await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: [
      'import { useRef, useState } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import { NativeReadonlyImageGallery } from "./components/NativeReadonlyImageGallery";',
      "function Harness() {",
      "  const [open, setOpen] = useState(false);",
      "  const triggerRef = useRef(null);",
      '  window.__galleryFixture__.open = () => setOpen(true);',
      '  window.__galleryFixture__.unmountGallery = () => setOpen(false);',
      "  return (",
      '    <><button id="gallery-trigger" ref={triggerRef} onClick={() => setOpen(true)}>打开图库</button>',
      "      {open && <NativeReadonlyImageGallery",
      "        items={window.__galleryFixture__.items}",
      "        initialIndex={0}",
      "        triggerRef={triggerRef}",
      "        onClose={() => { window.__galleryFixture__.closeCount++; setOpen(false); }}",
      "        onAddToConversation={async (item, signal) => {",
      "          const state = window.__galleryFixture__; state.addCalls.push(item); state.lastSignal = signal;",
      '          if (state.addMode === "false") return false;',
      '          if (state.addMode === "reject") throw new Error("合成读取错误");',
      '          if (state.addMode === "pending") return await new Promise(resolve => { state.resolvePending = resolve; });',
      "          return true;",
      "        }}",
      "      />}</>",
      "  );",
      "}",
      'const root = createRoot(document.getElementById("root"));',
      'window.__galleryFixture__ = { items: window.TEST_ITEMS, closeCount: 0, addCalls: [], addMode: "success", lastSignal: null, resolvePending: null, open: null, unmountGallery: null };',
      "root.render(<Harness />);",
      'window.__galleryFixture__.unmountRoot = () => root.unmount();',
    ].join("\n"),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  target: "chrome111",
  jsx: "automatic",
  outdir: path.join(root, ".native-readonly-gallery-bundle"),
  entryNames: "bundle",
});

const outputFiles = new Map(fixture.outputFiles.map(file => [
  `/${path.relative(path.join(root, ".native-readonly-gallery-bundle"), file.path).split(path.sep).join("/")}`,
  file.contents,
]));
const scriptPath = [...outputFiles.keys()].find(file => file.endsWith(".js"));
const stylePath = [...outputFiles.keys()].find(file => file.endsWith(".css"));
assert.ok(scriptPath, "esbuild must produce the real React gallery fixture");
assert.ok(stylePath, "esbuild must include the gallery CSS module");

const svgOne = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#286eb4"/></svg>');
const svgTwo = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320"><rect width="240" height="320" fill="#ca5a36"/></svg>');
const items = [
  { src: "/first.svg", alt: "frame one" },
  { src: "/second.svg", alt: "frame two" },
];

const server = createServer((request, response) => {
  const requestUrl = new URL(request.url, "http://127.0.0.1");
  if (requestUrl.pathname === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${stylePath}"></head><body><div id="root"></div><script>window.TEST_ITEMS=${JSON.stringify(items).replaceAll("<", "\\u003c")};</script><script src="${scriptPath}"></script></body></html>`);
    return;
  }
  const body = outputFiles.get(requestUrl.pathname);
  if (body) {
    response.writeHead(200, { "content-type": requestUrl.pathname.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8" });
    response.end(body);
    return;
  }
  if (requestUrl.pathname === "/first.svg" || requestUrl.pathname === "/second.svg") {
    response.writeHead(200, { "content-type": "image/svg+xml", "content-length": (requestUrl.pathname === "/first.svg" ? svgOne : svgTwo).length });
    response.end(requestUrl.pathname === "/first.svg" ? svgOne : svgTwo);
    return;
  }
  response.writeHead(404);
  response.end("Not found");
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

async function launchPage(browser, viewport) {
  const context = await browser.newContext({ viewport, locale: "zh-CN", hasTouch: viewport.width <= 768, acceptDownloads: true });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.getByRole("button", { name: "打开图库" }).click();
  await page.getByRole("dialog", { name: "图片预览" }).waitFor();
  await page.getByTestId("readonly-gallery-image").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector('[data-testid="readonly-gallery-image"]')?.complete && document.querySelector('[data-testid="readonly-gallery-image"]')?.naturalWidth > 0);
  return { context, page, pageErrors, consoleErrors };
}

async function waitForAdding(page) {
  await page.waitForFunction(() => {
    const button = document.querySelector('button[aria-label="添加到对话"]');
    return button?.disabled && button.textContent?.includes("添加中…");
  });
  const state = await page.locator('button[aria-label="添加到对话"]').evaluate(button => ({
    text: button.textContent,
    rect: button.getBoundingClientRect().toJSON(),
  }));
  assert.match(state.text, /添加中…/);
  assert.ok(state.rect.width > 0 && state.rect.height > 0, `adding state remains visible: ${JSON.stringify(state)}`);
}

test("native gallery zooms, pans, navigates within bounds, downloads explicit content and fits target widths", async () => {
  await mkdir(outputRoot, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: chromiumExecutable, args: ["--no-sandbox"] });
  try {
    for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 900 }]) {
      const { context, page, pageErrors, consoleErrors } = await launchPage(browser, viewport);
      const dialog = page.getByRole("dialog", { name: "图片预览" });
      const previous = page.getByRole("button", { name: "上一张图片" });
      const next = page.getByRole("button", { name: "下一张图片" });
      const image = page.getByTestId("readonly-gallery-image");
      assert.equal(await image.getAttribute("alt"), "frame one");
      assert.equal(await previous.isDisabled(), true, "the first item cannot navigate backward");
      assert.equal(await next.isDisabled(), false);

      let bounds = await page.evaluate(() => {
        const dialog = document.querySelector("dialog").getBoundingClientRect();
        const toolbar = document.querySelector('[aria-label="图片操作"]').getBoundingClientRect();
        return { dialog: { left: dialog.left, right: dialog.right, top: dialog.top, bottom: dialog.bottom }, toolbar: { left: toolbar.left, right: toolbar.right, bottom: toolbar.bottom }, scrollWidth: document.documentElement.scrollWidth, width: innerWidth, height: innerHeight };
      });
      assert.ok(bounds.dialog.left >= 0 && bounds.dialog.right <= viewport.width, `dialog fits at ${viewport.width}`);
      assert.ok(bounds.dialog.top >= 0 && bounds.dialog.bottom <= viewport.height, `dialog fits vertically at ${viewport.width}`);
      assert.ok(bounds.toolbar.left >= 0 && bounds.toolbar.right <= viewport.width && bounds.toolbar.bottom <= viewport.height, `toolbar fits at ${viewport.width}`);
      assert.ok(bounds.scrollWidth <= bounds.width, `no document overflow at ${viewport.width}`);

      await page.getByRole("button", { name: "放大 (+)" }).click();
      const zoomStatus = page.getByRole("button", { name: "重置缩放 (0)" });
      const zoomText = await zoomStatus.evaluate(element => ({ innerText: element.innerText, textContent: element.textContent, html: element.outerHTML }));
      assert.equal(zoomText.textContent?.trim(), "120%", `zoom status must expose the current scale: ${JSON.stringify(zoomText)}`);
      const beforePan = await image.getAttribute("style");
      const box = await image.boundingBox();
      assert.ok(box);
      const unsupportedPointerBehavior = await page.evaluate(() => {
        const image = document.querySelector('[data-testid="readonly-gallery-image"]');
        const rect = image.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        image.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 81, pointerType: "mouse", isPrimary: true, button: 2, buttons: 2, clientX: x, clientY: y }));
        image.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 81, pointerType: "mouse", isPrimary: true, button: 2, buttons: 2, clientX: x + 40, clientY: y + 20 }));
        image.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 81, pointerType: "mouse", isPrimary: true, button: 2, buttons: 0, clientX: x + 40, clientY: y + 20 }));
        image.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 82, pointerType: "mouse", isPrimary: false, button: 0, buttons: 1, clientX: x, clientY: y }));
        image.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 82, pointerType: "mouse", isPrimary: false, button: 0, buttons: 1, clientX: x + 40, clientY: y + 20 }));
        image.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 82, pointerType: "mouse", isPrimary: false, button: 0, buttons: 0, clientX: x + 40, clientY: y + 20 }));
        const contextMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y });
        image.dispatchEvent(contextMenu);
        return !contextMenu.defaultPrevented;
      });
      assert.equal(unsupportedPointerBehavior, true, "right-click retains browser context menu behavior");
      assert.equal(await image.getAttribute("style"), beforePan, "right and non-primary mouse pointers do not start a drag");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 54, box.y + box.height / 2 + 28, { steps: 4 });
      await page.mouse.up();
      const afterPan = await image.getAttribute("style");
      assert.notEqual(afterPan, beforePan, "dragging the zoomed image updates its pan transform");

      await page.keyboard.press("0");
      assert.equal(await page.getByRole("button", { name: "重置缩放 (0)" }).textContent(), "100%");
      for (let step = 0; step < 3; step++) await page.getByRole("button", { name: "缩小 (-)" }).click();
      assert.equal(await page.getByRole("button", { name: "重置缩放 (0)" }).textContent(), "40%", "legacy zoom-out bound is preserved");
      assert.equal(await page.getByRole("button", { name: "缩小 (-)" }).isDisabled(), true);
      await page.getByRole("button", { name: "放大 (+)" }).click();
      assert.equal(await page.getByRole("button", { name: "重置缩放 (0)" }).textContent(), "60%", "scales below one remain below one until explicit reset");
      await page.getByRole("button", { name: "重置缩放 (0)" }).click();
      await image.dblclick({ position: { x: Math.max(5, Math.floor(box.width / 2)), y: Math.max(5, Math.floor(box.height / 2)) } });
      assert.equal(await page.getByRole("button", { name: "重置缩放 (0)" }).textContent(), "200%");
      await page.evaluate(() => {
        window.__wheelEvents = [];
        document.addEventListener("wheel", event => window.__wheelEvents.push({ target: event.target.tagName, deltaY: event.deltaY }), true);
      });
      const wheelBox = await page.getByTestId("readonly-gallery-stage").boundingBox();
      await page.mouse.move(wheelBox.x + wheelBox.width / 2, wheelBox.y + wheelBox.height / 2);
      const wheelArrived = page.waitForFunction(() => window.__wheelEvents.length > 0, { timeout: 3000 });
      await page.mouse.wheel(0, 100);
      await wheelArrived;
      const wheelState = await page.evaluate(() => ({ events: window.__wheelEvents, status: document.querySelector('[aria-label="重置缩放 (0)"]')?.textContent }));
      assert.equal(wheelState.status, "185%", `wheel at the preview stage zooms around the pointer: ${JSON.stringify(wheelState)}`);
      await page.getByRole("button", { name: "重置缩放 (0)" }).click();

      await next.click();
      await page.waitForFunction(() => document.querySelector('[data-testid="readonly-gallery-image"]')?.getAttribute("alt") === "frame two");
      assert.equal(await page.getByRole("button", { name: "重置缩放 (0)" }).textContent(), "100%", "navigation resets zoom and pan");
      assert.equal(await next.isDisabled(), true, "the last item cannot navigate forward");
      await page.keyboard.press("ArrowRight");
      assert.equal(await image.getAttribute("alt"), "frame two", "keyboard navigation also respects the last-item boundary");
      await previous.click();
      assert.equal(await page.getByTestId("readonly-gallery-image").getAttribute("alt"), "frame one");

      const downloads = [];
      page.on("download", download => downloads.push(download));
      await page.getByRole("button", { name: "下载图片" }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="readonly-gallery-message"]')?.textContent === "");
      await page.waitForTimeout(30);
      assert.equal(downloads.length, 1, "only an explicit download click starts a download");
      assert.equal(downloads[0].suggestedFilename(), "frame_one.svg");
      const downloadedPath = path.join(outputRoot, `native-readonly-gallery-${viewport.width}.svg`);
      await downloads[0].saveAs(downloadedPath);
      assert.deepEqual(await readFile(downloadedPath), svgOne, "downloaded bytes match the selected item URL");
      await page.getByRole("button", { name: "关闭" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => document.activeElement?.id), "gallery-trigger", "closing restores focus to the opener");
      assert.equal(await page.evaluate(() => document.body.style.overflow), "");
      await page.getByRole("button", { name: "打开图库" }).click();
      await page.getByRole("dialog", { name: "图片预览" }).waitFor();
      await page.mouse.click(1, Math.floor(viewport.height / 2));
      await page.getByRole("dialog", { name: "图片预览" }).waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => document.activeElement?.id), "gallery-trigger", "backdrop close also restores focus");
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});

test("mobile pinch, pan, swipe and browser back close the owned dialog", async () => {
  const browser = await chromium.launch({ headless: true, executablePath: chromiumExecutable, args: ["--no-sandbox"] });
  try {
    const { context, page, pageErrors, consoleErrors } = await launchPage(browser, { width: 390, height: 844 });
    const dialog = page.getByRole("dialog", { name: "图片预览" });
    const dispatch = async events => page.evaluate(sequence => {
      const stage = document.querySelector('[data-testid="readonly-gallery-stage"]');
      for (const event of sequence) {
        stage.dispatchEvent(new PointerEvent(event.type, { bubbles: true, pointerId: event.id, pointerType: "touch", isPrimary: event.id === 1, clientX: event.x, clientY: event.y, button: 0, buttons: event.type === "pointerup" ? 0 : 1 }));
      }
    }, events);
    await dispatch([
      { type: "pointerdown", id: 1, x: 160, y: 390 },
      { type: "pointerdown", id: 2, x: 230, y: 390 },
      { type: "pointermove", id: 1, x: 125, y: 390 },
      { type: "pointermove", id: 2, x: 265, y: 390 },
      { type: "pointerup", id: 2, x: 265, y: 390 },
      { type: "pointerup", id: 1, x: 125, y: 390 },
    ]);
    const zoomedStyle = await page.getByTestId("readonly-gallery-image").getAttribute("style");
    assert.match(zoomedStyle, /scale\((1\.\d+|[2-5])\)/, "pinch gestures change zoom");
    await dispatch([
      { type: "pointerdown", id: 3, x: 160, y: 390 },
      { type: "pointermove", id: 3, x: 193, y: 410 },
      { type: "pointerup", id: 3, x: 193, y: 410 },
    ]);
    assert.notEqual(await page.getByTestId("readonly-gallery-image").getAttribute("style"), zoomedStyle, "one finger pans while zoomed");
    await page.getByRole("button", { name: "重置缩放 (0)" }).click();
    await dispatch([
      { type: "pointerdown", id: 4, x: 260, y: 390 },
      { type: "pointermove", id: 4, x: 190, y: 394 },
      { type: "pointerup", id: 4, x: 190, y: 394 },
    ]);
    await page.waitForFunction(() => document.querySelector('[data-testid="readonly-gallery-image"]')?.getAttribute("alt") === "frame two");
    const marker = await page.evaluate(() => window.history.state?.__nativeReadonlyImageGallery);
    assert.equal(typeof marker, "string", "mobile preview owns a unique history marker");
    await page.evaluate(() => {
      history.pushState({ testRoute: true }, "");
      history.back();
    });
    await page.waitForFunction(value => window.history.state?.__nativeReadonlyImageGallery === value, marker);
    assert.equal(await dialog.count(), 1, "returning to the gallery marker from a newer route keeps it open");
    await page.evaluate(() => history.back());
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.id), "gallery-trigger");
    await page.getByRole("button", { name: "打开图库" }).click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor();
    await page.evaluate(() => history.pushState({ testRoute: "leave-alone" }, ""));
    await page.getByRole("button", { name: "关闭" }).click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.history.state?.testRoute), "leave-alone", "closing does not navigate back when another state owns the current entry");
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
    await context.close();
  } finally {
    await browser.close();
  }
});

test("async add false/error states stay visible; close and unmount abort without stale instance effects", async () => {
  const browser = await chromium.launch({ headless: true, executablePath: chromiumExecutable, args: ["--no-sandbox"] });
  try {
    const { context, page, pageErrors, consoleErrors } = await launchPage(browser, { width: 900, height: 700 });
    const dialog = page.getByRole("dialog", { name: "图片预览" });
    await page.evaluate(() => { window.__galleryFixture__.addMode = "false"; });
    await page.getByRole("button", { name: "添加到对话" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="readonly-gallery-message"]')?.textContent === "添加失败，请重试。");
    const falseState = await page.getByTestId("readonly-gallery-message").evaluate(element => ({
      text: element.textContent,
      role: element.getAttribute("role"),
      display: getComputedStyle(element).display,
      visibility: getComputedStyle(element).visibility,
      dialogOpen: element.closest("dialog")?.open,
      rect: element.getBoundingClientRect().toJSON(),
    }));
    assert.equal(falseState.dialogOpen, true, `false result stays in the open dialog: ${JSON.stringify(falseState)}`);
    assert.ok(falseState.rect.width > 0 && falseState.rect.height > 0, `false result remains visible: ${JSON.stringify(falseState)}`);
    assert.equal(await dialog.count(), 1, "false leaves the gallery open");

    await page.evaluate(() => { window.__galleryFixture__.addMode = "reject"; });
    await page.getByRole("button", { name: "添加到对话" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="readonly-gallery-message"]')?.textContent === "添加失败：合成读取错误");

    await page.evaluate(() => { window.__galleryFixture__.addMode = "pending"; });
    const callsBeforePending = await page.evaluate(() => window.__galleryFixture__.addCalls.length);
    await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="添加到对话"]');
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await waitForAdding(page);
    assert.equal(await page.evaluate(() => window.__galleryFixture__.addCalls.length), callsBeforePending + 1, "synchronous repeated activation starts only one callback");
    await page.getByRole("button", { name: "关闭" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__galleryFixture__.lastSignal.aborted), true, "close aborts the pending operation");

    await page.getByRole("button", { name: "打开图库" }).click();
    const secondDialog = page.getByRole("dialog", { name: "图片预览" });
    await secondDialog.waitFor();
    await page.evaluate(() => window.__galleryFixture__.resolvePending?.(true));
    await page.waitForTimeout(40);
    assert.equal(await secondDialog.count(), 1, "the old operation cannot close a newly opened instance");
    await page.keyboard.press("Escape");
    await secondDialog.waitFor({ state: "detached" });

    await page.getByRole("button", { name: "打开图库" }).click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor();
    await page.evaluate(() => { window.__galleryFixture__.addMode = "success"; });
    await page.getByRole("button", { name: "添加到对话" }).click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor({ state: "detached" });

    await page.getByRole("button", { name: "打开图库" }).click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor();
    await page.evaluate(() => { window.__galleryFixture__.addMode = "pending"; });
    await page.getByRole("button", { name: "添加到对话" }).click();
    await waitForAdding(page);
    await page.evaluate(() => window.__galleryFixture__.unmountRoot());
    assert.equal(await page.evaluate(() => window.__galleryFixture__.lastSignal.aborted), true, "unmount aborts the pending operation");
    assert.equal(await page.evaluate(() => document.body.style.overflow), "");
    await page.evaluate(() => window.__galleryFixture__.resolvePending?.(true));
    await page.waitForTimeout(40);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
    await context.close();
  } finally {
    await browser.close();
  }
});

test.after(async () => {
  await new Promise(resolve => server.close(resolve));
});
