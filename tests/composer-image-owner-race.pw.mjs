import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const built = await build({ entryPoints: [path.join(root, "tests/fixtures/composer-image-owner-race.tsx")], outdir: path.join(root, ".owner-race-fixture"), bundle: true, write: false, platform: "browser", format: "iife", loader: { ".woff2": "empty", ".woff": "empty", ".ttf": "empty", ".svg": "text", ".png": "empty" }, alias: { "@": root, "server-only": "next/dist/compiled/server-only/empty.js" }, define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" } });
const js = built.outputFiles.find(file => file.path.endsWith(".js"))?.text;
assert.ok(js);
const server = createServer((_req, res) => { res.setHeader("content-type", "text/html"); res.end(`<html><body><div id="root"></div><script>${js}</script></body></html>`); });
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

test("a delayed image conversion stays with its owner across a switch, promotion and unmount", async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ["--no-sandbox"] });
  try {
    for (const engine of ["pi", "codex"]) for (const scenario of ["switch", "rekey", "unmount"]) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}/?engine=${engine}`);
      await page.waitForFunction(() => window.__OWNER_RACE__?.snapshot().owner === "owner-a");
      await page.locator("textarea.chat-input-textarea").fill("owner A draft");
      assert.equal(await page.evaluate(() => window.__OWNER_RACE__.begin()), true);
      if (scenario === "switch") {
        await page.evaluate(() => window.__OWNER_RACE__.setOwner("owner-b"));
        await page.waitForFunction(() => window.__OWNER_RACE__.snapshot().owner === "owner-b");
        await page.locator("textarea.chat-input-textarea").fill("owner B draft");
        await page.evaluate(() => window.__OWNER_RACE__.release());
        await page.waitForFunction(() => window.__OWNER_RACE__.snapshot().pending === 0);
        assert.equal(await page.evaluate(() => window.__OWNER_RACE__.snapshot().images), 0, "the second session must not receive the first session's image");
        assert.equal(await page.locator("textarea.chat-input-textarea").inputValue(), "owner B draft");
        await page.evaluate(() => window.__OWNER_RACE__.setOwner("owner-a"));
      } else if (scenario === "rekey") {
        await page.evaluate(() => window.__OWNER_RACE__.rekey("owner-promoted"));
        await page.waitForFunction(() => window.__OWNER_RACE__.snapshot().owner === "owner-promoted");
        await page.evaluate(() => window.__OWNER_RACE__.release());
      } else {
        await page.evaluate(() => window.__OWNER_RACE__.setVisible(false));
        await page.waitForFunction(() => !window.__PI_NATIVE_COMPOSER_CONTEXT__);
        await page.evaluate(() => window.__OWNER_RACE__.release());
        await page.waitForFunction(() => window.__PI_NATIVE_DRAFT_STORE__?.get("owner-a")?.images.length === 1);
        await page.evaluate(() => window.__OWNER_RACE__.setVisible(true));
      }
      await page.waitForFunction(() => window.__OWNER_RACE__?.snapshot().images === 1, null, { timeout: 10000 });
      const result = await page.evaluate(() => window.__OWNER_RACE__.snapshot());
      assert.equal(result.owner, scenario === "rekey" ? "owner-promoted" : "owner-a", `${engine}/${scenario} preserves the original or promoted owner`);
      assert.equal(result.images, 1, `${engine}/${scenario} preserves the image`);
      assert.equal(await page.locator("textarea.chat-input-textarea").inputValue(), "owner A draft", `${engine}/${scenario} preserves the original text`);
      await context.close();
    }
  } finally { await browser.close(); }
});
test("send, follow-up and steering wait for in-progress image preparation", async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ["--no-sandbox"] });
  try {
    for (const engine of ["pi", "codex"]) for (const kind of ["send", "followup", "steer"]) {
      const streaming = kind !== "send";
      const context = await browser.newContext(); const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}/?engine=${engine}${streaming ? "&streaming=1" : ""}`);
      await page.waitForFunction(() => window.__OWNER_RACE__?.snapshot().owner === "owner-a");
      await page.locator("textarea.chat-input-textarea").fill("测试附图发送");
      assert.equal(await page.evaluate(() => window.__OWNER_RACE__.begin()), true);
      await page.getByRole("status").filter({ hasText: "图片处理中" }).waitFor();
      const action = page.getByRole("button", { name: kind === "send" ? /^(发送|Send)$/ : kind === "followup" ? /^(后续消息|Follow.up)$/i : "将消息加入引导队列", exact: kind === "steer" });
      const disabled = await action.isDisabled({ timeout: 5000 }).catch(async error => {
        const labels = await page.locator("button").evaluateAll(nodes => nodes.map(node => ({ aria: node.getAttribute("aria-label"), title: node.getAttribute("title") })));
        throw new Error(`${engine}/${kind} action unavailable: ${JSON.stringify(labels)}; ${error.message}`);
      });
      assert.equal(disabled, true, `${engine}/${kind} action is visibly unavailable while processing`);
      await page.locator("textarea.chat-input-textarea").press(kind === "steer" ? "Control+Enter" : "Enter");
      assert.deepEqual(await page.evaluate(() => window.__OWNER_RACE__.submissions()), [], `${engine}/${kind} must not submit text while its image is pending`);
      await page.evaluate(() => window.__OWNER_RACE__.release());
      await page.waitForFunction(() => window.__OWNER_RACE__.snapshot().pending === 0 && window.__OWNER_RACE__.snapshot().images === 1);
      assert.equal(await page.getByRole("status").filter({ hasText: "图片处理中" }).count(), 0);
      assert.equal(await action.isEnabled(), true, `${engine}/${kind} action becomes available with the prepared image`);
      await page.locator("textarea.chat-input-textarea").press(kind === "steer" ? "Control+Enter" : "Enter");
      await page.waitForFunction(() => window.__OWNER_RACE__.submissions().length === 1);
      assert.deepEqual(await page.evaluate(() => window.__OWNER_RACE__.submissions()), [{ kind, images: 1 }]);
      await context.close();
    }
  } finally { await browser.close(); }
});
test("processing in a different session does not block the active session", async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ["--no-sandbox"] });
  try {
    for (const engine of ["pi", "codex"]) {
      const context = await browser.newContext(); const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}/?engine=${engine}`);
      await page.waitForFunction(() => window.__OWNER_RACE__?.snapshot().owner === "owner-a");
      assert.equal(await page.evaluate(() => window.__OWNER_RACE__.begin()), true);
      await page.evaluate(() => window.__OWNER_RACE__.setOwner("owner-b"));
      await page.waitForFunction(() => window.__OWNER_RACE__.snapshot().owner === "owner-b");
      await page.locator("textarea.chat-input-textarea").fill("新会话的消息");
      assert.equal(await page.getByRole("status").filter({ hasText: "图片处理中" }).count(), 0);
      await page.locator("textarea.chat-input-textarea").press("Enter");
      await page.waitForFunction(() => window.__OWNER_RACE__.submissions().length === 1);
      assert.deepEqual(await page.evaluate(() => window.__OWNER_RACE__.submissions()), [{ kind: "send", images: 0 }]);
      await page.evaluate(() => window.__OWNER_RACE__.release());
      await page.waitForFunction(() => window.__PI_NATIVE_DRAFT_STORE__?.get("owner-a")?.images.length === 1);
      await context.close();
    }
  } finally { await browser.close(); }
});
test.after(async () => { await new Promise(resolve => server.close(resolve)); });
