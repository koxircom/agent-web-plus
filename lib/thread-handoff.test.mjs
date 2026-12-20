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

test("read-only exploration commands are excluded and prose mentioning next steps is not mistaken for todos", () => {
  const entries = [
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-12-12T01:00:00Z",
      message: { role: "user", content: "安装最新版 AWP 到 30141" },
    },
    {
      type: "message",
      id: "b1",
      parentId: "u1",
      timestamp: "2026-12-12T01:01:00Z",
      message: { role: "bashExecution", command: "cd /workspace/work && ls -la | head -50", exitCode: 0 },
    },
    {
      type: "message",
      id: "b2",
      parentId: "b1",
      timestamp: "2026-12-12T01:02:00Z",
      message: { role: "bashExecution", command: "cat /app/package.json | head -20", exitCode: 0 },
    },
    {
      type: "message",
      id: "b3",
      parentId: "b2",
      timestamp: "2026-12-12T01:03:00Z",
      message: { role: "bashExecution", command: "grep -rn handoff lib/", exitCode: 0 },
    },
    {
      type: "message",
      id: "b4",
      parentId: "b3",
      timestamp: "2026-12-12T01:04:00Z",
      message: { role: "bashExecution", command: "npm pack --silent", exitCode: 0 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "b4",
      timestamp: "2026-12-12T01:05:00Z",
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text: [
              "## 结论",
              "- [x] AWP 1.41.1 已升级到 1.42.6 并验收通过",
              "",
              "npm pack 生成 tgz。prepack 会跑 release-gate。",
              "push main + tag。这是公开推送动作。",
              "- [ ] 需要补齐 GitHub CI 门禁",
            ].join("\n"),
          },
        ],
      },
    },
  ];

  const summary = extractThreadHandoffSummary({
    sourceSessionId: "sess-2",
    sourceTitle: "安装 AWP",
    cwd: "/workspace/work",
    entries,
    leafId: "a1",
  });

  // 只读探查命令不得进入「已完成」
  for (const noise of ["ls -la", "cat /app/package.json", "grep -rn handoff"]) {
    assert.ok(
      !summary.completedItems.some((item) => item.includes(noise)),
      `read-only command must not appear in completed items: ${noise}`,
    );
  }
  // 真正有产出的命令保留
  assert.ok(summary.completedItems.some((item) => item.includes("npm pack")));
  // markdown 勾选项优先进入已完成
  assert.ok(summary.completedItems.some((item) => item.includes("1.42.6")));
  // 正文里随口提到的「下一步/push」不得被误判为待办
  assert.ok(!summary.pendingTodos.some((item) => item.includes("prepack")));
  assert.ok(!summary.pendingTodos.some((item) => item.includes("公开推送")));
  // 显式未勾选任务仍要保留
  assert.ok(summary.pendingTodos.some((item) => item.includes("GitHub CI 门禁")));
});

test("buildThreadHandoffPackage emits portable_context payload for codex and acp sessions", () => {
  const entries = [
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-12-18T01:00:00Z",
      message: { role: "user", content: "Refactor `lib/example.ts` for parity" },
    },
  ];
  const codexPkg = buildThreadHandoffPackage({
    sourceSessionId: "codex:thread-123",
    sourceTitle: "Codex Parity",
    cwd: "/workspace/repo",
    entries,
    leafId: "u1",
    nowMs: 1_700_000_000_000,
  });
  assert.equal(codexPkg.portableContext?.kind, "portable_context");
  assert.equal(codexPkg.portableContext?.version, 1);
  assert.equal(codexPkg.portableContext?.sourceEngine, "codex");
  assert.equal(codexPkg.metadata.sourceEngine, "codex");
  assert.equal(codexPkg.portableContext?.sourceSessionId, "codex:thread-123");

  const acpPkg = buildThreadHandoffPackage({
    sourceSessionId: "acp:conv-456",
    sourceTitle: "ACP Parity",
    cwd: "/workspace/repo",
    entries,
    leafId: "u1",
    nowMs: 1_700_000_000_000,
  });
  assert.equal(acpPkg.portableContext?.kind, "portable_context");
  assert.equal(acpPkg.portableContext?.sourceEngine, "acp");
  assert.equal(acpPkg.metadata.sourceEngine, "acp");
});
