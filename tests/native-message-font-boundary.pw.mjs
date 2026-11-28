import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const sourceRoot = process.env.AWP_SOURCE_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRequire = createRequire(path.join(sourceRoot, "package.json"));
const { chromium } = sourceRequire("playwright");
const postcss = sourceRequire("postcss");
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
assert.ok(executablePath, "PLAYWRIGHT_CHROMIUM_EXECUTABLE must name the isolated headless Chromium binary");
const browserslist = sourceRequire("browserslist");
const caniuse = sourceRequire("caniuse-lite");
const notSelectorFeature = sourceRequire("caniuse-lite/data/features/css-not-sel-list");
const notSelectorSupport = caniuse.feature(notSelectorFeature).stats;
const packageJson = sourceRequire(path.join(sourceRoot, "package.json"));
const configuredBrowsers = browserslist(packageJson.browserslist);
for (const target of configuredBrowsers) {
  const [browser, version] = target.split(" ");
  assert.equal(
    notSelectorSupport[browser]?.[version],
    "y",
    `complex :not() selector is not supported by configured browser ${target}`,
  );
}

async function readCss(relativePath) {
  const file = path.join(sourceRoot, relativePath);
  const raw = await readFile(file, "utf8");
  const hash = createHash("sha256").update(raw).digest("hex");
  const root = postcss.parse(raw, { from: file });
  const removedBuildDirectives = [];
  root.walkAtRules((rule) => {
    if (["import", "source", "theme"].includes(rule.name)) {
      removedBuildDirectives.push(rule.name);
      rule.remove();
    }
  });
  return { css: root.toString(), hash, removedBuildDirectives };
}

const globalCss = await readCss("app/globals.css");
const enhancementCss = await readCss("app/enhancements.css");
const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>isolated native message font check</title></head><body>
  <main id="pi" class="chat-content" data-fixture-engine="pi">
    <div data-pi-native-message-column="true">
      <div data-message-role="assistant" data-entry-id="pi-entry">
        <div class="markdown-body" data-style-sample="root">
          <h1 data-style-sample="heading">Pi heading</h1>
          <p data-style-sample="paragraph">Pi paragraph with <strong>bold</strong> and <em>emphasis</em>.</p>
          <ul><li data-style-sample="list">Pi list item</li></ul>
          <blockquote><p data-style-sample="quote">Pi quoted text</p></blockquote>
          <pre data-style-sample="pre"><code data-style-sample="code">Pi code block</code></pre>
        </div>
        <div data-pi-native-message-footer="true" style="display:flex;align-items:center;gap:8px;row-gap:4px;flex-wrap:wrap;min-width:0;margin-top:4px">
          <div data-style-sample="usage" style="font-size:11px;color:var(--text-dim);min-width:0;flex:0 1 auto;overflow-wrap:anywhere">Pi usage</div>
          <button data-style-sample="copy" class="assistant-message-copy" style="display:flex;align-items:center;gap:4px;padding:3px 8px;height:22px;background:none;border:none;border-radius:5px;color:var(--text-dim);cursor:pointer;font-size:11px;font-weight:400;white-space:nowrap">Copy</button>
          <span data-style-sample="timestamp" style="font-size:10px;color:var(--text-dim);margin-left:0;flex-shrink:0;white-space:nowrap">12:34</span>
        </div>
      </div>
    </div>
  </main>
  <main id="codex" class="chat-content" data-fixture-engine="codex">
    <div data-pi-native-message-column="true">
      <div data-message-role="assistant" data-entry-id="codex-entry">
        <div class="markdown-body" data-style-sample="root">
          <h2 data-style-sample="heading">Codex heading</h2>
          <p data-style-sample="paragraph">Codex paragraph with <strong>bold</strong> and <em>emphasis</em>.</p>
          <ol><li data-style-sample="list">Codex list item</li></ol>
          <blockquote><p data-style-sample="quote">Codex quoted text</p></blockquote>
          <pre data-style-sample="pre"><code data-style-sample="code">Codex code block</code></pre>
        </div>
        <div data-pi-native-message-footer="true" style="display:flex;align-items:center;gap:8px;row-gap:4px;flex-wrap:wrap;min-width:0;margin-top:4px">
          <div data-style-sample="usage" style="font-size:11px;color:var(--text-dim);min-width:0;flex:0 1 auto;overflow-wrap:anywhere">Codex usage</div>
          <button data-style-sample="copy" class="assistant-message-copy" style="display:flex;align-items:center;gap:4px;padding:3px 8px;height:22px;background:none;border:none;border-radius:5px;color:var(--text-dim);cursor:pointer;font-size:11px;font-weight:400;white-space:nowrap">Copy</button>
          <span data-style-sample="timestamp" style="font-size:10px;color:var(--text-dim);margin-left:0;flex-shrink:0;white-space:nowrap">12:35</span>
        </div>
      </div>
    </div>
  </main>
  <main id="legacy" data-fixture-engine="legacy">
    <div data-message-role="assistant" data-entry-id="legacy-entry">
      <div class="markdown-body" data-style-sample="root">
        <h1 data-style-sample="heading">Legacy heading</h1>
        <p data-style-sample="paragraph">Legacy paragraph.</p>
      </div>
    </div>
  </main>
