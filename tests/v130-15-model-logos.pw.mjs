import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");

const root = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = process.env.AWP_SCREENSHOT_DIR || "";

const HARNESS_SCRIPT = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./hooks/useI18n";
import { LazyToolbarModelSelector } from "./components/chat-input/ChatInputLazyControls";
import { ModelLogo } from "./components/ModelLogo";

const OPTIONS = [
  { provider: "sub2api_cpa", modelId: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash High (Sub2API)" },
  { provider: "sub2api", modelId: "gpt-6.1-sol", name: "GPT-6.1 Sol (Sub2API)" },
  { provider: "sub2api", modelId: "gpt-6-luna", name: "GPT-6 Luna (Sub2API)" },
  { provider: "anthropic", modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  { provider: "deepseek", modelId: "deepseek-r1", name: "DeepSeek R1" },
  { provider: "qwen", modelId: "qwen3-coder", name: "Qwen 3 Coder" },
  { provider: "zhipu", modelId: "glm-5", name: "GLM-5" },
  { provider: "kimi", modelId: "kimi-k2", name: "Kimi K2" },
  { provider: "minimax", modelId: "minimax-m2", name: "MiniMax M2" },
  { provider: "xai", modelId: "grok-4", name: "Grok 4" },
  { provider: "mistral", modelId: "mistral-large", name: "Mistral Large" },
];

const GALLERY_BRANDS = [
  { label: "Gemini", brand: "gemini" },
  { label: "Claude", brand: "claude" },
  { label: "OpenAI", brand: "openai" },
  { label: "DeepSeek", brand: "deepseek" },
  { label: "Qwen", brand: "qwen" },
  { label: "GLM/Z.AI", brand: "zai" },
  { label: "Kimi", brand: "kimi" },
  { label: "MiniMax", brand: "minimax" },
  { label: "Grok", brand: "grok" },
  { label: "Mistral", brand: "mistral" },
  { label: "Llama/Meta", brand: "meta" },
  { label: "Xiaomi", brand: "xiaomimimo" },
  { label: "Generic", brand: null },
];

function App() {
  const [selected, setSelected] = useState({ provider: "sub2api", modelId: "gpt-6.1-sol" });
  return (
    <I18nProvider>
      <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16, fontFamily: "system-ui, -apple-system, sans-serif" }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))",
            gap: 8,
            padding: 12,
            borderRadius: 12,
            border: "1px solid var(--border)",
            background: "var(--bg-panel)",
          }}
        >
          {GALLERY_BRANDS.map((item) => (
            <div
              key={item.label}
              data-gallery-brand={item.brand ?? "generic"}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 8, fontSize: 12, color: "var(--text)" }}
            >
              <ModelLogo brand={item.brand} size={16} />
              <span>{item.label}</span>
            </div>
          ))}
        </div>

        <div style={{ marginTop: 320, display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderRadius: 16, background: "var(--chat-composer-bg)", border: "1px solid var(--border)" }}>
          <LazyToolbarModelSelector
            ariaLabel="Model selector"
            options={OPTIONS}
            value={selected}
            onChange={(provider, modelId) => setSelected({ provider, modelId })}
          />
        </div>
      </div>
    </I18nProvider>
  );
}

createRoot(document.getElementById("root")).render(<App />);
`;

test("v1.30.15 renders distinct per-vendor model logos in lazy composer pill and dropdown on desktop and mobile", async () => {
  const bundle = await build({
    stdin: { contents: HARNESS_SCRIPT, resolveDir: root, loader: "tsx" },
    bundle: true,
    write: false,
    format: "iife",
    alias: { "@": root },
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "awp-pw-test-stubs",
        setup(b) {
          b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: "next-dynamic-stub", namespace: "stub" }));
          b.onLoad({ filter: /^next-dynamic-stub$/, namespace: "stub" }, () => ({
            contents: `import React, { useEffect, useState } from "react";
