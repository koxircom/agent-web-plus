import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  HANDOFF_CUSTOM_TYPE,
  buildThreadHandoffPackage,
  extractHandoffMetadata,
  extractThreadHandoffSummary,
  formatThreadHandoffPrompt,
  suggestHandoffTitle,
} = await jiti.import("./thread-handoff.ts");

test("extractThreadHandoffSummary extracts goal, active-branch files, completed items, pending todos, and conclusion", () => {
  const entries = [
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-12-10T01:00:00Z",
      message: { role: "user", content: "修复 `app/api/auth/route.ts` 的登录校验并补全单测" },
    },
    {
      type: "message",
      id: "a1-abandoned",
      parentId: "u1",
      timestamp: "2026-12-10T01:01:00Z",
      message: {
        role: "assistant",
        provider: "openai",
        model: "gpt-4o",
        content: [
          { type: "toolCall", toolCallId: "tc-old", toolName: "write", input: { path: "abandoned/dead.ts" } },
          { type: "text", text: "这是被回退分支的旧结论。" },
        ],
      },
    },
    {
      type: "model_change",
      id: "mc1",
      parentId: "u1",
      timestamp: "2026-12-10T01:02:00Z",
      provider: "workbuddy2api",
      modelId: "deepseek-v4.1-flash",
    },
    {
      type: "message",
      id: "a1",
      parentId: "mc1",
      timestamp: "2026-12-10T01:03:00Z",
      message: {
        role: "assistant",
        provider: "workbuddy2api",
        model: "deepseek-v4.1-flash",
        content: [
          { type: "toolCall", toolCallId: "tc1", toolName: "edit", arguments: { filePath: "lib/web-auth.ts" } },
          { type: "toolCall", toolCallId: "tc2", toolName: "bash", input: { command: "node --test lib/web-auth.test.mjs" } },
          {
            type: "text",
            text: [
              "- [x] 修复 `lib/web-auth.ts` 过期校验",
              "- [ ] 补全移动端 Cookie 回归测试",
              "下一步：验证 `proxy.ts` 放行规则",
            ].join("\n"),
          },
        ],
      },
    },
  ];

  const summary = extractThreadHandoffSummary({
    sourceSessionId: "sess-src-1",
    sourceTitle: "修复登录校验",
    cwd: "/workspace/app",
    entries,
    leafId: "a1",
    focus: "完成 proxy 放行与端到端测试",
  });

  assert.equal(summary.sourceSessionId, "sess-src-1");
  assert.equal(summary.sourceTitle, "修复登录校验");
  assert.equal(summary.cwd, "/workspace/app");
  assert.match(summary.originalGoal, /修复 `app\/api\/auth\/route\.ts` 的登录校验/);
  assert.ok(summary.keyFilePaths.includes("app/api/auth/route.ts"));
  assert.ok(summary.keyFilePaths.includes("lib/web-auth.ts"));
  assert.ok(summary.keyFilePaths.includes("proxy.ts"));
  assert.ok(!summary.keyFilePaths.includes("abandoned/dead.ts"), "abandoned branch files must be excluded");
  assert.ok(summary.completedItems.some((item) => item.includes("lib/web-auth.ts")));
  assert.ok(summary.completedItems.some((item) => item.includes("node --test lib/web-auth.test.mjs")));
  assert.ok(summary.pendingTodos.some((item) => item.includes("补全移动端 Cookie 回归测试")));
  assert.ok(summary.pendingTodos.some((item) => item.includes("proxy.ts")));
  assert.doesNotMatch(summary.latestConclusion, /被回退分支/);
  assert.deepEqual(summary.model, { provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" });

  const prompt = formatThreadHandoffPrompt(summary);
  assert.match(prompt, /## 新聚焦方向\n完成 proxy 放行与端到端测试/);
  assert.match(prompt, /## 原始目标/);
  assert.match(prompt, /## 已完成事项/);
  assert.match(prompt, /## 关键文件路径/);
  assert.match(prompt, /## 未完成待办/);
  assert.match(prompt, /## 最近结论/);
});

test("buildThreadHandoffPackage and extractHandoffMetadata round-trip source metadata and strip repeated prefixes", () => {
  const entries = [
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-12-10T01:00:00Z",
      message: { role: "user", content: "Check bearer sk-1234567890abcdef1234567890" },
    },
  ];
  const pkg = buildThreadHandoffPackage({
    sourceSessionId: "sess-1",
    sourceTitle: "交接：旧会话任务",
    cwd: "/tmp/proj",
    entries,
    focus: "收口验证",
    nowMs: Date.parse("2026-12-10T02:00:00Z"),
  });

  assert.equal(pkg.suggestedTitle, "交接：收口验证");
  assert.equal(suggestHandoffTitle("交接：旧会话任务"), "交接：旧会话任务");
  assert.doesNotMatch(pkg.handoffPrompt, /sk-1234567890abcdef/);
  assert.match(pkg.handoffPrompt, /\[REDACTED\]/);

  const persistedEntries = [
    {
      type: "custom",
      id: "c1",
      parentId: null,
      timestamp: "2026-12-10T02:00:00Z",
      customType: HANDOFF_CUSTOM_TYPE,
      data: pkg.metadata,
    },
  ];
  const extracted = extractHandoffMetadata(persistedEntries);
  assert.deepEqual(extracted, {
    version: 1,
    handoffFromSessionId: "sess-1",
    handoffFromTitle: "交接：旧会话任务",
    focus: "收口验证",
    createdAt: "2026-12-10T02:00:00.000Z",
  });
});
