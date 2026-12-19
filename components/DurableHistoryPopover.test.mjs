import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: { "@": projectRoot },
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n.tsx");
const { DurableHistoryPopoverBody } = await jiti.import("./DurableHistoryPopover.tsx");

test("DurableHistoryPopoverBody renders status/queue tab with task abort controls and history tab trigger", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { initialLocale: "zh-CN" },
      React.createElement(DurableHistoryPopoverBody, {
        sessionId: "sess-dur-1",
        loading: false,
        reloading: false,
        actionBusyKey: null,
        feedback: null,
        data: {
          running: true,
          healthy: true,
          transport: "unix",
          storage: "sqlite",
          summary: "MCP 1/3 · Skills 2",
          tasks: [
            {
              id: 17,
              kind: "agent-turn",
              sessionId: "sess-dur-1",
              conversationId: 4,
              status: "running",
              phase: "tool_exec",
              abortRequested: false,
            },
          ],
          activeTasks: 1,
          recentRuns: [
            {
              runId: "run-1",
              sessionId: "sess-dur-1",
              turnId: "t-1",
              mode: "durable",
              status: "interrupted",
              startedAt: 1700000000000,
              updatedAt: 1700000005000,
              promptSummary: "执行全量回归",
              restartChainCount: 1,
              inFlightToolCount: 0,
            },
          ],
          globalRecentRuns: [],
        },
        onRefresh() {},
        onReloadCapabilities() {},
        onRunAction() {},
      }),
    ),
  );

  assert.match(html, /data-pi-durable-tab="status"/);
  assert.match(html, /data-pi-durable-tab="history"/);
  assert.match(html, /data-pi-durable-task-id="17"/);
  assert.match(html, /data-pi-durable-abort-task="17"/);
  assert.match(html, /data-pi-durable-reload-btn="true"/);
  assert.match(html, /data-pi-durable-refresh-btn="true"/);
});

test("ChatInput lazy-loads DurableHistoryPopover via next/dynamic without static import", () => {
  const ci = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
  const lazy = readFileSync(new URL("./chat-input/ChatInputLazyControls.tsx", import.meta.url), "utf8");
  const durableCtrl = readFileSync(new URL("./chat-input/ChatInputDurableControl.tsx", import.meta.url), "utf8");
  assert.match(lazy, /dynamic\(\s*\(\)\s*=>\s*import\(["']\.\.\/DurableHistoryPopover["']\)/);
  assert.doesNotMatch(ci, /^import\s+[^;]*from\s+["'](?:\.\.?\/)*DurableHistoryPopover["']/m);
  assert.doesNotMatch(durableCtrl, /^import\s+[^;]*from\s+["'](?:\.\.?\/)*DurableHistoryPopover["']/m);
});
