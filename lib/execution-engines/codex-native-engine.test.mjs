import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});
const { compareSemver, parseCodexCliVersion } = await jiti.import("./codex-cli-updater.ts");
const { mapPermissionPolicyToCodex, projectCodexTurnsToMessages } = await jiti.import("./codex-native-engine.ts");

test("parseCodexCliVersion and compareSemver handle official codex-cli version strings", () => {
  assert.equal(parseCodexCliVersion("codex-cli 0.177.4\n"), "0.177.4");
  assert.equal(parseCodexCliVersion("0.178.0"), "0.178.0");
  assert.equal(parseCodexCliVersion(""), null);
  assert.equal(compareSemver("0.178.0", "0.177.4") > 0, true);
  assert.equal(compareSemver("0.177.4", "0.177.4"), 0);
  assert.equal(compareSemver("0.176.9", "0.177.4") < 0, true);
});

test("mapPermissionPolicyToCodex maps bypass and ask policies accurately", () => {
  assert.deepEqual(mapPermissionPolicyToCodex("bypass"), {
    approvalPolicy: "never",
    sandbox: "danger-full-access",
  });
  assert.deepEqual(mapPermissionPolicyToCodex("ask"), {
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
  });
});

test("projectCodexTurnsToMessages projects reasoning, shell commands, file changes, and assistant text", () => {
  const turns = [
    {
      id: "turn-1",
      status: "completed",
      startedAt: 1765800000,
      completedAt: 1765800005,
      durationMs: 5000,
      items: [
        { type: "userMessage", id: "u1", content: [{ type: "text", text: "检查 SSH 状态" }] },
        { type: "reasoning", id: "r1", summary: ["先用 ssh 测试 haier 连通性"], content: [] },
        {
          type: "commandExecution",
          id: "c1",
          command: "ssh haier echo OK",
          cwd: "/workspace/work",
          aggregatedOutput: "OK\n",
          exitCode: 0,
        },
        {
          type: "fileChange",
          id: "f1",
          status: "completed",
          changes: [{ path: "/workspace/work/README.md", kind: "update" }],
        },
        { type: "agentMessage", id: "a1", text: "SSH 连通正常，README 已更新。" },
      ],
    },
  ];

  const messages = projectCodexTurnsToMessages(turns, "gpt-6.3-astra");
  assert.equal(messages[0].role, "user");
  assert.equal(messages.some((m) => m.role === "toolResult" && m.toolName === "bash"), true);
  assert.equal(messages.some((m) => m.role === "toolResult" && m.toolName === "edit"), true);
  const last = messages[messages.length - 1];
  assert.equal(last.role, "assistant");
  assert.equal(
    Array.isArray(last.content) && last.content.some((b) => b.type === "text" && b.text.includes("SSH 连通正常")),
    true,
  );
});