export default function dynamic(loader) {
  return function DynamicWrapper(props) {
    const [Comp, setComp] = useState(null);
    useEffect(() => {
      let alive = true;
      Promise.resolve(loader()).then((m) => { if (alive) setComp(() => m.default || m); });
      return () => { alive = false; };
    }, []);
    return Comp ? React.createElement(Comp, props) : null;
  };
}`,
            loader: "js",
            resolveDir: root,
          }));
          b.onLoad({ filter: /\.module\.css$/ }, () => ({ contents: "export default {};", loader: "js" }));
        },
      },
    ],
  });

  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });

  try {
    for (const cfg of [
      { theme: "dark", width: 1280, height: 800, bg: "#070708", panel: "#111114", composer: "#16161a", text: "#f4f4f5", muted: "#a1a1aa", dim: "#71717a", border: "rgba(255,255,255,0.12)", hover: "rgba(255,255,255,0.08)", selected: "rgba(255,255,255,0.12)" },
      { theme: "light", width: 390, height: 844, bg: "#ffffff", panel: "#f3f4f6", composer: "#f9fafb", text: "#18181b", muted: "#52525b", dim: "#71717a", border: "rgba(0,0,0,0.12)", hover: "rgba(0,0,0,0.06)", selected: "rgba(0,0,0,0.09)" },
    ]) {
      const page = await browser.newPage({ viewport: { width: cfg.width, height: cfg.height } });
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));

      const html = `<!doctype html><html class="${cfg.theme}" data-theme="${cfg.theme}"><head><style>
        :root {
          --bg: ${cfg.bg};
          --bg-panel: ${cfg.panel};
          --chat-composer-bg: ${cfg.composer};
          --text: ${cfg.text};
          --text-muted: ${cfg.muted};
          --text-dim: ${cfg.dim};
          --border: ${cfg.border};
          --bg-hover: ${cfg.hover};
          --bg-selected: ${cfg.selected};
          --ow-menu-bg: ${cfg.panel};
          --ow-menu-border: ${cfg.border};
        }
        body { margin: 0; background: var(--bg); color: var(--text); }
      </style></head><body><div id="root"></div><script>${bundle.outputFiles[0].text}</script></body></html>`;

      await page.setContent(html);

      // Verify initial LazyToolbarModelSelector shows OpenAI for gpt-6.1-sol
      const triggerBrand = await page.locator('[data-pi-native-model-selector="true"] svg').first().getAttribute("data-model-brand");
      assert.equal(triggerBrand, "openai");

      // Verify every gallery SVG rendered with valid non-zero bounding box
      const galleryBoxes = await page.evaluate(() =>
        Array.from(document.querySelectorAll("[data-gallery-brand] svg")).map((svg) => {
          const r = svg.getBoundingClientRect();
          return {
            brand: svg.getAttribute("data-model-brand"),
            width: Math.round(r.width),
            height: Math.round(r.height),
          };
        }),
      );
      assert.ok(galleryBoxes.length >= 13);
      for (const box of galleryBoxes) {
        assert.ok(box.width >= 14 && box.height >= 14, `brand ${box.brand} box too small: ${JSON.stringify(box)}`);
      }

      // Click lazy trigger -> opens real ModelSelector portal menu
      await page.locator('[data-pi-native-model-selector="true"] button').click();
      const menu = page.locator('[data-pi-native-model-menu="true"]');
      await menu.waitFor({ state: "visible" });

      const optionBrands = await menu.locator('[role="option"] svg[data-model-brand]').evaluateAll((els) =>
        els.map((el) => el.getAttribute("data-model-brand")),
      );
      for (const expected of ["gemini", "openai", "claude", "deepseek", "qwen", "zai", "kimi", "minimax", "grok", "mistral"]) {
        assert.ok(optionBrands.includes(expected), `dropdown missing brand ${expected} (${JSON.stringify(optionBrands)})`);
      }

      if (screenshotDir) {
        fs.mkdirSync(screenshotDir, { recursive: true });
        await page.screenshot({ path: path.join(screenshotDir, `v130-15-${cfg.theme}-dropdown-${cfg.width}.png`) });
      }

      // Pick Gemini 3.8 Flash High -> verify composer trigger swaps to Gemini 4-color sparkle
      await menu.getByRole("option", { name: /Gemini 3\.8 Flash High/i }).click();
      await menu.waitFor({ state: "hidden" });

      const nextBrand = await page.locator('[data-pi-native-model-selector="true"] button svg[data-model-brand]').first().getAttribute("data-model-brand");
      assert.equal(nextBrand, "gemini");

      if (screenshotDir && cfg.theme === "dark") {
        await page.screenshot({ path: path.join(screenshotDir, `v130-15-dark-gemini-selected-${cfg.width}.png`) });
      }

      assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
