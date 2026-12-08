import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const esbuild = require("esbuild");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sessionId = "synthetic-pi-session-81";

const bundle = await esbuild.build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { SessionRowMenu } from "./components/SessionRowMenu";
      const fixture = window.__MENU_FIXTURE__;
      createRoot(document.getElementById("root")).render(
        <SessionRowMenu
          id={fixture.id}
          title="Synthetic Pi session"
          x={fixture.x}
          y={fixture.y}
          executionEngine="pi"
          nativePinStateById={new Map()}
          archiveMetaById={new Map()}
          onClose={() => { window.__MENU_FIXTURE__.closeCalls += 1; }}
          onRename={() => {}}
        />
      );
    `,
  },
  nodePaths: (process.env.NODE_PATH || "").split(require("node:path").delimiter).filter(Boolean),
  alias: { "@": root },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"production"' },
});

const css = readFileSync(resolve(root, "app/globals.css"), "utf8")
  .replace(/^\s*@import[^;]+;\s*/gm, "");

test("#81 concise delete menu keeps the confirm control anchored and sends no delete", async () => {
  const executablePath = process.env.UI_ACCEPTANCE_CHROMIUM
    || process.env.CI_BROWSER_PATH
    || process.env.COMPOSER_CHROMIUM_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const results = [];

  try {
    for (const viewport of [
      { width: 1280, height: 800, x: 24, y: 760 },
      { width: 390, height: 844, x: 24, y: 820 },
    ]) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      const pageErrors = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await page.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script>
        window.__MENU_FIXTURE__ = { id: ${JSON.stringify(sessionId)}, x: ${viewport.x}, y: ${viewport.y}, closeCalls: 0 };
        window.__DELETE_FETCH_CALLS__ = 0;
        window.__DELETE_COMMAND_CALLS__ = [];
        window.fetch = async () => { window.__DELETE_FETCH_CALLS__ += 1; return new Response("{}", { headers: { "content-type": "application/json" } }); };
        window.__PI_ENH_GET_SESSION_ROW_STATE__ = () => ({ pinned: false, unread: false, color: "" });
        window.__PI_ENH_SESSION_ROW_COMMAND__ = (...args) => { window.__DELETE_COMMAND_CALLS__.push(args); return false; };
      </script><script>${bundle.outputFiles[0].text}</script></body></html>`);

      const menu = page.locator('[data-menu-panel="main"]');
      const deleteItem = page.locator('[data-action="delete"]');
      await menu.waitFor({ state: "visible" });
      assert.equal(await deleteItem.count(), 1, "the native menu has one delete action");
      assert.equal(await page.getByRole("menuitem", { name: /删除/ }).count(), 1, "no duplicate delete entry remains");
      assert.equal(await page.getByRole("menuitem", { name: "删除会话", exact: true }).count(), 1);
      const menuBefore = await menu.boundingBox();
      const itemBefore = await deleteItem.boundingBox();
      assert.ok(menuBefore && itemBefore);

      // The first click only changes the label to its confirmation state.
      await deleteItem.click();
      await page.waitForFunction(() => document.querySelector('[data-action="delete"]')?.classList.contains("is-confirming"));
      assert.equal(await page.getByRole("menuitem", { name: /确认永久删除/ }).count(), 1);
      const menuAfter = await menu.boundingBox();
      const itemAfter = await deleteItem.boundingBox();
      assert.ok(menuAfter && itemAfter);
      assert.ok(Math.abs(menuAfter.x - menuBefore.x) <= 1, `menu x moved: ${menuBefore.x} -> ${menuAfter.x}`);
      assert.ok(Math.abs(menuAfter.y - menuBefore.y) <= 1, `menu y moved: ${menuBefore.y} -> ${menuAfter.y}`);
      assert.ok(Math.abs(itemAfter.x - itemBefore.x) <= 1, `delete item x moved: ${itemBefore.x} -> ${itemAfter.x}`);
      assert.ok(Math.abs(itemAfter.y - itemBefore.y) <= 1, `delete item y moved: ${itemBefore.y} -> ${itemAfter.y}`);
      assert.equal(await page.evaluate(() => window.__DELETE_FETCH_CALLS__), 0);
      assert.deepEqual(await page.evaluate(() => window.__DELETE_COMMAND_CALLS__), []);
      assert.deepEqual(pageErrors, []);

      results.push({
        viewport: `${viewport.width}x${viewport.height}`,
        deleteEntries: 1,
        menuPositionDelta: { x: menuAfter.x - menuBefore.x, y: menuAfter.y - menuBefore.y },
        deleteItemPositionDelta: { x: itemAfter.x - itemBefore.x, y: itemAfter.y - itemBefore.y },
        deleteRequests: 0,
      });
      await page.close();
    }
    // Also verify the two-click confirmation flow inside the same Chromium instance:
    // click #1 arms red confirm -> 50ms accidental bounce ignored -> ~260ms click (even inside browser 500ms dblclick window) triggers deletion immediately.
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const pageErrors = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await page.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script>
        window.__MENU_FIXTURE__ = { id: ${JSON.stringify(sessionId)}, x: 24, y: 200, closeCalls: 0 };
        window.__DELETE_COMMAND_CALLS__ = [];
        window.__PI_ENH_GET_SESSION_ROW_STATE__ = () => ({ pinned: false, unread: false, color: "" });
        window.__PI_ENH_SESSION_ROW_COMMAND__ = (...args) => new Promise((resolve) => {
          window.__DELETE_COMMAND_CALLS__.push(args);
          window.__RESOLVE_DELETE__ = () => resolve(true);
        });
      </script><script>${bundle.outputFiles[0].text}</script></body></html>`);

      const deleteItem = page.locator('[data-action="delete"]');
      await deleteItem.waitFor({ state: "visible" });
      const box = await deleteItem.boundingBox();
      assert.ok(box);
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;

      await page.mouse.click(cx, cy);
      await page.waitForFunction(() => document.querySelector('[data-action="delete"]')?.classList.contains("is-confirming"));
      assert.deepEqual(await page.evaluate(() => window.__DELETE_COMMAND_CALLS__), []);

      await page.waitForTimeout(50);
      await page.mouse.click(cx, cy);
      assert.deepEqual(await page.evaluate(() => window.__DELETE_COMMAND_CALLS__), []);

      await page.waitForTimeout(240);
      await page.mouse.click(cx, cy);
      await page.waitForFunction(() => Array.isArray(window.__DELETE_COMMAND_CALLS__) && window.__DELETE_COMMAND_CALLS__.length === 1);
      assert.deepEqual(await page.evaluate(() => window.__DELETE_COMMAND_CALLS__), [[sessionId, "delete"]]);
      assert.match(await deleteItem.textContent(), /正在删除…/);
      assert.equal(await deleteItem.evaluate(el => el.classList.contains("is-confirming")), true);

      await page.evaluate(() => window.__RESOLVE_DELETE__?.());
      await page.waitForFunction(() => window.__MENU_FIXTURE__.closeCalls === 1);
      assert.deepEqual(pageErrors, []);
      await page.close();
    }
    process.stdout.write(`${JSON.stringify({ status: "passed", fixture: "synthetic Pi session", results })}\n`);
  } finally {
    await browser.close();
  }
});
