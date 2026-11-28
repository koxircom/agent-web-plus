import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const runtimeRoot = path.resolve(process.env.AWP_ATTACHMENT_RUNTIME_ROOT || root);
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { build } = require("esbuild");
const buildRoot = process.env.AWP_ATTACHMENT_BUILD_ROOT || path.join(root, ".next");
const buildId = fs.readFileSync(path.join(buildRoot, "BUILD_ID"), "utf8").trim();
const expectedBuildId = process.env.AWP_EXPECTED_ATTACHMENT_BUILD_ID;
const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const scratchParent = path.resolve(root, "../../tmp");
const syntheticFilename = "synthetic-attachment-13.pdf";
const promptText = "只检查这份合成附件";
const pdfBytes = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n% synthetic attachment acceptance 13\n%%EOF\n",
  "ascii",
);

assert.equal(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version, "1.5.71");
assert.ok(chromiumExecutable, "PLAYWRIGHT_CHROMIUM_EXECUTABLE must point to the isolated Chromium wrapper");
assert.ok(buildId, "the supplied production Next build must have a BUILD_ID");
if (expectedBuildId) assert.equal(buildId, expectedBuildId);
if (runtimeRoot !== root) {
  for (const relative of ["components/ChatInput.tsx", "lib/file-upload-client.ts", "app/api/files/[...path]/route.ts"]) {
    assert.equal(fs.readFileSync(path.join(runtimeRoot, relative)).equals(fs.readFileSync(path.join(root, relative))), true,
      `runtime source mismatch: ${relative}`);
  }
  assert.equal(fs.readFileSync(path.join(runtimeRoot, ".next", "BUILD_ID"), "utf8").trim(), buildId);
}

