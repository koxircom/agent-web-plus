import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  DEFAULT_TOOL_SAFETY_MODE,
  NO_UI_CONFIRM_BLOCK_REASON,
  READ_ONLY_BLOCK_REASON,
  TOOL_SAFETY_APPROVAL_OPTIONS,
  clearToolSafetyPolicyCacheForTests,
  createToolSafetyPolicyExtension,
  evaluateToolCallSafety,
  getToolSafetyMode,
  getToolSafetyPolicyPath,
  invalidateToolSafetyPolicyCache,
  readToolSafetyPolicy,
  setToolSafetyMode,
} = await jiti.import("./tool-safety-policy.ts");

function createMockPi() {
  const handlers = new Map();
  return {
    on(event, handler) {
      handlers.set(event, handler);
    },
    async emit(event, payload, ctx) {
      const handler = handlers.get(event);
      if (!handler) return undefined;
      return await handler(payload, ctx);
    },
  };
}

test("tool safety policy defaults to auto, writes atomically, and caches in memory with sync invalidation", async (t) => {
  const agentDir = await mkdtemp(path.join(tmpdir(), "awp-safety-policy-"));
  t.after(async () => {
    invalidateToolSafetyPolicyCache(agentDir);
    await rm(agentDir, { recursive: true, force: true });
  });

  assert.equal(DEFAULT_TOOL_SAFETY_MODE, "auto");
  assert.equal(getToolSafetyMode(agentDir), "auto");

  // External file write while cached stays unseen until invalidated, proving cache hit (zero disk IO)
  const policyPath = getToolSafetyPolicyPath(agentDir);
  const updated = setToolSafetyMode("confirm_destructive", agentDir);
  assert.equal(updated.mode, "confirm_destructive");
  assert.equal(getToolSafetyMode(agentDir), "confirm_destructive");

  const disk = JSON.parse(await readFile(policyPath, "utf8"));
  assert.equal(disk.mode, "confirm_destructive");
  assert.ok(typeof disk.updatedAt === "string");

  // Direct external overwrite without invalidation still uses cache; write via setToolSafetyMode invalidates synchronously
  await writeFile(policyPath, JSON.stringify({ mode: "read_only" }), "utf8");
  assert.equal(getToolSafetyMode(agentDir), "confirm_destructive");
  invalidateToolSafetyPolicyCache(agentDir);
  assert.equal(readToolSafetyPolicy(agentDir).mode, "read_only");

  setToolSafetyMode("auto", agentDir);
  assert.equal(getToolSafetyMode(agentDir), "auto");

  // Micro-benchmark: cached read + evaluation must be well under 0.05ms per call
  const start = performance.now();
  for (let i = 0; i < 1000; i += 1) {
    const mode = getToolSafetyMode(agentDir);
    evaluateToolCallSafety(mode, "bash", { command: "rm -rf /tmp/demo" });
  }
  const perCallMs = (performance.now() - start) / 1000;
  assert.ok(perCallMs < 0.05, `expected < 0.05ms per call, got ${perCallMs}`);
});

test("evaluateToolCallSafety enforces auto, read_only, and confirm_destructive rules", () => {
  // auto allows everything
  assert.deepEqual(evaluateToolCallSafety("auto", "write", { path: "a.ts" }), { decision: "allow" });
  assert.deepEqual(evaluateToolCallSafety("auto", "bash", { command: "rm -rf /" }), { decision: "allow" });

  // read_only allows inspection tools and read-only recon commands
  assert.deepEqual(evaluateToolCallSafety("read_only", "read", { path: "a.ts" }), { decision: "allow" });
  assert.deepEqual(evaluateToolCallSafety("read_only", "grep", { pattern: "foo" }), { decision: "allow" });
  for (const cmd of [
    "ls -la",
    "cat package.json",
    "git status",
    "git diff HEAD~1",
    "git log --oneline | head -n 5",
    "pwd",
    "which node",
    "grep -rn hello lib/",
    "rg -n foo components/",
    "find . -name \"*.ts\"",
  ]) {
    assert.deepEqual(evaluateToolCallSafety("read_only", "bash", { command: cmd }), { decision: "allow" }, cmd);
  }

  // read_only blocks write/edit and mutating bash
  assert.deepEqual(evaluateToolCallSafety("read_only", "write", { path: "a.ts" }), {
    decision: "block",
    reason: READ_ONLY_BLOCK_REASON,
  });
  assert.deepEqual(evaluateToolCallSafety("read_only", "edit", { path: "a.ts" }), {
    decision: "block",
    reason: READ_ONLY_BLOCK_REASON,
  });
  for (const cmd of [
    "touch evil.txt",
    "echo hi > out.txt",
    "git commit -m test",
    "find . -name tmp -delete",
    "sed -i \"s/a/b/\" file.txt",
    "ls -la && rm -rf build",
    "cat $(whoami)",
  ]) {
    const res = evaluateToolCallSafety("read_only", "bash", { command: cmd });
    assert.equal(res.decision, "block", cmd);
    assert.equal(res.reason, READ_ONLY_BLOCK_REASON, cmd);
  }

  // confirm_destructive classifies all 5 destructive categories and allows normal commands
  assert.deepEqual(evaluateToolCallSafety("confirm_destructive", "write", { path: "a.ts" }), { decision: "allow" });
  assert.deepEqual(evaluateToolCallSafety("confirm_destructive", "bash", { command: "npm run typecheck" }), { decision: "allow" });

  const cases = [
    ["rm -rf ./dist", "destructive_rm"],
    ["rm -fr /var/tmp/x", "destructive_rm"],
    ["git push --force origin main", "git_destructive"],
    ["git push -f", "git_destructive"],
    ["git reset --hard HEAD~1", "git_destructive"],
    ["git clean -fd", "git_destructive"],
    ["psql -c \"DROP TABLE users;\"", "db_destructive"],
    ["mysql -e \"DROP DATABASE prod\"", "db_destructive"],
    ["psql -c \"TRUNCATE TABLE logs\"", "db_destructive"],
    ["docker rm -f web", "container_destructive"],
    ["docker rmi my-img", "container_destructive"],
    ["docker system prune -af", "container_destructive"],
    ["docker stop db", "container_destructive"],
    ["mkfs.ext4 /dev/sdb1", "system_destructive"],
    ["dd if=/dev/zero of=/dev/sda", "system_destructive"],
    ["chmod -R 777 /var/www", "system_destructive"],
    ["shutdown -h now", "system_destructive"],
    ["reboot", "system_destructive"],
    ["kill -9 1", "system_destructive"],
  ];

  for (const [cmd, expectedCategory] of cases) {
    const res = evaluateToolCallSafety("confirm_destructive", "bash", { command: cmd });
    assert.equal(res.decision, "confirm", cmd);
    assert.equal(res.category, expectedCategory, cmd);
  }

  // Session allowlist bypasses confirmation for already-approved category
  const allowlist = new Set(["git_destructive"]);
  assert.deepEqual(
    evaluateToolCallSafety("confirm_destructive", "bash", { command: "git reset --hard" }, allowlist),
    { decision: "allow" },
  );
  assert.equal(
    evaluateToolCallSafety("confirm_destructive", "bash", { command: "rm -rf ./tmp" }, allowlist).decision,
    "confirm",
  );
});

