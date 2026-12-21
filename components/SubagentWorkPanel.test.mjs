import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".css")) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: "export default {};" };
  },
});

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { SubagentWorkPanel } = await jiti.import("./SubagentWorkPanel.tsx");

const sessions = [
  {
    path: "/tmp/sub-run.jsonl",
    id: "sub-run",
    cwd: "/workspace",
    created: "2026-12-01T00:00:00Z",
    modified: "2026-12-01T00:01:00Z",
    messageCount: 3,
    firstMessage: "run",
    relation: { kind: "subagent", parentSessionId: "root", profile: "worker", description: "修复顶栏 Token 金额遮挡", status: "running" },
  },
  {
    path: "/tmp/sub-done.jsonl",
    id: "sub-done",
    cwd: "/workspace",
    created: "2026-12-01T00:00:00Z",
    modified: "2026-12-01T00:00:30Z",
    messageCount: 2,
    firstMessage: "done",
    relation: { kind: "subagent", parentSessionId: "root", profile: "worker", description: "已完成任务", status: "completed" },
  },
];

test("SubagentWorkPanel renders normal-chat entry cards instead of raw tool payloads", () => {
  const html = renderToStaticMarkup(React.createElement(SubagentWorkPanel, {
    subagents: sessions,
    runningSessionIds: new Set(["sub-run"]),
    selectedSessionId: "sub-run",
    onOpenSession: () => {},
    embedded: true,
    locale: "zh-CN",
  }));
  assert.match(html, /data-subagent-work-panel="true"/);
  assert.match(html, /data-subagent-work-card="sub-run"/);
  assert.match(html, /data-subagent-open-session="true"/);
  assert.match(html, /data-subagent-work-hint="true"/);
  assert.match(html, /以正常会话查看/);
  assert.match(html, /data-status-glyph="running"/);
  assert.match(html, /data-status-glyph="completed"/);
  assert.match(html, /ag-status-glyph is-running/);
  assert.match(html, /ag-status-glyph is-completed/);
  assert.doesNotMatch(html, /data-subagent-work-entry/);
  assert.doesNotMatch(html, /data-subagent-work-detail/);
});

test("SubagentWorkPanel source owns no raw payload fetching, polling, or tool output rendering", () => {
  const source = readFileSync(new URL("./SubagentWorkPanel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /fetch\(/);
  assert.doesNotMatch(source, /setInterval/);
  assert.doesNotMatch(source, /extractWorkMessages/);
  assert.doesNotMatch(source, /data-subagent-work-entry/);
  assert.doesNotMatch(source, /data-subagent-work-detail/);
  assert.doesNotMatch(source, /MarkdownBody/);
  assert.match(source, /onClick=\{\(\) => onOpenSession\?\.\(session\.id\)\}/);
  assert.match(source, /SubagentStatusGlyph/);
});
