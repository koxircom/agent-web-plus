import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const source = fs.readFileSync(path.join(root, "lib/enhancements-runtime/composer-and-chat.ts"), "utf8");
assert.match(source, /getComposerWfCtrl\(\)\?\.guardModelSelectorDuringStreaming\?\.\(e\)/);
assert.match(source, /ctx\.fn\.syncRunningModelSwitch = \(\) => getComposerWfCtrl\(\)\?\.syncRunningModelSwitch\?\.\(\);/);

const script = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from './hooks/useI18n';
import { ModelSelector } from './components/ModelSelector';
import { createComposerWorkflowController } from './lib/native-composer-workflow-engine';
const wf = createComposerWorkflowController({
  window,
  document,
  isDisposed: () => false,
  isPluginEnabled: () => true,
  showToast() {},
  readNativeComposerDraft() { return null; },
  findComposerTextarea: () => null,
  isMobileEnvironment: () => false,
  closeEnhancementsModal() {},
  getEffectiveComposerSessionId: () => null,
  getCurrentProjectStatusKey: () => null,
  getComposerModesStateMap: () => new Map(),
  getNativeComposerModeStore: () => null,
  setPendingNewComposerMode() {},
  syncComposerModes() {},
  syncComposerGoalBar() {},
  parseExtensionStatus() { return null; },
  closeComposerAddMenu() {},
  restoreComposerModesBottomStatus() {},
  removeComposerGoalBar() {},
  dispatchComposerModeChange() {},
  isComposerAttachmentImage: () => false,
  replaceComposerImageState: () => false,
  appendComposerImageState: () => false,
  parseHistoryImageDataUrl: () => null,
  readBlobAsDataUrl: async () => '',
  isNativeImagePreviewTrigger: () => false,
  unwrapNativeImagePreviewTarget: (el) => el,
  historyImageFastPathMaxBytes: 1,
  historyImageMaxBytes: 2,
});
window.__legacyGuard = wf.guardModelSelectorDuringStreaming;
window.__legacySync = wf.syncRunningModelSwitch;
window.__selection = [];
createRoot(document.getElementById('root')).render(
  <I18nProvider>
    <ModelSelector
      ariaLabel="Model menu"
      options={[{ provider: 'fixture', modelId: 'one', name: 'One' }, { provider: 'fixture', modelId: 'two', name: 'Two' }]}
      value={{ provider: 'fixture', modelId: 'one' }}
      onChange={(p, m) => window.__selection.push([p, m])}
    />
  </I18nProvider>
);`;

const bundle = await build({
  stdin: { contents: script, resolveDir: root, loader: "tsx" },
  bundle: true,
  write: false,
  format: "iife",
  alias: { "@": root },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: process.env.AWP_TEST_MODEL_SOURCE
    ? [{
        name: "baseline",
        setup(b) {
          b.onLoad({ filter: /components\/ModelSelector\.tsx$/ }, () => ({
            contents: fs.readFileSync(process.env.AWP_TEST_MODEL_SOURCE, "utf8"),
            loader: "tsx",
          }));
        },
      }]
    : [],
});

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ["--no-sandbox"] });
const results = [];
try {
  for (const width of [390, 768, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setContent('<div id="root" style="padding-top:300px"></div><button id="outside" style="position:fixed;bottom:0;right:0">Outside</button><script>' + bundle.outputFiles[0].text + "</script>");
    const button = page.getByRole("button", { name: "Model menu" });
    const menu = page.getByRole("listbox", { name: "Model menu" });
    await page.evaluate(() => {
      for (const type of ["pointerdown", "mousedown"]) {
        window.addEventListener(type, (e) => { if (e.target?.dataset?.fixtureDetach) e.target.remove(); }, { capture: true });
      }
    });
    await button.click();
    await menu.waitFor();
    for (const type of ["pointerdown", "mousedown"]) {
      await page.evaluate((t) => {
        const el = document.createElement("button");
        el.textContent = "temporary";
        el.dataset.fixtureDetach = "yes";
        document.body.append(el);
        el.dispatchEvent(t === "pointerdown" ? new PointerEvent(t, { bubbles: true }) : new MouseEvent(t, { bubbles: true }));
      }, type);
      await page.waitForTimeout(20);
      assert.equal(await menu.count(), 1, `${type} removed target must not dismiss`);
    }
    const nativeMarker = await page.evaluate(() => {
      window.__legacySync();
      return document.querySelector(".model-selector button").hasAttribute("data-pi-enh-running-model-switch");
    });
    assert.equal(nativeMarker, false, "legacy sync leaves React button unchanged");
    const guard = await page.evaluate(() => {
      let stopped = 0;
      window.__legacyGuard({ target: { isConnected: false }, stopPropagation() { stopped++; } });
      return stopped;
    });
    assert.equal(guard, 0, "legacy global guard must not intercept native menu");
    await page.locator("#outside").click();
    assert.equal(await menu.count(), 0, "outside click closes");
    await button.click();
    await menu.waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await menu.count(), 0, "Escape closes");
    await button.click();
    await menu.getByText("Two", { exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.__selection), [["fixture", "two"]]);
    assert.equal(await menu.count(), 0, "selection closes");
    const legacy = await page.evaluate(() => {
      const box = document.createElement("div");
      box.setAttribute("role", "listbox");
      document.body.append(box);
      let count = 0;
      window.__legacyGuard({ target: { isConnected: false }, stopPropagation() { count++; } });
      box.remove();
      document.getElementById("root").replaceChildren();
      const legacyRoot = document.createElement("div");
      legacyRoot.className = "model-selector";
      legacyRoot.innerHTML = '<button aria-haspopup="listbox"></button>';
      document.body.append(legacyRoot);
      const host = document.createElement("div");
      host.setAttribute("data-pi-native-composer-host", "true");
      host.innerHTML = "<button>Stop</button>";
      document.body.append(host);
      window.__legacySync();
      host.remove();
      return { count, marked: legacyRoot.querySelector("button").getAttribute("data-pi-enh-running-model-switch") };
    });
    assert.equal(legacy.count, 1, "legacy menu retains guard");
    assert.equal(legacy.marked, "true", "legacy selector retains marker");
    assert.deepEqual(errors, []);
    results.push({ width, detached: true, outside: true, escape: true, select: true, legacyYields: true });
    await page.close();
  }
  console.log(JSON.stringify({ ok: true, results }));
} finally {
  await browser.close();
}