function signedCookie(password) {
  const payload = `v1.${Math.floor(Date.now() / 1000) + 3600}.${crypto.randomBytes(16).toString("hex")}`;
  const signature = crypto.createHmac("sha256", password).update(`pi-web-session:${payload}`).digest("hex");
  return `${payload}.${signature}`;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function productionCss() {
  const cssDir = path.join(buildRoot, "static/css");
  const files = fs.readdirSync(cssDir).filter(name => name.endsWith(".css")).sort();
  assert.ok(files.length, `production CSS must exist under ${cssDir}`);
  return files.map(name => fs.readFileSync(path.join(cssDir, name), "utf8")).join("\n");
}

async function buildChatInputBundle() {
  const contents = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { ChatInput } from "./components/ChatInput";
    import { I18nProvider } from "./hooks/useI18n";
    window.__attachment13Sends = [];
    window.__mountAttachment13 = (cwd) => createRoot(document.getElementById("root")).render(
      React.createElement(I18nProvider, { initialLocale: "zh-CN" },
        React.createElement("main", { style: { maxWidth: 920, margin: "40px auto" } },
          React.createElement(ChatInput, {
            cwd,
            draftKey: "synthetic-attachment-13",
            executionEngine: "pi",
            isStreaming: false,
            model: { provider: "openai", modelId: "gpt-6.1-sol" },
            onSend: (message, images) => window.__attachment13Sends.push({ message, imageCount: images?.length ?? 0 }),
            onAbort: () => {},
          }),
        ),
      ),
    );
  `;
  const result = await build({
    stdin: { contents, resolveDir: root, loader: "tsx" },
    bundle: true,
    write: false,
    outdir: "attachment-13-browser-bundle",
    platform: "browser",
    format: "iife",
    tsconfig: path.join(root, "tsconfig.json"),
    jsx: "automatic",
    target: "es2022",
    alias: { "@": root, "server-only": "next/dist/compiled/server-only/empty.js" },
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "empty", ".ttf": "dataurl", ".woff": "dataurl", ".woff2": "dataurl", ".svg": "text", ".png": "dataurl" },
    logLevel: "silent",
  });
  const javascript = result.outputFiles.find(file => file.path.endsWith(".js"));
  assert.ok(javascript, "esbuild must produce the real ChatInput bundle");
  return javascript.text;
}

function encodePath(filePath) {
  return filePath.replace(/\\/g, "/").split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

function acceptanceHtml(bundle, css, cwd) {
  return `<!doctype html>
    <html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Synthetic attachment upload acceptance</title><style>${css}\nbody{margin:0;background:#18181b;color:#f4f4f5;font:14px sans-serif}</style>
    </head><body><div id="root"></div><script>${bundle}</script><script>window.__mountAttachment13(${JSON.stringify(cwd)})</script></body></html>`;
}

async function waitForNext(child, origin) {
  let log = "";
  child.stdout.on("data", chunk => { log = (log + chunk).slice(-8000); });
  child.stderr.on("data", chunk => { log = (log + chunk).slice(-8000); });
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) throw new Error(`Next exited before ready (build ${buildId}):\n${log}`);
    try {
      const response = await fetch(`${origin}/login`);
      if (response.ok) return log;
    } catch { /* The local Next server is still starting. */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Next did not become ready (build ${buildId}):\n${log}`);
}

async function run() {
  const bundle = await buildChatInputBundle();
  const css = productionCss();
  fs.mkdirSync(scratchParent, { recursive: true, mode: 0o700 });
  const scratch = fs.mkdtempSync(path.join(scratchParent, "awp-attachment-13-"));
  const home = path.join(scratch, "home");
  const agentDir = path.join(scratch, "agent");
  const stateDir = path.join(scratch, "state");
  const tempDir = path.join(scratch, "tmp");
  const cwdName = `pi-cwd-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  const cwd = path.join(home, cwdName);
  for (const dir of [home, agentDir, stateDir, tempDir, path.join(scratch, "diagnostics")]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.mkdirSync(cwd, { mode: 0o700 });

  let browser;
  let child;
  let origin;
  let serverLog = "";
  const allowedApiCalls = [];
  const blockedApiCalls = [];
  const externalRequests = [];
  const pageErrors = [];
  const password = crypto.randomUUID();
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;

  try {
    const env = {
      PATH: process.env.PATH || "/usr/bin:/bin",
      ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}),
      NODE_ENV: "production",
      PORT: String(port),
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_CACHE_HOME: path.join(home, ".cache"),
      XDG_STATE_HOME: path.join(home, ".local", "state"),
      TMPDIR: tempDir,
      PI_CODING_AGENT_DIR: agentDir,
      PI_AGENT_DIR: agentDir,
      PI_WEB_DIAGNOSTICS_DIR: path.join(scratch, "diagnostics"),
      PI_WEB_WORKGROUP_STATE_DIR: stateDir,
      PI_WEB_PROMPT_STATE_DIR: stateDir,
      PI_WEB_PASSWORD: password,
      PI_OFFLINE: "1",
      PI_WEB_MAINTENANCE_HOLD: "1",
      PI_WEB_LOCAL_CODEX_AUTOSTART: "0",
      NEXT_TELEMETRY_DISABLED: "1",
    };
    child = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
      cwd: runtimeRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    serverLog = await waitForNext(child, origin);

    browser = await chromium.launch({ executablePath: chromiumExecutable, headless: true, args: ["--no-sandbox"] });
    const context = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1124, height: 768 },
      serviceWorkers: "block",
    });
    await context.addCookies([{ name: "pi_web_session", value: signedCookie(password), url: origin }]);
    const html = acceptanceHtml(bundle, css, cwd);
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) {
        externalRequests.push(url.origin);
        await route.abort("blockedbyclient");
        return;
      }
      if (url.pathname === "/__acceptance/attachment-13") {
        await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
        return;
      }
      if (url.pathname.startsWith("/api/files/")) {
        const type = url.searchParams.get("type");
        const isUploadCheck = request.method() === "POST" && type === "upload-check";
        const isUpload = request.method() === "POST" && type === "upload" && url.searchParams.get("conflict") === "error";
        const isReadback = request.method() === "GET" && type === "download";
        if (isUploadCheck || isUpload || isReadback) {
          allowedApiCalls.push({ method: request.method(), path: url.pathname, type });
          await route.continue();
          return;
        }
      }
      if (url.pathname === "/api/cwd/browse" && request.method() === "POST" && url.searchParams.get("engine") === "pi") {
        let body = null;
        try { body = request.postDataJSON(); } catch { /* The final assertion identifies an unexpected body. */ }
        if (body?.path === cwd && body?.name === ".pi-uploads") {
          allowedApiCalls.push({ method: "POST", path: url.pathname, type: "create-upload-directory" });
          await route.continue();
          return;
        }
      }
      if (url.pathname.startsWith("/api/")) {
        blockedApiCalls.push({ method: request.method(), path: url.pathname });
      }
      await route.abort("blockedbyclient");
    });

    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.stack || error.message));
    await page.goto(`${origin}/__acceptance/attachment-13`, { waitUntil: "domcontentloaded" });
    await page.locator("textarea.chat-input-textarea").waitFor({ state: "visible" });
    await page.evaluate(() => {
      window.__PI_ENH_OPEN_COMPOSER_ADD_MENU__ = anchor => {
        const host = anchor.closest("[data-pi-native-composer-host]");
        if (!host) return false;
        const menu = document.createElement("div");
        menu.setAttribute("role", "menu");
        menu.setAttribute("aria-label", "隔离测试附件菜单桥接");
        const item = document.createElement("button");
        item.type = "button";
        item.textContent = "添加文件";
        item.addEventListener("click", () => {
          menu.remove();
          host.querySelector('input[data-pi-document-picker]')?.click();
        });
        menu.append(item);
        document.body.append(menu);
        return true;
      };
    });

    await page.getByRole("button", { name: "打开附件与模式菜单" }).click();
    await page.getByRole("menu", { name: "隔离测试附件菜单桥接" }).getByRole("button", { name: "添加文件" }).click();
    await page.locator('input[data-pi-document-picker]').setInputFiles({
      name: syntheticFilename,
      mimeType: "application/pdf",
      buffer: pdfBytes,
    });

    const card = page.locator('[data-testid="composer-file-card"]');
    await card.waitFor({ state: "visible", timeout: 20_000 });
    await page.waitForFunction(() => {
      const text = document.querySelector('[data-testid="composer-file-card"]')?.textContent || "";
      return text.includes("synthetic-attachment-13.pdf") && !text.includes("上传中...") && !text.includes("重试上传");
    }, null, { timeout: 20_000 });
    const cardText = await card.textContent();
    assert.match(cardText || "", /synthetic-attachment-13\.pdf/);

    const uploadedCall = allowedApiCalls.find(call => call.method === "POST" && call.type === "upload");
    assert.ok(uploadedCall, "ChatInput must POST the file to the real Next upload route");
    const targetDirectory = path.join(cwd, ".pi-uploads");
    assert.equal(fs.realpathSync(targetDirectory), targetDirectory);
    const uploadedNames = fs.readdirSync(targetDirectory);
    assert.equal(uploadedNames.length, 1, "the isolated upload directory must contain only the selected synthetic file");
    const safeFilename = uploadedNames[0];
    assert.match(safeFilename, /^\.pi-upload-[a-z0-9]+-[a-z0-9]+-synthetic-attachment-13\.pdf$/,
      "the uploaded name must use the client's collision-safe prefix");

    const targetFile = path.join(targetDirectory, safeFilename);
    assert.equal(fs.realpathSync(path.dirname(targetFile)), targetDirectory);
    assert.equal(fs.readFileSync(targetFile).equals(pdfBytes), true, "the real upload route must persist the exact synthetic bytes");

    const downloadUrl = `/api/files/${encodePath(targetFile)}?type=download&engine=pi`;
    const browserReadback = await page.evaluate(async url => {
      const response = await fetch(url);
      return { status: response.status, bytes: Array.from(new Uint8Array(await response.arrayBuffer())) };
    }, downloadUrl);
    assert.equal(browserReadback.status, 200, "the real Next download route must read the uploaded file");
    assert.deepEqual(Buffer.from(browserReadback.bytes), pdfBytes, "browser readback must match the selected file byte for byte");

    await page.locator("textarea.chat-input-textarea").fill(promptText);
    await page.getByRole("button", { name: "发送" }).click();
    await page.waitForFunction(() => window.__attachment13Sends?.length === 1, null, { timeout: 10_000 });
    const sends = await page.evaluate(() => window.__attachment13Sends);
    assert.equal(sends.length, 1, "the local downstream mock must receive exactly one synthetic prompt");
    assert.match(sends[0].message, /^只检查这份合成附件\n\n\[附件: synthetic-attachment-13\.pdf \(@\.pi-uploads\/.+synthetic-attachment-13\.pdf\)\]$/);
    assert.equal(sends[0].imageCount, 0);
    assert.equal(await card.count(), 0, "ChatInput must clear the attachment after local send acceptance");
    assert.equal(await page.locator("textarea.chat-input-textarea").inputValue(), "");
    assert.equal(allowedApiCalls.some(call => call.path.startsWith("/api/agent/")), false);
    assert.equal(blockedApiCalls.some(call => call.path.startsWith("/api/agent/")), false,
      "the mounted ChatInput must not attempt a real Agent API request");
    assert.deepEqual(externalRequests, [], "browser traffic must remain on the loopback origin");
    assert.deepEqual(pageErrors, [], "the real ChatInput bundle must not raise browser exceptions");

    console.log(JSON.stringify({
      status: "passed",
      version: "1.5.71",
      buildId,
      scope: "real-chatinput-real-next-upload-and-download-local-send-callback",
      syntheticCwd: cwd,
      browserFileSelection: "Playwright locator.setInputFiles on the real ChatInput document input; not a native OS dialog or physical-device test",
      menuBoundary: "isolated fixture bridge to the production ChatInput menu handoff",
      uploadBytes: pdfBytes.length,
      backendReadbackByteEqual: true,
      sentSyntheticPrompt: true,
      realAgentRequests: 0,
      allowedApiCalls,
      blockedApiCalls,
      externalRequests,
      pageErrors,
      serverLog: serverLog.replaceAll(password, "[redacted]"),
    }, null, 2));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        new Promise(resolve => child.once("exit", resolve)),
        new Promise(resolve => setTimeout(resolve, 3_000)),
      ]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

await run();
