import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");

const root = fileURLToPath(new URL("..", import.meta.url));

function loadRawSettingsCss() {
  const globals = fs
    .readFileSync(path.join(root, "app/globals.css"), "utf8")
    .replace(/^@(?:import|source)\s+[^\r\n]+$/gm, "")
    .replace(/@theme\s*\{[\s\S]*?\}\r?\n?/, "");
  const settings = fs.readFileSync(path.join(root, "app/settings.css"), "utf8");
  return `${globals}\n${settings}`;
}

const HARNESS_SOURCE = `
import React from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./hooks/useI18n";
import { SettingsPanel } from "./components/SettingsPanel";

function App() {
  return (
    <I18nProvider>
      <SettingsPanel
        cwd="/tmp/fixture"
        sessionId={null}
        initialSection="general"
        onClose={() => {}}
        onSessionReloaded={() => {}}
        quoteSelectionEnabled={false}
        onQuoteSelectionChange={() => {}}
        explorerVisible={false}
        onExplorerVisibilityChange={() => {}}
      />
    </I18nProvider>
  );
}

createRoot(document.getElementById("root")).render(<App />);
`;

test("Settings General account-security change password form validates, toggles visibility, submits, and fits all viewports", async () => {
  const [css, bundleResult] = await Promise.all([
    Promise.resolve(loadRawSettingsCss()),
    build({
      stdin: {
        contents: HARNESS_SOURCE,
        resolveDir: root,
        loader: "tsx",
      },
      bundle: true,
      write: false,
      format: "iife",
      alias: { "@": root },
      define: {
        "process.env.NODE_ENV": '"development"',
        "process.env": JSON.stringify({ NODE_ENV: "development" }),
        process: JSON.stringify({ env: { NODE_ENV: "development" } }),
      },
      plugins: [
        {
          name: "css-stub",
          setup(b) {
            b.onLoad({ filter: /\.css$/ }, () => ({
              contents: "export default new Proxy({}, { get: (_, k) => String(k) });",
              loader: "js",
            }));
          },
        },
      ],
    }),
  ]);
  const bundleJs = bundleResult.outputFiles[0].text;

  const submittedPayloads = [];
  const server = http.createServer((req, res) => {
    const reqUrl = req.url || "/";
    if (reqUrl === "/bundle.js") {
      res.setHeader("Content-Type", "application/javascript");
      res.end(bundleJs);
      return;
    }
    if (reqUrl === "/style.css") {
      res.setHeader("Content-Type", "text/css");
      res.end(css);
      return;
    }
    if (reqUrl === "/api/web-auth") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        enabled: true,
        authenticated: true,
        multiUserEnabled: true,
        user: {
          id: "pi",
          username: "pi",
          displayName: "Pi Admin",
          role: "admin",
          isLegacyAdmin: true,
        },
      }));
      return;
    }
    if (reqUrl.startsWith("/api/web-users")) {
      if (req.method === "POST") {
        let raw = "";
        req.on("data", (chunk) => { raw += chunk; });
        req.on("end", () => {
          const payload = JSON.parse(raw || "{}");
          submittedPayloads.push(payload);
          res.setHeader("Content-Type", "application/json");
          if (payload.action === "change_password" && payload.currentPassword !== "old-pass-1") {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: "当前密码不正确" }));
            return;
          }
          res.end(JSON.stringify({
            ok: true,
            user: { id: "pi", username: "pi", displayName: "Pi Admin", role: "admin", isLegacyAdmin: true },
          }));
        });
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        authEnabled: true,
        hasEnvPassword: true,
        hasLegacyPasswordOverride: false,
        multiUserEnabled: true,
        canManage: true,
        currentUser: {
          id: "pi",
          username: "pi",
          displayName: "Pi Admin",
          role: "admin",
          allowedRoots: [],
          defaultCwd: "",
          department: "",
          externalAccount: "",
          groupIds: [],
          allowedModels: [],
          allowedSkills: [],
          knowledgeScopes: ["public"],
          permissions: {},
          personalPromptRules: "",
          effectivePermissions: {
            groupNames: [],
            allowedRoots: [],
            allowedModels: [],
            allowedSkills: [],
            knowledgeScopes: ["public"],
            allModels: true,
            allSkills: true,
            permissions: {
              allowTerminal: true,
              allowFileWrite: true,
              allowGit: true,
              allowSkillsView: true,
              allowPersonalMemory: true,
              allowWriteTools: true,
            },
          },
          isLegacyAdmin: true,
        },
        users: [],
        groups: [],
        knowledgeScopes: [],
        groupPresets: [],
      }));
      return;
    }
    if (reqUrl.startsWith("/api/")) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, notices: {}, groups: [], tags: [] }));
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><html lang="zh-CN" data-theme="dark" class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const errors = [];

  try {
    // 1. Desktop (1280x800, dark): validation, eye toggle, server error, and successful change
    const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
    await desktopCtx.addInitScript(() => {
      window.localStorage.setItem("pi-web:locale", "zh-CN");
      window.localStorage.setItem("pi-web:theme", "dark");
    });
    const desktopPage = await desktopCtx.newPage();
    desktopPage.on("pageerror", (err) => errors.push(err.message));
    await desktopCtx.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
    await desktopPage.goto(origin);

    const card = desktopPage.locator('[data-settings-area="account-security"]');
    await card.waitFor({ state: "visible" });
    await card.scrollIntoViewIfNeeded();
    assert.ok(await card.innerText().then((txt) => txt.includes("Pi Admin · @pi")));

    const form = desktopPage.locator('[data-web-user-change-password-form="true"]');
    const curInput = form.locator('input[name="currentPassword"]');
    const newInput = form.locator('input[name="newPassword"]');
    const confirmInput = form.locator('input[name="confirmPassword"]');
    const submitBtn = form.locator('button[type="submit"]');

    // Short password
    await curInput.fill("old-pass-1");
    await newInput.fill("123");
    await confirmInput.fill("123");
    await submitBtn.click();
    assert.equal(await form.locator('[role="alert"]').innerText(), "新密码至少需要 6 位");

    // Unchanged password
    await newInput.fill("old-pass-1");
    await confirmInput.fill("old-pass-1");
    await submitBtn.click();
    assert.equal(await form.locator('[role="alert"]').innerText(), "新密码不能与当前密码相同");

    // Mismatch password
    await newInput.fill("new-pass-2");
    await confirmInput.fill("new-pass-3");
    await submitBtn.click();
    assert.equal(await form.locator('[role="alert"]').innerText(), "两次输入的新密码不一致");

    // Visibility toggle
    const toggles = form.locator(".settings-password-toggle");
    assert.equal(await newInput.getAttribute("type"), "password");
    await toggles.nth(1).click();
    assert.equal(await newInput.getAttribute("type"), "text");
    await toggles.nth(1).click();
    assert.equal(await newInput.getAttribute("type"), "password");

    // Server current-password error
    await curInput.fill("wrong-cur");
    await newInput.fill("new-pass-2");
    await confirmInput.fill("new-pass-2");
    await submitBtn.click();
    await form.locator('[role="alert"]').waitFor({ state: "visible" });
    assert.equal(await form.locator('[role="alert"]').innerText(), "当前密码不正确");

    // Successful submit
    await curInput.fill("old-pass-1");
    await newInput.fill("new-pass-2");
    await confirmInput.fill("new-pass-2");
    await submitBtn.click();
    await form.locator('[role="status"]').waitFor({ state: "visible" });
    assert.match(await form.locator('[role="status"]').innerText(), /密码已更新/);
    assert.equal(await curInput.inputValue(), "");
    assert.equal(await newInput.inputValue(), "");
    assert.equal(await confirmInput.inputValue(), "");
    assert.deepEqual(submittedPayloads.at(-1), {
      action: "change_password",
      currentPassword: "old-pass-1",
      newPassword: "new-pass-2",
    });

    const desktopMetrics = await desktopPage.evaluate(() => {
      const fields = Array.from(document.querySelectorAll(".settings-password-field"));
      const tops = fields.map((el) => Math.round(el.getBoundingClientRect().top));
      const general = document.querySelector(".settings-general");
      return {
        fieldCount: fields.length,
        sameRow: new Set(tops).size === 1,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        generalOverflow: general ? general.scrollWidth - general.clientWidth : 0,
      };
    });
    assert.equal(desktopMetrics.fieldCount, 3);
    assert.equal(desktopMetrics.sameRow, true);
    assert.equal(desktopMetrics.docOverflow, 0);
    assert.equal(desktopMetrics.generalOverflow, 0);
    await desktopCtx.close();

    // 2. Foldable (760x844, dark) & Mobile (390x844, light): single-column stack, zero overflow
    for (const vp of [
      { name: "foldable", width: 760, height: 844, theme: "dark", expectStacked: true },
      { name: "mobile", width: 390, height: 844, theme: "light", expectStacked: true },
    ]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: "zh-CN" });
      await ctx.addInitScript((theme) => {
        window.localStorage.setItem("pi-web:locale", "zh-CN");
        window.localStorage.setItem("pi-web:theme", theme);
      }, vp.theme);
      const p = await ctx.newPage();
      p.on("pageerror", (err) => errors.push(`${vp.name}: ${err.message}`));
      await ctx.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
      await p.goto(origin);
      if (vp.theme === "light") {
        await p.evaluate(() => {
          document.documentElement.classList.remove("dark");
          document.documentElement.setAttribute("data-theme", "light");
        });
      }
      const secCard = p.locator('[data-settings-area="account-security"]');
      await secCard.waitFor({ state: "visible" });
      await secCard.scrollIntoViewIfNeeded();
      const metrics = await p.evaluate(() => {
        const fields = Array.from(document.querySelectorAll(".settings-password-field"));
        const tops = fields.map((el) => Math.round(el.getBoundingClientRect().top));
        const submitBtn = document.querySelector('[data-web-user-change-password-form="true"] button[type="submit"]');
        const general = document.querySelector(".settings-general");
        const buttonGap = fields.length === 3 && submitBtn
          ? Math.round(submitBtn.getBoundingClientRect().top - fields[2].getBoundingClientRect().bottom)
          : -1;
        return {
          distinctRows: new Set(tops).size,
          buttonGap,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          generalOverflow: general ? general.scrollWidth - general.clientWidth : 0,
        };
      });
      if (vp.expectStacked) {
        assert.equal(metrics.distinctRows, 3, `${vp.name} should stack the 3 password fields`);
      }
      assert.ok(metrics.buttonGap >= 0 && metrics.buttonGap <= 40, `${vp.name} empty status slot must not create excessive vertical gap (got ${metrics.buttonGap}px)`);
      assert.equal(metrics.docOverflow, 0, `${vp.name} must not horizontally overflow document`);
      assert.equal(metrics.generalOverflow, 0, `${vp.name} must not horizontally overflow settings pane`);
      await ctx.close();
    }

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
