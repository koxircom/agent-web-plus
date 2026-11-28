// Isolated Chromium acceptance for the native compaction disclosure UI.
// All messages are synthetic; no application sessions or APIs are contacted.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const projectRequire = createRequire(path.join(root, "package.json"));
const esbuild = projectRequire("esbuild");
const { chromium } = projectRequire(process.env.COMPOSER_PLAYWRIGHT_MODULE || "playwright");
const { createJiti } = projectRequire("jiti");
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToString } = await jiti.import("react-dom/server");
const { MessageView } = await jiti.import("../components/MessageView.tsx");
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");

const message = {
  role: "custom",
  customType: "compaction",
  content: [{
    type: "text",
    text: [
      "Synthetic compaction summary for native rendering.",
      "",
      "<read-files>",
      "fixture-read.ts",
      "</read-files>",
      "",
      "<modified-files>",
      "fixture-modified.ts",
      "</modified-files>",
    ].join("\n"),
  }],
};
const messageJson = JSON.stringify(message);
const engines = ["pi", "codex"];

function renderEngineCards() {
  return React.createElement(
    "div",
    { className: "chat-content" },
    engines.map((engine) => React.createElement(
      "section",
      { key: engine, "data-fixture-engine": engine },
      React.createElement(MessageView, { message, executionEngine: engine }),
    )),
  );
}

function ServerFixture() {
  return React.createElement(
    I18nProvider,
    { initialLocale: "zh-CN" },
    React.createElement(
      "main",
      { id: "fixture-main" },
      React.createElement("button", { id: "fixture-hide", type: "button" }, "hide fixture"),
      renderEngineCards(),
    ),
  );
}

const serverMarkup = renderToString(React.createElement(ServerFixture));
assert.ok(serverMarkup.includes('data-pi-native-compaction="true"'), "SSR owns the native compaction card");
assert.ok(serverMarkup.includes("hidden=\"\""), "SSR starts with the default-enabled body collapsed");
const enhancementsCss = fs.readFileSync(path.join(root, "app/enhancements.css"), "utf8");
const bundle = await esbuild.build({
  stdin: {
    resolveDir: root,
    sourcefile: "tests/compaction-native-browser-fixture.tsx",
    loader: "tsx",
    contents: `
      import React, { useEffect, useState } from "react";
      import { hydrateRoot } from "react-dom/client";
      import { MessageView } from "./components/MessageView";
      import { I18nProvider } from "./hooks/useI18n";

      const message = ${messageJson};
      const engines = ${JSON.stringify(engines)};
      const pluginId = "compaction-auto-collapse";
      const settingsKey = "pi-enh-settings-v1";
      const legacyKey = "pi-enh-plugin-" + pluginId;

      function engineCards() {
        return <div className="chat-content">{engines.map((engine) => (
          <section key={engine} data-fixture-engine={engine}>
            <MessageView message={message} executionEngine={engine} />
          </section>
        ))}</div>;
      }

      function FixtureApp() {
        const [visible, setVisible] = useState(true);
        useEffect(() => {
          const writePreference = (enabled) => {
            let config = {};
            try { config = JSON.parse(localStorage.getItem(settingsKey) || "{}"); } catch {}
            config.features ||= {};
            config.features[pluginId] ||= {};
            config.features[pluginId].enabled = enabled;
            const next = JSON.stringify(config);
            localStorage.setItem(settingsKey, next);
            localStorage.setItem(legacyKey, String(enabled));
            return next;
          };
          window.__compactionFixture = {
            hydrated: true,
            setPreference(enabled, via = "event") {
              const next = writePreference(enabled);
              if (via === "storage") {
                window.dispatchEvent(new StorageEvent("storage", { key: settingsKey, newValue: next }));
              } else {
                window.dispatchEvent(new Event("pi:compaction-preferences-change"));
              }
            },
            setLegacyPreference(enabled) {
              localStorage.removeItem(settingsKey);
              localStorage.setItem(legacyKey, String(enabled));
              window.dispatchEvent(new StorageEvent("storage", { key: legacyKey, newValue: String(enabled) }));
            },
            hide() { setVisible(false); },
            show() { setVisible(true); },
          };
          return () => { delete window.__compactionFixture; };
        }, []);

        return <I18nProvider initialLocale="zh-CN">
          <main id="fixture-main">
            <button id="fixture-hide" type="button" onClick={() => setVisible(false)}>hide fixture</button>
            {visible && engineCards()}
          </main>
        </I18nProvider>;
      }

      const root = document.getElementById("root");
      hydrateRoot(root, <FixtureApp />);
    `,
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": root },
  nodePaths: [path.join(root, "node_modules")],
  loader: {
    ".css": "empty",
    ".woff": "empty",
    ".woff2": "empty",
    ".ttf": "empty",
    ".svg": "empty",
  },
  define: { "process.env.NODE_ENV": '"production"' },
});

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname === "/bundle.js") {
    res.setHeader("content-type", "text/javascript; charset=utf-8");
    return res.end(bundle.outputFiles[0].text);
  }
  if (url.pathname === "/enhancements.css") {
    res.setHeader("content-type", "text/css; charset=utf-8");
    return res.end(enhancementsCss);
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  return res.end(`<!doctype html>
    <html class="pi-enh-compaction-collapse-active">
      <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="stylesheet" href="/enhancements.css">
      </head>
      <body><div id="root">${serverMarkup}</div><script src="/bundle.js"></script></body>
    </html>`);
});

