import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const scratch = fs.mkdtempSync(path.join(root, "tmp", "ui-acceptance-21-22-39-"));
const password = crypto.randomUUID();
const sid = "codex:01901234-5678-7000-8000-000000000001";
const id = "codex-request:fixture:question";
const model = { provider: "codex", modelId: "gpt-6.1-sol", id: "gpt-6.1-sol" };
const cases = [
  { width: 320, height: 568, label: "narrow-mobile" },
  { width: 853, height: 595, label: "compact-desktop" },
];
let port;
let origin;
let active = false;
let allowDefer = true;
let answerPosts = 0;
let dismissPosts = 0;
let promptMessages = [];
let child;
let browser;
let serverLog = "";
const pageErrors = [];
const externalRequests = [];
const results = [];

function question() {
  return {
    type: "extension_ui_request",
    id,
    method: "input",
    title: "隔离测试问题",
    allowDefer,
    askUser: {
      toolCallId: "fixture",
      question: "隔离测试问题",
      options: [],
      draftAnswer: "合成初始草稿",
      allowFreeform: true,
      allowMultiple: false,
      allowComment: false,
    },
  };
}

const pending = () => active ? [question()] : [];

async function fixture(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin) {
    externalRequests.push(url.origin);
    return route.abort("blockedbyclient");
  }
  const json = (data, status = 200) => route.fulfill({ status, json: data });
  const success = data => json({ success: true, data });
  if (!url.pathname.startsWith("/api/")) return route.continue();

  const agent = url.pathname.match(/^\/api\/agent\/([^/]+)(\/events|\/lease)?$/);
  if (agent) {
    if (agent[2] === "/lease") return success({});
    if (agent[2] === "/events") {
      return route.fulfill({
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify({ type: "connected", isStreaming: false, pendingExtensionUiIds: pending().map(item => item.id) })}\n\n`,
      });
    }
    if (request.method() === "GET") {
      if (url.searchParams.has("interactions")) return json({ pendingExtensionUiRequests: pending(), uncommittedPrompts: [] });
      if (url.searchParams.has("inbox")) return json({ uncommittedPrompts: [] });
      return json({ running: false, runtimeAlive: true, state: { isStreaming: false, isPromptRunning: false, model, thinkingLevel: "high", queuedMessages: { steering: [], followUp: [] } } });
    }
    const body = request.postDataJSON() || {};
    if (body.type === "prompt") {
      promptMessages.push(body.message);
      return success({});
    }
    if (body.type === "extension_ui_response") {
      answerPosts++;
      return json({ error: "reply outcome unknown" }, 503);
    }
    if (body.type === "extension_ui_dismiss") {
      dismissPosts++;
      assert.equal(body.id, id);
      active = false;
      return success({ id, status: "closed" });
    }
    if (body.type === "get_tools" || body.type === "get_commands") return success([]);
    return success({});
  }

  if (url.pathname.startsWith("/api/sessions/") && url.pathname.endsWith("/state")) {
    return json({ runtimeAlive: true, pendingExtensionUiRequests: pending() });
  }
  if (url.pathname.startsWith("/api/sessions/")) {
    return json({ sessionId: sid, tree: [], leafId: null, totalActiveMs: 0, context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false, thinkingLevel: "high", model } });
  }
  if (url.pathname === "/api/sessions") {
    return json({ sessions: [{ id: sid, path: "/fixture", cwd: "/fixture", name: "隔离会话", firstMessage: "隔离验收", created: "2026-01-01", modified: "2026-01-01", messageCount: 0 }] });
  }
  if (url.pathname === "/api/agent/running") {
    return json({ runningSessionIds: [], completionNotificationSuppressedSessionIds: [], interactionState: { version: 1, sessions: active ? [{ sessionId: sid, pendingRequests: [{ id, method: "input" }] }] : [] } });
  }
  if (url.pathname === "/api/models") return json({ models: {}, modelList: [], defaultModel: model });
  if (url.pathname === "/api/execution-engines") return json({ defaultEngine: "codex", codex: { enabled: true, url: `${origin}/fixture` } });
  if (url.pathname === "/api/execution-engines/check") return json({ connected: true, projects: [{ cwd: "/fixture" }] });
  if (url.pathname === "/api/enhancement-state") return route.fulfill({ status: 200, headers: { "x-pi-enhancement-state": "absent" } });
  return json({ success: true, data: {}, skills: [], tools: [], models: [], sessions: [], projects: [] });
}

function signedCookie() {
  const token = `v1.${Math.floor(Date.now() / 1000) + 3600}.${crypto.randomBytes(16).toString("hex")}`;
  const signature = crypto.createHmac("sha256", password).update(`pi-web-session:${token}`).digest("hex");
  return `${token}.${signature}`;
}

try {
  if (!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    throw new Error("PLAYWRIGHT_CHROMIUM_EXECUTABLE must point to the supplied chromium-wrapper");
  }
  port = await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
  origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: root,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: scratch,
      PI_AGENT_DIR: scratch,
      PI_WEB_PASSWORD: password,
      NEXT_TELEMETRY_DISABLED: "1",
      PI_WEB_MAINTENANCE_HOLD: "1",
      PI_WEB_LOCAL_CODEX_AUTOSTART: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", chunk => { serverLog += chunk; });
  child.stderr.on("data", chunk => { serverLog += chunk; });

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Next exited before ready:\n${serverLog}`);
    try {
      if ((await fetch(`${origin}/login`)).ok) { ready = true; break; }
    } catch { /* server is still starting */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(ready, true, `Next did not become ready:\n${serverLog}`);

  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ["--no-sandbox"] });
  for (const item of cases) {
    const context = await browser.newContext({ viewport: { width: item.width, height: item.height }, locale: "zh-CN", serviceWorkers: "block" });
    await context.addCookies([{ name: "pi_web_session", value: signedCookie(), url: origin }]);
    await context.route("**/*", fixture);
    let page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.stack || error.message));

    // #21: exercise the actual Codex composer in its icon-only send state.
    active = false;
    answerPosts = 0;
    dismissPosts = 0;
    promptMessages = [];
    await page.goto(`${origin}/?session=${encodeURIComponent(sid)}`);
    const composerInput = page.locator(".chat-composer-card textarea").first();
    await composerInput.waitFor({ timeout: 20000 });
    await composerInput.fill("纯图标发送隔离消息");
    const sendButton = page.locator(".chat-composer-card button.chat-composer-send");
    await sendButton.waitFor();
    const iconMetrics = await sendButton.evaluate(button => {
      const outer = button.getBoundingClientRect();
      const icon = button.querySelector("svg")?.getBoundingClientRect();
      return {
        buttonWidth: outer.width,
        buttonHeight: outer.height,
        iconWidth: icon?.width ?? null,
        iconHeight: icon?.height ?? null,
        centerXOffset: icon ? (icon.left + icon.width / 2) - (outer.left + outer.width / 2) : null,
        centerYOffset: icon ? (icon.top + icon.height / 2) - (outer.top + outer.height / 2) : null,
        iconOnly: button.querySelector(".chat-composer-send-label") === null,
        outsideViewport: outer.left < 0 || outer.right > innerWidth || outer.top < 0 || outer.bottom > innerHeight,
      };
    });
    assert.equal(iconMetrics.buttonWidth, 24, `${item.label}: send button width`);
    assert.equal(iconMetrics.buttonHeight, 24, `${item.label}: send button height`);
    assert.deepEqual([iconMetrics.iconWidth, iconMetrics.iconHeight], [16, 16], `${item.label}: icon size`);
    assert.equal(iconMetrics.iconOnly, true, `${item.label}: expected pure icon state`);
    assert.ok(Math.abs(iconMetrics.centerXOffset) <= 0.5, `${item.label}: icon horizontal center offset ${iconMetrics.centerXOffset}`);
    assert.ok(Math.abs(iconMetrics.centerYOffset) <= 0.5, `${item.label}: icon vertical center offset ${iconMetrics.centerYOffset}`);
    assert.equal(iconMetrics.outsideViewport, false, `${item.label}: send button is clipped`);

    const promptResponse = page.waitForResponse(response => {
      const request = response.request();
      if (response.url() !== `${origin}/api/agent/${encodeURIComponent(sid)}` || request.method() !== "POST") return false;
      try { return request.postDataJSON()?.type === "prompt"; } catch { return false; }
    });
    await sendButton.click();
    await promptResponse;
    await page.waitForFunction(() => document.querySelector(".chat-composer-card textarea")?.value === "");
    assert.deepEqual(promptMessages, ["纯图标发送隔离消息"], `${item.label}: synthetic send callback`);

    // #22: no close control belongs to the title row; the footer close action remains functional.
    await page.close();
    active = true;
    allowDefer = true;
    answerPosts = 0;
    dismissPosts = 0;
    page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.stack || error.message));
    await page.goto(`${origin}/?session=${encodeURIComponent(sid)}`);
    let dialog = page.getByRole("dialog", { name: "隔离测试问题" });
    await dialog.waitFor({ timeout: 20000 });
    assert.equal(await dialog.locator(".pi-native-ask-question-row button").count(), 0, `${item.label}: title row must not contain a close control`);
    assert.equal(await dialog.locator('button[aria-label*="关闭"], button[aria-label*="close" i]').count(), 0, `${item.label}: no top-right close button`);
    assert.equal(await dialog.getByRole("button", { name: "关闭", exact: true }).count(), 1, `${item.label}: footer close action remains available`);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(answerPosts, 0, `${item.label}: footer close must not submit an answer`);
    assert.equal(dismissPosts, 1, `${item.label}: footer close dismisses the synthetic request`);
    const dialogOperationCounts = { answerPosts, dismissPosts };

    // #39: resize, minimize, retain the live question and its draft, then expand again.
    await page.close();
    active = true;
    allowDefer = false;
    answerPosts = 0;
    dismissPosts = 0;
    page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.stack || error.message));
    await page.goto(`${origin}/?session=${encodeURIComponent(sid)}`);
    dialog = page.getByRole("dialog", { name: "隔离测试问题" });
    await dialog.waitFor({ timeout: 20000 });
    const draftInput = dialog.getByRole("textbox", { name: "自定义回答" });
    assert.equal(await draftInput.inputValue(), "合成初始草稿", `${item.label}: initial fixture draft rendered`);
    await dialog.evaluate(element => { window.__uiAcceptanceDialogNode = element; });
    const handle = page.getByRole("button", { name: "调整交互弹窗高度，双击最小化" });
    const content = page.locator(".pi-interaction-content");
    const handleBox = await handle.boundingBox();
    const initialHeight = (await content.boundingBox()).height;
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2 - 90, { steps: 8 });
    await page.mouse.up();
    const expandedHeight = (await content.boundingBox()).height;
    assert.ok(expandedHeight > initialHeight + 20, `${item.label}: upward drag should grow content (${initialHeight} -> ${expandedHeight})`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${item.label}: horizontal page overflow after resize`);

    await page.waitForTimeout(450);
    await handle.dblclick();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.__uiAcceptanceDialogNode?.isConnected === true), true, `${item.label}: minimize keeps dialog mounted`);
    assert.equal(await page.evaluate(() => window.__uiAcceptanceDialogNode === document.querySelector('.pi-interaction-content [role="dialog"]')), true, `${item.label}: minimize retains the same dialog node`);
    assert.equal(answerPosts, 0, `${item.label}: minimizing must not submit an answer`);
    assert.equal(dismissPosts, 0, `${item.label}: minimizing must not close the request`);
    await page.getByRole("button", { name: "展开交互弹窗" }).click();
    await dialog.waitFor();
    assert.equal(await draftInput.inputValue(), "合成初始草稿", `${item.label}: draft survives minimize/expand`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${item.label}: no page overflow after expand`);
    assert.deepEqual(pageErrors, [], `${item.label}: browser runtime errors`);
    results.push({
      viewport: item,
      iconMetrics,
      promptMessages: [...promptMessages],
      dialog: { titleRowCloseButtons: 0, footerDismisses: dialogOperationCounts.dismissPosts, answerAttempts: dialogOperationCounts.answerPosts },
      resize: { initialHeight, expandedHeight, draftPreserved: true, minimizedNodeRetained: true },
    });
    await context.close();
  }
  assert.deepEqual(externalRequests, [], "browser made no requests outside the local isolated origin");
  console.log(JSON.stringify({
    status: "passed",
    buildId: fs.readFileSync(path.join(root, ".next", "BUILD_ID"), "utf8").trim(),
    viewports: results,
    checks: ["pure-icon-send-centering", "synthetic-send-callback", "no-dialog-title-close-button", "footer-close-operation", "resize-upward", "double-click-minimize", "draft-preserved", "no-horizontal-overflow", "no-external-browser-requests"],
  }));
} catch (error) {
  if (browser) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        console.error("FIXTURE PAGE", await page.locator("body").innerText().catch(() => ""));
      }
    }
  }
  console.error("PAGE ERRORS", JSON.stringify(pageErrors));
  console.error("EXTERNAL REQUESTS BLOCKED", JSON.stringify(externalRequests));
  throw error;
} finally {
  if (browser) await browser.close();
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("exit", resolve));
  }
  fs.rmSync(scratch, { recursive: true, force: true });
}
