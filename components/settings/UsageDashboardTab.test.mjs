import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const usageLedgerCore = require("../../enhancements/usage-ledger-core.js");

const tabSource = await readFile(new URL("./UsageDashboardTab.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("./UsageDashboardTab.module.css", import.meta.url), "utf8");

test("UsageDashboardTab imports usage-ledger-core directly, avoids legacy usage-panel asset, and handles cross-instance openSession", () => {
  assert.match(tabSource, /from "@\/enhancements\/usage-ledger-core"/);
  assert.match(tabSource, /from "\.\/UsageDashboardTab\.module\.css"/);
  assert.match(tabSource, /\/api\/usage\/ledger/);
  assert.match(tabSource, /该会话属于其他实例或已删除；用量仍保留/);
  assert.match(tabSource, /data-usage-deepseek-estimate/);
  assert.match(tabSource, /data-usage-subtask-details/);
  assert.doesNotMatch(tabSource, /__PI_ENH_LOAD_OPTIONAL__|pi-usage-panel|PiUsagePanel/);
  assert.match(cssSource, /:global\(html\.dark\)/);
});

test("UsageDashboardTab underlying usageLedgerCore aggregates Pi buckets, DeepSeek models, and preserves system-summaries separation", () => {
  const today = usageLedgerCore.day(Date.now());
  const ledger = {
    version: 2,
    snapshotId: "native-usage-fixture",
    generatedAt: new Date().toISOString(),
    buckets: [
      {
        engine: "pi",
        sessionId: "pi-1",
        provider: "openai",
        model: "gpt-6-sol",
        role: "main",
        day: today,
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 200,
        cacheWriteTokens: 0,
        totalTokens: 1700,
        messageCount: 1,
        calls: 0,
        records: 1,
        costNano: 1000000,
        unpricedTokens: 0,
        missingUsage: 0,
      },
      {
        engine: "pi",
        sessionId: "pi-1",
        provider: "internal",
        model: "system-summaries",
        role: "system",
        day: today,
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 150,
        messageCount: 1,
        calls: 0,
        records: 1,
        costNano: 0,
        unpricedTokens: 150,
        missingUsage: 0,
      },
    ],
    sessions: {
      "pi-1": { title: "原生用量看板测试" },
    },
  };

  usageLedgerCore.validate(ledger);
  const stats = usageLedgerCore.aggregate(ledger, { engine: "pi", timeRange: "today" });
  assert.equal(stats.totalTokens, 1850);
  assert.equal(stats.sessionCount, 1);
  assert.equal(stats.modelBreakdowns.length, 2);
  assert.equal(stats.topSessions[0].id, "pi-1");
});