</body></html>`;

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route("**/*", (route) => route.abort());
  await page.setContent(html);
  await page.addStyleTag({ content: globalCss.css });
  await page.addStyleTag({ content: enhancementCss.css });

  const selectors = [
    '[data-style-sample="root"]',
    '[data-style-sample="heading"]',
    '[data-style-sample="paragraph"]',
    '[data-style-sample="list"]',
    '[data-style-sample="quote"]',
    '[data-style-sample="pre"]',
    '[data-style-sample="code"]',
  ];
  const activeSelector = '.pi-enh-native-message-font-active div[data-message-role="assistant"] .markdown-body:not([data-pi-native-message-column] .markdown-body)';
  const selectorSupported = await page.evaluate((selector) => CSS.supports(`selector(${selector})`), activeSelector);
  assert.equal(selectorSupported, true, "Chromium must support the native-excluding complex :not() selector");
  const footerSelectors = [
    "[data-pi-native-message-footer]",
    '[data-style-sample="usage"]',
    '[data-style-sample="copy"]',
    '[data-style-sample="timestamp"]',
  ];
  const properties = ["fontSize", "lineHeight", "fontFamily", "fontWeight", "color"];
  const collect = (elementSelectors) => page.evaluate(({ elementSelectors, properties }) => {
    const result = {};
    for (const engine of ["pi", "codex", "legacy"]) {
      const host = document.querySelector(`#${engine}`);
      result[engine] = {};
      for (const selector of elementSelectors) {
        const node = host.querySelector(selector);
        if (!node) continue;
        const style = getComputedStyle(node);
        result[engine][selector] = Object.fromEntries(properties.map((property) => [property, style[property]]));
      }
    }
    return result;
  }, { elementSelectors, properties });

  const result = {
    browserVersion: browser.version(),
    executablePath,
    css: {
      globalsSha256: globalCss.hash,
      enhancementsSha256: enhancementCss.hash,
      removedBuildDirectives: {
        globals: globalCss.removedBuildDirectives,
        enhancements: enhancementCss.removedBuildDirectives,
      },
    },
    selector: {
      active: activeSelector,
      supportedByConfiguredBrowsers: configuredBrowsers,
      supportedByRuntimeChromium: selectorSupported,
    },
    samples: [],
  };

  for (const fontSize of [12, 14, 24]) {
    await page.evaluate((size) => {
      document.documentElement.style.setProperty("--chat-content-font-size", `${size}px`);
      document.documentElement.classList.remove("pi-enh-native-message-font-active");
    }, fontSize);
    const off = await collect([...selectors, ...footerSelectors]);

    await page.evaluate(() => document.documentElement.classList.add("pi-enh-native-message-font-active"));
    const on = await collect([...selectors, ...footerSelectors]);
    const selectorMatches = await page.evaluate((selector) => Object.fromEntries(
      ["pi", "codex", "legacy"].map((engine) => [
        engine,
        document.querySelector(`#${engine} .markdown-body`)?.matches(selector) ?? false,
      ]),
    ), activeSelector);
    assert.deepEqual(selectorMatches, { pi: false, codex: false, legacy: true });

    for (const engine of ["pi", "codex"]) {
      for (const selector of selectors) {
        assert.deepEqual(
          on[engine][selector],
          off[engine][selector],
          `${engine} ${selector} differs at ${fontSize}px when native font class toggles`,
        );
      }
      for (const selector of footerSelectors) {
        assert.deepEqual(
          on[engine][selector],
          off[engine][selector],
          `${engine} footer ${selector} differs at ${fontSize}px when native font class toggles`,
        );
      }
    }

    const legacyOff = off.legacy['[data-style-sample="root"]'].fontSize;
    const legacyOn = on.legacy['[data-style-sample="root"]'].fontSize;
    assert.equal(legacyOff, "14px", `legacy baseline expected to stay at 14px without chat-content offset (${fontSize}px setting)`);
    assert.equal(legacyOn, `${fontSize}px`, `legacy enhancement selector did not apply configured ${fontSize}px font size`);
    result.samples.push({
      fontSize,
      nativePiCodexUnchanged: true,
      footerUnchanged: true,
      selectorMatches: selectorMatches,
      legacyOff,
      legacyOn,
    });
  }

  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
