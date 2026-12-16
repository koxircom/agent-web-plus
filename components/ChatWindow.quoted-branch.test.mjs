import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("offers compact quoting controls and sends branch questions through the main chat", async () => {
  const chatSource = (await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8") + "\n" + await readFile(new URL("./chat-window/chat-render-plans.ts", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("./chat-window/QuoteSelectionToolbar.tsx", import.meta.url), "utf8") + "\n" + await readFile(new URL("./chat-window/useChatWindowSwarmAndStats.ts", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("./chat-window/useChatWindowScrollAndHistory.ts", import.meta.url), "utf8"));
  const shellSource = [
    await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8"),
    await readFile(new URL("./app-shell/AppShellChatWindowArea.tsx", import.meta.url), "utf8"),
    await readFile(new URL("./app-shell/AppShellSidebar.tsx", import.meta.url), "utf8"),
  ].join("\n");

  assert.match(chatSource, /document\.addEventListener\("selectionchange", scheduleSelection\)/);
  assert.match(chatSource, /closest<HTMLElement>\("\[data-message-role=/);
  assert.match(chatSource, /chatInputRef\?\.current\?\.insertText\(buildQuotedSelection/);
  assert.match(chatSource, /onAskInNewChat\([\s\S]*?sourceSessionId,[\s\S]*?quotedSelection\.sourceEntryId/);
  assert.match(shellSource, /type: "fork_branch"/);
  assert.match(shellSource, /initialPrompt=\{pendingQuotePrompt\?\.sessionId === selectedSession\?\.id/);
  assert.equal((shellSource.match(/<ChatWindow\b/g) ?? []).length, 1);
  assert.match(chatSource, /onInitialPromptConsumed\?\.\(\);\s*void handleSend\(initialPrompt\)/);
  assert.match(chatSource, /role=\{quoteInputOpen \? "dialog" : "toolbar"\}/);
});

test("keeps the selection toolbar above the session sidebar", async () => {
  const chatSource = (await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8") + "\n" + await readFile(new URL("./chat-window/chat-render-plans.ts", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("./chat-window/QuoteSelectionToolbar.tsx", import.meta.url), "utf8") + "\n" + await readFile(new URL("./chat-window/useChatWindowSwarmAndStats.ts", import.meta.url), "utf8"));
  const shellSource = [
    await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8"),
    await readFile(new URL("./app-shell/AppShellChatWindowArea.tsx", import.meta.url), "utf8"),
    await readFile(new URL("./app-shell/AppShellSidebar.tsx", import.meta.url), "utf8"),
  ].join("\n");

  const toolbar = chatSource.match(/role=\{quoteInputOpen \? "dialog" : "toolbar"\}[\s\S]*?zIndex:\s*(\d+)/);
  const sidebar = shellSource.match(/id="session-sidebar"[\s\S]*?zIndex:\s*(\d+)/);

  assert.ok(toolbar, "expected quote toolbar z-index");
  assert.ok(sidebar, "expected session sidebar z-index");
  assert.ok(
    Number(toolbar[1]) > Number(sidebar[1]),
    `quote toolbar z-index ${toolbar[1]} should be above session sidebar z-index ${sidebar[1]}`,
  );
});