test("native compaction disclosure in Pi and Codex at phone and desktop widths", async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {}),
  });

  try {
    for (const width of [390, 1024]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        locale: "zh-CN",
        serviceWorkers: "block",
      });
      await context.addInitScript(() => {
        localStorage.setItem("pi-locale", "zh-CN");
        const listeners = { change: new Set(), storage: new Set() };
        const originalAdd = window.addEventListener.bind(window);
        const originalRemove = window.removeEventListener.bind(window);
        window.addEventListener = (type, listener, options) => {
          if (type === "pi:compaction-preferences-change") listeners.change.add(listener);
          if (type === "storage") listeners.storage.add(listener);
          return originalAdd(type, listener, options);
        };
        window.removeEventListener = (type, listener, options) => {
          if (type === "pi:compaction-preferences-change") listeners.change.delete(listener);
          if (type === "storage") listeners.storage.delete(listener);
          return originalRemove(type, listener, options);
        };
        window.__compactionPreferenceListeners = listeners;
      });

      const page = await context.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text());
      });
      await page.route("**/*", (route) => new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort());
      await page.goto(origin, { waitUntil: "networkidle" });
      await page.waitForFunction(() => window.__compactionFixture?.hydrated === true);

      const card = (engine) => page.locator(`[data-fixture-engine="${engine}"] [data-pi-native-compaction="true"]`);
      const inspect = async (engine) => card(engine).evaluate((element) => {
        const title = element.querySelector(".pi-native-compaction-title");
        const toggle = element.querySelector(".pi-native-compaction-toggle-btn");
        const body = element.querySelector(".pi-native-compaction-body");
        const rect = element.getBoundingClientRect();
        const bodyRect = body.getBoundingClientRect();
        return {
          buttonCount: element.querySelectorAll("button").length,
          expanded: title?.getAttribute("aria-expanded") ?? toggle?.getAttribute("aria-expanded") ?? null,
          titleControls: title?.getAttribute("aria-controls") ?? null,
          toggleControls: toggle?.getAttribute("aria-controls") ?? null,
          bodyId: body?.id ?? null,
          bodyHidden: body?.hidden ?? null,
          bodyDisplay: body ? getComputedStyle(body).display : null,
          bodyVisible: bodyRect.width > 0 && bodyRect.height > 0,
          text: body?.textContent ?? "",
          visibleText: body?.innerText ?? "",
          left: rect.left,
          right: rect.right,
          cardWidth: rect.width,
          viewportWidth: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
        };
      });
      const assertCardState = async (engine, enabled, expanded) => {
        if (expanded) {
          await card(engine).locator("details.compaction-file-details").evaluate((details) => {
            details.open = true;
          });
        }
        const state = await inspect(engine);
        assert.equal(state.buttonCount, enabled ? 2 : 0, `${engine}: plugin visibility at ${width}px`);
        assert.equal(state.expanded, enabled ? String(expanded) : null, `${engine}: expanded state at ${width}px`);
        assert.equal(state.bodyHidden, enabled && !expanded, `${engine}: body hidden attribute at ${width}px`);
        assert.equal(state.bodyDisplay === "none", !expanded, `${engine}: real stylesheet visibility at ${width}px`);
        assert.equal(state.bodyVisible, expanded, `${engine}: body geometry at ${width}px`);
        if (enabled) {
          assert.equal(state.titleControls, state.bodyId, `${engine}: title aria-controls`);
          assert.equal(state.toggleControls, state.bodyId, `${engine}: button aria-controls`);
        }
        assert.ok(state.left >= 0 && state.right <= width + 0.5, `${engine}: card fits viewport at ${width}px`);
        assert.ok(state.documentWidth <= width + 1, `${engine}: no horizontal overflow at ${width}px`);
        assert.match(state.text, /Synthetic compaction summary/);
        assert.match(state.text, /fixture-read\.ts/);
        assert.match(state.text, /fixture-modified\.ts/);
        if (expanded) {
          assert.match(state.visibleText, /Synthetic compaction summary/);
          assert.match(state.visibleText, /fixture-read\.ts/);
          assert.match(state.visibleText, /fixture-modified\.ts/);
        }
      };
      const assertSynchronized = async (enabled, expanded) => {
        for (const engine of engines) await assertCardState(engine, enabled, expanded);
      };

      // The real enhancement stylesheet is loaded with its legacy global-active
      // class. Native cards must still obey React state when opened or disabled.
      await assertSynchronized(true, false);
      const piTitle = card("pi").locator(".pi-native-compaction-title");
      const piToggle = card("pi").locator(".pi-native-compaction-toggle-btn");
      const codexTitle = card("codex").locator(".pi-native-compaction-title");
      await piTitle.press("Enter");
      await assertCardState("pi", true, true);
      await assertCardState("codex", true, false);
      await piToggle.click();
      await assertCardState("pi", true, false);
      await piToggle.focus();
      await page.keyboard.press(" ");
      await assertCardState("pi", true, true);
      await piTitle.click();
      await assertSynchronized(true, false);
      await codexTitle.click();
      await assertCardState("pi", true, false);
      await assertCardState("codex", true, true);

      await page.evaluate(() => window.__compactionFixture.setPreference(false, "event"));
      await assertSynchronized(false, true);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => window.__compactionFixture?.hydrated === true);
      await assertSynchronized(false, true);

      // Storage notifications are also observed. Re-enabling resets a manually
      // expanded card before paint and leaves both engines folded.
      await page.evaluate(() => window.__compactionFixture.setPreference(true, "storage"));
      await assertSynchronized(true, false);
      await piTitle.click();
      await assertCardState("pi", true, true);
      await assertCardState("codex", true, false);
      await page.evaluate(() => window.__compactionFixture.setLegacyPreference(false));
      await assertSynchronized(false, true);
      await page.evaluate(() => window.__compactionFixture.setLegacyPreference(true));
      await assertSynchronized(true, false);

      await page.evaluate(() => window.__compactionFixture.hide());
      await card("pi").waitFor({ state: "detached" });
      const detachedListeners = await page.evaluate(() => ({
        change: window.__compactionPreferenceListeners.change.size,
        storage: window.__compactionPreferenceListeners.storage.size,
      }));
      assert.deepEqual(detachedListeners, { change: 0, storage: 0 }, "unmount removes native preference listeners");
      await page.evaluate(() => window.__compactionFixture.show());
      await card("pi").waitFor();
      await assertSynchronized(true, false);

      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => window.__compactionFixture?.hydrated === true);
      await assertSynchronized(true, false);
      assert.deepEqual(pageErrors, [], `page errors at ${width}px`);
      assert.deepEqual(consoleErrors, [], `console errors at ${width}px`);
      await context.close();
    }
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