test("createToolSafetyPolicyExtension integrates with Pi tool_call hook, fail-closed without UI, and supports session allowlist", async (t) => {
  const agentDir = await mkdtemp(path.join(tmpdir(), "awp-safety-ext-"));
  t.after(async () => {
    invalidateToolSafetyPolicyCache(agentDir);
    await rm(agentDir, { recursive: true, force: true });
  });

  const ext = createToolSafetyPolicyExtension({ agentDir });
  const pi = createMockPi();
  ext.factory(pi);

  // auto mode passes without UI
  assert.equal(
    await pi.emit("tool_call", { type: "tool_call", toolCallId: "1", toolName: "bash", input: { command: "rm -rf ./tmp" } }, { hasUI: false }),
    undefined,
  );

  // read_only blocks write
  setToolSafetyMode("read_only", agentDir);
  const roBlock = await pi.emit(
    "tool_call",
    { type: "tool_call", toolCallId: "2", toolName: "write", input: { path: "x.txt", content: "x" } },
    { hasUI: true },
  );
  assert.deepEqual(roBlock, { block: true, reason: READ_ONLY_BLOCK_REASON });

  // confirm_destructive fail-closed when !ctx.hasUI
  setToolSafetyMode("confirm_destructive", agentDir);
  const noUiBlock = await pi.emit(
    "tool_call",
    { type: "tool_call", toolCallId: "3", toolName: "bash", input: { command: "rm -rf ./tmp" } },
    { hasUI: false },
  );
  assert.deepEqual(noUiBlock, { block: true, reason: NO_UI_CONFIRM_BLOCK_REASON });

  // Interactive UI: deny -> block
  const selectCalls = [];
  const denyRes = await pi.emit(
    "tool_call",
    { type: "tool_call", toolCallId: "4", toolName: "bash", input: { command: "rm -rf ./tmp" } },
    {
      hasUI: true,
      ui: {
        async select(title, options) {
          selectCalls.push({ title, options });
          return TOOL_SAFETY_APPROVAL_OPTIONS[2];
        },
      },
    },
  );
  assert.equal(selectCalls.length, 1);
  assert.deepEqual(selectCalls[0].options, ["允许本次执行", "本会话放行此类操作", "拒绝执行"]);
  assert.equal(denyRes.block, true);

  // Interactive UI: allow once -> allows, next call still prompts
  const allowOnceRes = await pi.emit(
    "tool_call",
    { type: "tool_call", toolCallId: "5", toolName: "bash", input: { command: "rm -rf ./tmp" } },
    {
      hasUI: true,
      ui: { async select() { return TOOL_SAFETY_APPROVAL_OPTIONS[0]; } },
    },
  );
  assert.equal(allowOnceRes, undefined);

  // Interactive UI: allow for session -> allows and skips future prompts in same category
  let promptCount = 0;
  const allowSessionRes = await pi.emit(
    "tool_call",
    { type: "tool_call", toolCallId: "6", toolName: "bash", input: { command: "rm -rf ./tmp2" } },
    {
      hasUI: true,
      ui: {
        async select() {
          promptCount += 1;
          return TOOL_SAFETY_APPROVAL_OPTIONS[1];
        },
      },
    },
  );
  assert.equal(allowSessionRes, undefined);
  assert.equal(promptCount, 1);

  const followUpRes = await pi.emit(
    "tool_call",
    { type: "tool_call", toolCallId: "7", toolName: "bash", input: { command: "rm -rf ./tmp3" } },
    {
      hasUI: true,
      ui: {
        async select() {
          promptCount += 1;
          return TOOL_SAFETY_APPROVAL_OPTIONS[2];
        },
      },
    },
  );
  assert.equal(followUpRes, undefined);
  assert.equal(promptCount, 1);
});
