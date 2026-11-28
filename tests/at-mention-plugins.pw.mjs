import assert from "node:assert/strict";
import { startNativeInputServer, runBrowserTest } from "./fixtures/native-input-browser.mjs";

if (!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
}

const requests = [];
const fallbackApiPaths = [];
const delayed = new Map();
const responseFor = (commands) => JSON.stringify({ success: true, data: { commands } });
async function waitForRequest(sessionId) {
  const deadline = Date.now() + 5000;
  while (!requests.some((request) => request.sessionId === sessionId)) {
    assert(Date.now() < deadline, `get_commands request did not reach ${sessionId}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const server = await startNativeInputServer(async (req, res, url) => {
  if (url.pathname.startsWith("/api/agent/") && req.method === "POST") {
    const sessionId = decodeURIComponent(url.pathname.slice("/api/agent/".length));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push({ sessionId, body });
    if (sessionId === "session-a") {
      await new Promise((resolve) => delayed.set(sessionId, resolve));
      if (res.destroyed || res.writableEnded) return true;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(responseFor([{ name: "skill:late-session-a", source: "skill", description: "Late response" }]));
      return true;
    }
    const commands = sessionId === "session-b"
      ? [{ name: "skill:session-b-skill", source: "skill", description: "Current session skill" }]
      : [];
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(responseFor(commands));
    return true;
  }
  if (url.pathname === "/api/file-index" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ files: ["shared.md"], truncated: false }));
    return true;
  }
  if (url.pathname.startsWith("/api/")) {
    fallbackApiPaths.push(url.pathname);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
    return true;
  }
  return false;
});

try {
  await runBrowserTest({ baseUrl: server.baseUrl, viewport: { width: 1280, height: 900 }, testFn: async (page) => {
    await page.evaluate(() => {
      window.__AT_MENTION_SETTING__ = true;
      window.__PI_ENH_IS_PLUGIN_ENABLED__ = (id) => id !== "at-mention-plugins" || window.__AT_MENTION_SETTING__;
      const root = document.getElementById("root");
      root.style.position = "fixed";
      root.style.inset = "0";
      root.style.display = "flex";
      root.style.alignItems = "flex-end";
      root.style.overflow = "visible";
      document.querySelector("[data-pi-native-composer-host]").style.position = "relative";
    });
    const input = page.locator("textarea.chat-input-textarea");
    await input.waitFor();
    const toggle = (enabled) => page.evaluate((value) => {
      window.__AT_MENTION_SETTING__ = value;
      window.dispatchEvent(new Event("pi-native-composer-preferences-change"));
    }, enabled);
    const pluginMenu = page.locator('[data-pi-at-mention-plugin-menu="true"]');

    // The menu remains a text completion; a sessionless draft must not create
    // a session just to load suggestions.
    await input.fill("@sub");
    await pluginMenu.waitFor();
    await page.getByRole("option", { name: /subagent/ }).click();
    assert.equal(await input.inputValue(), "@subagent ");
    assert.equal(requests.length, 0, "sessionless input must not call get_commands");

    // Blur closes the menu, and a real refocus/click of the unchanged token
    // must restore it without typing. Escape stays dismissed until that input.
    await input.fill("@sub");
    await pluginMenu.waitFor();
    await page.evaluate(() => {
      const target = document.createElement("button");
      target.id = "at-mention-blur-target";
      target.textContent = "focus target";
      target.style.cssText = "position:fixed;left:8px;top:8px;z-index:1000";
      document.body.append(target);
    });
    await page.locator("#at-mention-blur-target").click();
    await pluginMenu.waitFor({ state: "detached" });
    await input.focus();
    await pluginMenu.waitFor();
    await input.press("Escape");
    await pluginMenu.waitFor({ state: "detached" });
    const inputBox = await input.boundingBox();
    await input.click({ position: { x: inputBox.width - 4, y: Math.floor(inputBox.height / 2) } });
    await pluginMenu.waitFor();
    assert.equal(await input.inputValue(), "@sub", "refocusing/clicking the unchanged token restores suggestions");
    await page.locator("#at-mention-blur-target").evaluate((node) => node.remove());

    // Exercise the tap path with an actual touch-enabled Chromium context.
    const touchContext = await page.context().browser().newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      locale: "zh-CN",
    });
    try {
      const touchPage = await touchContext.newPage();
      const touchErrors = [];
      touchPage.on("pageerror", (error) => touchErrors.push(error.message));
      touchPage.on("console", (message) => { if (message.type() === "error") touchErrors.push(message.text()); });
      await touchPage.goto(server.baseUrl);
      await touchPage.waitForFunction(() => Boolean(window.__NATIVE_INPUT_API__));
      await touchPage.evaluate(() => {
        window.__AT_MENTION_SETTING__ = true;
        window.__PI_ENH_IS_PLUGIN_ENABLED__ = (id) => id !== "at-mention-plugins" || window.__AT_MENTION_SETTING__;
        const root = document.getElementById("root");
        root.style.position = "fixed";
        root.style.inset = "0";
        root.style.display = "flex";
        root.style.alignItems = "flex-end";
        root.style.overflow = "visible";
        document.querySelector("[data-pi-native-composer-host]").style.position = "relative";
      });
      const touchInput = touchPage.locator("textarea.chat-input-textarea");
      await touchInput.fill("@sub");
      await touchPage.locator('[data-pi-at-mention-plugin-menu="true"]').waitFor();
      await touchPage.getByRole("option", { name: /subagent/ }).tap();
      assert.equal(await touchInput.inputValue(), "@subagent ", "touch tap inserts plain text through the native menu");
      assert.deepEqual(touchErrors, []);
    } finally {
      await touchContext.close();
    }
    if (process.env.AT_MENTION_DIRECT_INTERACTIONS_ONLY === "1") return;

    // Keyboard selection is owned by the component and preserves native undo.
    await page.mouse.move(12, 12);
    await input.fill("@");
    await pluginMenu.waitFor();
    await input.press("ArrowDown");
    await input.press("Enter");
    assert.equal(await input.inputValue(), "@subagent ");
    await input.press("Control+z");
    await page.waitForFunction(() => document.querySelector("textarea.chat-input-textarea").value === "@");
    await input.press("Control+Shift+z");
    await page.waitForFunction(() => document.querySelector("textarea.chat-input-textarea").value === "@subagent ");

    // Mouse and keyboard both replace the full selection, including a line
    // break, while preserving text on each side of it.
    await input.fill("before @webTAIL\nselected suffix\nafter");
    await input.press("Control+Home");
    for (let i = 0; i < "before @web".length; i++) await input.press("ArrowRight");
    const selectedLength = "before @webTAIL\nselected".length - "before @web".length;
    for (let i = 0; i < selectedLength; i++) await input.press("Shift+ArrowRight");
    const selection = await input.evaluate((el) => [el.selectionStart, el.selectionEnd]);
    assert.deepEqual(selection, ["before @web".length, "before @webTAIL\nselected".length]);
    await pluginMenu.waitFor();
    await page.locator('[data-at-mention-id="web_search"]').click();
    assert.equal(await input.inputValue(), "before @web_search  suffix\nafter");

    // The registered preference event swaps the plugin menu for the existing
    // file menu and back without leaving both active.
    await input.fill("@sha");
    await pluginMenu.waitFor();
    await toggle(false);
    await page.getByRole("button", { name: "shared.md", exact: true }).waitFor();
    assert.equal(await pluginMenu.count(), 0);
    await toggle(true);
    await pluginMenu.waitFor();
    assert.equal(await page.getByRole("button", { name: "shared.md", exact: true }).count(), 0);

    // Pi dynamic skills are copied from the current session's get_commands
    // response as text suggestions only. A delayed prior-session reply cannot
    // repopulate the menu after the session and connection identity changes.
    await page.evaluate(() => window.__NATIVE_INPUT_API__.setExecutionContext({
      executionEngine: "pi", currentPromptSessionId: "session-a", connectionId: null,
    }));
    await page.waitForFunction(() => document.querySelector('[data-pi-native-composer-host="true"]')?.getAttribute("data-pi-execution-engine") === "pi");
    await input.fill("@session");
    await waitForRequest("session-a");
    assert(requests.some((request) => request.sessionId === "session-a" && request.body.type === "get_commands"));
    await page.evaluate(() => window.__NATIVE_INPUT_API__.setExecutionContext({
      executionEngine: "pi", currentPromptSessionId: "session-b", connectionId: null,
    }));
    await page.waitForFunction(() => document.querySelector('[data-pi-native-composer-host="true"]')?.getAttribute("data-pi-execution-engine") === "pi");
    await waitForRequest("session-b");
    await page.waitForFunction(() => document.querySelector('[data-at-mention-id="session-b-skill"]'));
    assert(requests.some((request) => request.sessionId === "session-b"));

    await page.evaluate(() => window.__NATIVE_INPUT_API__.setExecutionContext({
      executionEngine: "codex", currentPromptSessionId: "codex-session", connectionId: "codex-connection",
    }));
    await page.waitForFunction(() => !document.querySelector('[data-at-mention-id="session-b-skill"]'));
    const releaseLate = delayed.get("session-a");
    assert.equal(typeof releaseLate, "function", "the old Pi request must have reached its delayed responder");
    releaseLate();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('[data-at-mention-id="late-session-a"]').count(), 0);
    assert.equal(requests.some((request) => request.sessionId === "codex-session"), false, "Codex dynamic commands remain empty");

    // Composition key events are left to the IME even while the React menu is open.
    await input.fill("@sub");
    await pluginMenu.waitFor();
    await page.evaluate(() => {
      const el = document.querySelector("textarea.chat-input-textarea");
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true });
      el.dispatchEvent(event);
      window.__AT_MENTION_IME_PREVENTED__ = event.defaultPrevented;
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    assert.equal(await input.inputValue(), "@sub");
    assert.equal(await page.evaluate(() => window.__AT_MENTION_IME_PREVENTED__), false);
    assert.equal(await page.locator('[data-at-mention-id="late-session-a"]').count(), 0);
  }});
  console.log(JSON.stringify({ status: "passed", requests: requests.map(({ sessionId, body }) => ({ sessionId, type: body.type })), fallbackApiPaths: [...new Set(fallbackApiPaths)], lateResponseIgnored: true, productionWrites: 0 }));
} finally {
  delayed.get("session-a")?.();
  server.server.closeAllConnections();
  await server.close();
}
