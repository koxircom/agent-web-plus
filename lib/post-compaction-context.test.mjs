import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { detectPostCompactionContext, formatPostCompactionContextReason } = await jiti.import("./post-compaction-context.ts");
const { computeSessionStats } = await jiti.import("../hooks/use-agent-session/session-stats-and-cache.ts");
const { SessionUsageSummary } = await jiti.import("../components/SessionUsageSummary.tsx");

test("detectPostCompactionContext identifies tail compaction before any post-compaction assistant usage", () => {
  const branch = [
    { type: "message", message: { role: "assistant", stopReason: "stop", usage: { input: 1000, output: 200, totalTokens: 1200 } } },
    { type: "compaction", tokensBefore: 513767, summary: "..." },
    { type: "model_change", provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" },
  ];
  assert.deepEqual(detectPostCompactionContext(branch), {
    postCompaction: true,
    compactedFromTokens: 513767,
  });
  assert.equal(
    formatPostCompactionContextReason(513767),
    "刚完成上下文压缩（压缩前 513.8K），下一次模型调用后更新实时占用。",
  );
});

test("detectPostCompactionContext ignores aborted/error assistant entries after compaction", () => {
  const branch = [
    { type: "compaction", tokensBefore: 400871 },
    { type: "message", message: { role: "assistant", stopReason: "aborted", usage: { input: 500, totalTokens: 500 } } },
    { type: "message", message: { role: "assistant", stopReason: "error", usage: { input: 500, totalTokens: 500 } } },
  ];
  assert.deepEqual(detectPostCompactionContext(branch), {
    postCompaction: true,
    compactedFromTokens: 400871,
  });
});

test("detectPostCompactionContext returns null once a valid post-compaction assistant reply arrives", () => {
  const branch = [
    { type: "compaction", tokensBefore: 400871 },
    { type: "message", message: { role: "user", content: "continue" } },
    { type: "message", message: { role: "assistant", stopReason: "stop", usage: { input: 82000, output: 1200, totalTokens: 83200 } } },
  ];
  assert.equal(detectPostCompactionContext(branch), null);
});

test("detectPostCompactionContext returns null when branch has no compaction", () => {
  assert.equal(detectPostCompactionContext([]), null);
  assert.equal(detectPostCompactionContext([{ type: "message", message: { role: "user" } }]), null);
  assert.equal(formatPostCompactionContextReason(null), "刚完成上下文压缩，下一次模型调用后更新实时占用。");
});

test("SessionUsageSummary and computeSessionStats show post-compaction label and clear reason", () => {
  const postCtx = { tokens: null, contextWindow: 600000, percent: null, postCompaction: true, compactedFromTokens: 513767 };
  const stats = computeSessionStats({
    sessionId: "s-compact",
    executionEngine: "pi",
    data: {
      sessionId: "s-compact",
      context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false, thinkingLevel: "high", model: null },
      leafId: null,
      stats: {
        userMessages: 11,
        assistantMessages: 667,
        toolCalls: 770,
        toolResults: 769,
        totalMessages: 1449,
        tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
        cost: 2.15,
      },
    },
    messages: [],
    sessionStatsOverride: null,
    contextUsage: postCtx,
    contextUsageUnavailable: null,
  });
  assert.equal(
    stats?.contextUsageUnavailableReason,
    "刚完成上下文压缩（压缩前 513.8K），下一次模型调用后更新实时占用。",
  );
  const html = renderToStaticMarkup(
    React.createElement(SessionUsageSummary, {
      usage: { tokens: stats.tokens, contextUsage: postCtx },
      contextUsageUnavailableReason: stats.contextUsageUnavailableReason,
    }),
  );
  assert.match(html, /上下文 已压缩 \/ 600K/);
  assert.match(html, /刚完成上下文压缩（压缩前 513\.8K）/);
});
