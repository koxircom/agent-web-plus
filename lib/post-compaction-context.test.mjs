import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  detectPostCompactionContext,
  resolvePostCompactionContextUsage,
  formatPostCompactionContextReason,
  formatPostCompactionEstimateNote,
} = await jiti.import("./post-compaction-context.ts");
const { computeSessionStats } = await jiti.import("../hooks/use-agent-session/session-stats-and-cache.ts");
const { SessionUsageSummary } = await jiti.import("../components/SessionUsageSummary.tsx");

test("detectPostCompactionContext estimates post-compaction tokens from summary + kept messages", () => {
  const branch = [
    { id: "old-1", type: "message", message: { role: "user", content: "old dropped message ".repeat(200) } },
    { id: "kept-1", type: "message", message: { role: "user", content: "保留的用户消息：继续规划 GLB 整流器询价单" } },
    {
      id: "kept-2",
      type: "message",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "好的，正在整理清单。" }, { type: "toolCall", name: "read_file", arguments: { path: "odoo/models.py" } }],
        usage: { input: 1000, output: 200, totalTokens: 1200 },
      },
    },
    {
      id: "cmp-1",
      type: "compaction",
      tokensBefore: 509900,
      firstKeptEntryId: "kept-1",
      summary: "Summary of previous work. ".repeat(120) + "上下文摘要包含关键结论。".repeat(80),
    },
    { type: "model_change", provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" },
    { id: "post-1", type: "message", message: { role: "user", content: "下一步做什么？" } },
  ];
  const info = detectPostCompactionContext(branch);
  assert.equal(info?.postCompaction, true);
  assert.equal(info?.compactedFromTokens, 509900);
  assert.equal(info?.isEstimate, true);
  assert.ok(typeof info?.estimatedTokensAfter === "number" && info.estimatedTokensAfter > 1000);
  assert.ok(info.estimatedTokensAfter < 509900);

  const resolved = resolvePostCompactionContextUsage(
    { tokens: null, percent: null, contextWindow: 600000 },
    branch,
  );
  assert.equal(resolved.postCompaction, true);
  assert.equal(resolved.isEstimate, true);
  assert.equal(resolved.compactedFromTokens, 509900);
  assert.equal(resolved.tokens, info.estimatedTokensAfter);
  assert.ok(resolved.percent !== null && resolved.percent > 0 && resolved.percent < 100);
  assert.equal(
    formatPostCompactionEstimateNote(509900),
    "刚压缩估算；压缩前 509.9K，下次模型调用后更新精确值",
  );
});

test("resolvePostCompactionContextUsage prefers exact tokensAfter and clamps to contextWindow", () => {
  const exactBranch = [
    { type: "compaction", tokensBefore: 509900, tokensAfter: 42500, summary: "short" },
  ];
  const exact = resolvePostCompactionContextUsage(
    { tokens: null, percent: null, contextWindow: 600000 },
    exactBranch,
  );
  assert.equal(exact.tokens, 42500);
  assert.equal(exact.isEstimate, false);
  assert.ok(Math.abs((exact.percent ?? 0) - (42500 / 600000) * 100) < 1e-6);

  const oversized = resolvePostCompactionContextUsage(
    { tokens: null, percent: null, contextWindow: 1000 },
    [{ type: "compaction", tokensBefore: 5000, summary: "a".repeat(20000) }],
  );
  assert.equal(oversized.tokens, 1000);
  assert.equal(oversized.percent, 100);
  assert.equal(oversized.isEstimate, true);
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
    { type: "compaction", tokensBefore: 400871, summary: "summary" },
    { type: "message", message: { role: "user", content: "continue" } },
    { type: "message", message: { role: "assistant", stopReason: "stop", usage: { input: 82000, output: 1200, totalTokens: 83200 } } },
  ];
  assert.equal(detectPostCompactionContext(branch), null);
  const unchanged = resolvePostCompactionContextUsage(
    { tokens: 83200, percent: (83200 / 600000) * 100, contextWindow: 600000 },
    branch,
  );
  assert.equal(unchanged.tokens, 83200);
  assert.equal(unchanged.postCompaction, undefined);
  assert.equal(unchanged.isEstimate, undefined);
});

test("detectPostCompactionContext returns null when branch has no compaction", () => {
  assert.equal(detectPostCompactionContext([]), null);
  assert.equal(detectPostCompactionContext([{ type: "message", message: { role: "user" } }]), null);
  assert.equal(formatPostCompactionContextReason(null), "刚完成上下文压缩，下一次模型调用后更新实时占用。");
});

test("SessionUsageSummary renders solid 17x17 progress arc and estimate note right after compaction", () => {
  const estCtx = {
    tokens: 42500,
    contextWindow: 600000,
    percent: (42500 / 600000) * 100,
    postCompaction: true,
    compactedFromTokens: 509900,
    isEstimate: true,
  };
  const stats = computeSessionStats({
    sessionId: "s-compact-est",
    executionEngine: "pi",
    data: {
      sessionId: "s-compact-est",
      context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false, thinkingLevel: "high", model: null },
      leafId: null,
      stats: {
        userMessages: 8,
        assistantMessages: 418,
        toolCalls: 453,
        toolResults: 453,
        totalMessages: 882,
        tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
        cost: 1.64,
      },
    },
    messages: [],
    sessionStatsOverride: null,
    contextUsage: estCtx,
    contextUsageUnavailable: null,
  });
  assert.equal(
    stats?.contextUsageUnavailableReason,
    "刚压缩估算；压缩前 509.9K，下次模型调用后更新精确值",
  );
  const html = renderToStaticMarkup(
    React.createElement(SessionUsageSummary, {
      usage: { tokens: stats.tokens, contextUsage: estCtx },
      contextUsageUnavailableReason: stats.contextUsageUnavailableReason,
    }),
  );
  assert.match(html, /width="17" height="17"/);
  assert.match(html, /class="session-usage-ring-arc"/);
  assert.doesNotMatch(html, /stroke-dasharray="2\.5 2\.5"/);
  assert.match(html, /~42\.5k \/ 600k/i);
  assert.match(html, /7\.1%/);
  assert.match(html, /刚压缩估算；压缩前 509\.9K，下次模型调用后更新精确值/);
});

test("SessionUsageSummary falls back cleanly to post-compaction label when no summary/messages exist", () => {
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
  assert.match(html, /上下文 已压缩 \/ 600k/i);
  assert.match(html, /刚完成上下文压缩（压缩前 513\.8K）/);
});

test("AppShellTopBar formats post-compaction estimate note in session info modal", () => {
  const topbar = readFileSync(new URL("../components/app-shell/AppShellTopBar.tsx", import.meta.url), "utf8");
  assert.match(topbar, /formatPostCompactionEstimateNote/);
  assert.match(topbar, /ctx\.postCompaction && ctx\.isEstimate/);
  assert.match(topbar, /~?\$\{formatCompactTokens\(ctx\.tokens\)\}/);
});
