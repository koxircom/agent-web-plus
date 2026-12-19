import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const repo = fileURLToPath(new URL("..", import.meta.url));
const built = await build({
  stdin: {
    resolveDir: repo,
    loader: "tsx",
    contents: [
      'import { useRef, useState } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import { NativeComposerImageDialog } from "./components/NativeComposerImageDialog";',
      'import { NativeReadonlyImageGallery } from "./components/NativeReadonlyImageGallery";',
      "function Harness() {",
      "  const triggerRef = useRef(null);",
      "  const [composerItem, setComposerItem] = useState(null);",
      "  const [readonlyItem, setReadonlyItem] = useState(null);",
      "  window.__harness = {",
      "    openComposer(item) {",
      "      window.__saved = null;",
      "      window.__replaceCalls = 0;",
      "      setReadonlyItem(null);",
      "      setComposerItem(item);",
      "    },",
      "    openReadonly(item) {",
      "      setComposerItem(null);",
      "      setReadonlyItem(item);",
      "    },",
      "  };",
      "  return (",
      "    <div>",
      '      <button ref={triggerRef} type="button">触发</button>',
      "      {composerItem && (",
      "        <NativeComposerImageDialog",
      "          items={[{",
      "            src: composerItem.src,",
      "            alt: composerItem.alt,",
      "            editContext: {",
      "              replace: async (replacement) => {",
      "                window.__replaceCalls += 1;",
      "                if (composerItem.rejectReplace) return false;",
      "                window.__saved = replacement;",
      "                return true;",
      "              },",
      "            },",
      "          }]}",
      "          initialIndex={0}",
      "          triggerRef={triggerRef}",
      "          onClose={() => setComposerItem(null)}",
      "        />",
      "      )}",
      "      {readonlyItem && (",
      "        <NativeReadonlyImageGallery",
      "          items={[readonlyItem]}",
      "          initialIndex={0}",
      "          triggerRef={triggerRef}",
      "          onClose={() => setReadonlyItem(null)}",
      "        />",
      "      )}",
      "    </div>",
      "  );",
      "}",
      'createRoot(document.getElementById("root")).render(<Harness />);',
    ].join("\n"),
  },
  outdir: repo + "/.native-composer-image-editor-pw",
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  target: "chrome111",
  jsx: "automatic",
});

const js = built.outputFiles.find((f) => f.path.endsWith(".js"))?.text ?? "";
const css = built.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text).join("\n");
const server = createServer((req, res) => {
  if (req.url === "/bundle.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    res.end(js);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="icon" href="data:,"><style>${css}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

async function makeSamplePng(page) {
  return page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 200;
    c.height = 140;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 200, 140);
    return c.toDataURL("image/png");
  });
}

test("NativeComposerImageDialog & NativeReadonlyImageGallery save/cancel/download isolation", async (t) => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const samplePng = await makeSamplePng(page);

  await t.test("save replaces image without triggering download", async () => {
    await page.evaluate((initialSrc) => {
      window.__downloadClicks = 0;
      const orig = HTMLAnchorElement.prototype.click;
      window.__restoreClick = () => { HTMLAnchorElement.prototype.click = orig; };
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) window.__downloadClicks++;
        return orig.call(this);
      };
      window.__harness.openComposer({ src: initialSrc, alt: "测试图片" });
    }, samplePng);

    const canvas = page.getByLabel("图片标注画布");
    await canvas.waitFor({ state: "visible" });
    const box = await canvas.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.7, { steps: 4 });
    await page.mouse.up();

    await page.getByRole("button", { name: "保存 PNG" }).click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor({ state: "detached" });

    const outcome = await page.evaluate(() => {
      window.__restoreClick?.();
      return {
        downloadClicks: window.__downloadClicks,
        replaceCalls: window.__replaceCalls,
        savedPreview: window.__saved?.previewUrl || "",
      };
    });
    assert.equal(outcome.downloadClicks, 0, "editor save must not trigger download");
    assert.equal(outcome.replaceCalls, 1);
    assert.ok(outcome.savedPreview.startsWith("data:image/png"));
    assert.notEqual(outcome.savedPreview, samplePng);
  });

  await t.test("cancel editor preserves original image without downloads", async () => {
    await page.evaluate((initialSrc) => {
      window.__downloadClicks = 0;
      const orig = HTMLAnchorElement.prototype.click;
      window.__restoreClick = () => { HTMLAnchorElement.prototype.click = orig; };
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) window.__downloadClicks++;
        return orig.call(this);
      };
      window.__harness.openComposer({ src: initialSrc, alt: "测试取消图片" });
    }, samplePng);

    const canvas = page.getByLabel("图片标注画布");
    await canvas.waitFor({ state: "visible" });
    const box = await canvas.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.15);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.55, { steps: 3 });
    await page.mouse.up();

    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("button", { name: "丢弃修改" }).click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor({ state: "detached" });

    const outcome = await page.evaluate(() => {
      window.__restoreClick?.();
      return {
        downloadClicks: window.__downloadClicks,
        replaceCalls: window.__replaceCalls,
        saved: window.__saved,
      };
    });
    assert.equal(outcome.downloadClicks, 0);
    assert.equal(outcome.replaceCalls, 0);
    assert.equal(outcome.saved, null);
  });

  await t.test("explicit download button triggers download exactly once", async () => {
    await page.evaluate((initialSrc) => {
      window.__downloadClicks = 0;
      window.__downloadName = "";
      const orig = HTMLAnchorElement.prototype.click;
      window.__restoreClick = () => { HTMLAnchorElement.prototype.click = orig; };
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) {
          window.__downloadClicks++;
          window.__downloadName = this.download;
        }
        return orig.call(this);
      };
      window.__harness.openReadonly({ src: initialSrc, alt: "explicit-download-pic" });
    }, samplePng);

    await page.getByRole("button", { name: "下载图片" }).click();
    const outcome = await page.evaluate(() => {
      window.__restoreClick?.();
      return { downloadClicks: window.__downloadClicks, fileName: window.__downloadName };
    });
    await page.getByRole("button", { name: "关闭" }).click();
    assert.equal(outcome.downloadClicks, 1, "explicit download must trigger exactly once");
    assert.match(outcome.fileName, /explicit-download-pic/);
  });

  assert.deepEqual(errors, []);
});

test.after(() => new Promise((r) => server.close(r)));
