import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
// A two-file patch checkout can read unchanged imports and CSS from its source tree.
const dependencies = process.env.AWP_FIXTURE_SOURCE_ROOT || root;
const appRequire = createRequire(path.join(dependencies, "package.json"));
const fixture = `
  import { createRoot } from "react-dom/client";
  import { SessionRowMenu } from "./components/SessionRowMenu";
  window.mount = count => {
    window.__PI_ENH_READ_SESSION_TAGS__ = () => Array.from({length: count}, (_, i) =>
      ({id: String(i), name: "fixture-" + i, color: "#000000"}));
    window.__PI_ENH_READ_SESSION_TAG_MAPPINGS__ = () => ({});
    window.__PI_ENH_GET_SESSION_ROW_STATE__ = () => ({pinned:false, unread:false, color:""});
    createRoot(document.querySelector("main")).render(<SessionRowMenu id="pi:fixture-79"
      title="fixture" executionEngine="pi" x={8} y={8} nativePinStateById={new Map()}
      archiveMetaById={new Map()} onClose={() => {}} onRename={() => {}} />);
  };
`;

test("keyboard entry to the session tag submenu", async t => {
  const bundle = await build({
    stdin: { contents: fixture, loader: "tsx", resolveDir: root },
    alias: { "@": dependencies, react: path.dirname(appRequire.resolve("react/package.json")),
      "react-dom": path.dirname(appRequire.resolve("react-dom/package.json")) },
    bundle: true, write: false, jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const css = await readFile(path.join(dependencies, "app/globals.css"), "utf8");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const tag = '[role="menuitemcheckbox"]', name = 'input[aria-label="标签名称"]';
  const cases = [
    [1, 900, "Enter", tag], [1, 575, "ArrowRight", tag], [1, 900, "Space", tag, true],
    [2, 900, "Enter", name], [2, 575, "ArrowRight", ".pi-menu-back"],
    [0, 900, "Enter", name], [0, 575, "ArrowRight", ".pi-menu-back"],
    [13, 900, "Enter", 'input[aria-label="搜索会话标签"]'],
  ];
  for (const [count, width, key, selector, hover] of cases) {
    await t.test(`${count} tags, ${width}px, ${hover ? "hover then " : ""}${key}`, async t => {
      const page = await browser.newPage({ viewport: {width, height: 850}, offline: true, serviceWorkers: "block" });
      t.after(() => page.close());
      page.setDefaultTimeout(5000);
      await page.setContent(`<meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><main></main>`);
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.evaluate(n => window.mount(n), count);
      const trigger = page.locator('[data-action="tags"]');
      const panel = page.locator('[data-menu-panel="tags"]');
      await trigger.focus();
      if (hover) {
        await trigger.hover();
        await panel.waitFor();
        assert.ok(await trigger.evaluate(el => el === document.activeElement));
      }
      await page.keyboard.press(key);
      await panel.waitFor();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.ok(await panel.locator(selector).evaluate(el => el === document.activeElement), selector);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
    });
  }
});
