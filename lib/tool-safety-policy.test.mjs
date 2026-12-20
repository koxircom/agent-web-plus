import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  DEFAULT_TOOL_SAFETY_MODE,
  NO_UI_CONFIRM_BLOCK_REASON,
  READ_ONLY_BLOCK_REASON,
  READ_ONLY_TOOLS,
  TOOL_SAFETY_APPROVAL_OPTIONS,
  TOOL_SAFETY_BACKEND_CAPABILITIES,
  WRITE_TOOLS,
  createToolSafetyPolicyExtension,
  evaluateToolCallSafety,
  getToolSafetyMode,
  getToolSafetyPolicyPath,
  invalidateToolSafetyPolicyCache,
  isReadOnlyShellCommand,
  readToolSafetyPolicy,
  readToolSafetyPolicySync,
  setToolSafetyMode,
} = await jiti.import("./tool-safety-policy.ts");

const core = await import("./tool-safety-policy-core.mjs");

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

test("core ESM module exports backend capabilities and policy constants without TS/Next dependencies", () => {
  assert.deepEqual(core.TOOL_SAFETY_BACKEND_CAPABILITIES, {
    pi: "enforced",
    durable: "enforced",
    swarmSubagent: "enforced",
    codex: "native_sandbox_only",
  });
  assert.deepEqual(TOOL_SAFETY_BACKEND_CAPABILITIES, core.TOOL_SAFETY_BACKEND_CAPABILITIES);
  assert.equal(READ_ONLY_TOOLS.has("tool_search"), true);
  assert.equal(WRITE_TOOLS.has("codemode"), true);
});

test("tool safety policy defaults to auto, writes atomically, and reflects cross-process updates immediately via mtimeMs+content", async (t) => {
  const agentDir = await mkdtemp(path.join(tmpdir(), "awp-safety-policy-"));
  t.after(async () => {
    invalidateToolSafetyPolicyCache(agentDir);
    await rm(agentDir, { recursive: true, force: true });
  });

  assert.equal(DEFAULT_TOOL_SAFETY_MODE, "auto");
  assert.equal(getToolSafetyMode(agentDir), "auto");
  assert.equal(readToolSafetyPolicySync(agentDir).corrupted, false);

  const policyPath = getToolSafetyPolicyPath(agentDir);
  const updated = setToolSafetyMode("confirm_destructive", agentDir);
  assert.equal(updated.mode, "confirm_destructive");
  assert.equal(getToolSafetyMode(agentDir), "confirm_destructive");

  const disk = JSON.parse(await readFile(policyPath, "utf8"));
  assert.equal(disk.mode, "confirm_destructive");
  assert.ok(typeof disk.updatedAt === "string");

  // External cross-process write must be observed immediately without manual cache invalidation
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      "const fs=require('node:fs'); fs.writeFileSync(process.argv[1], JSON.stringify({mode:'read_only', updatedAt:'2026-11-30T00:00:00.000Z'})+'\\n');",
      policyPath,
    ],
    { encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.equal(getToolSafetyMode(agentDir), "read_only");
  assert.deepEqual(readToolSafetyPolicy(agentDir), {
    mode: "read_only",
    updatedAt: "2026-11-30T00:00:00.000Z",
    corrupted: false,
  });

  setToolSafetyMode("auto", agentDir);
  assert.equal(getToolSafetyMode(agentDir), "auto");

  // Micro-benchmark: cached read (with statSync) + evaluation must stay fast.
  // Use the median of five batches so parallel test-suite scheduling cannot turn
  // one descheduled sample into a false failure, while still guarding against
  // re-reading/re-parsing the policy file on every call.
  const samples = [];
  for (let round = 0; round < 5; round += 1) {
    const start = performance.now();
    for (let i = 0; i < 1000; i += 1) {
      const mode = getToolSafetyMode(agentDir);
      evaluateToolCallSafety(mode, "bash", { command: "rm -rf /tmp/demo" });
    }
    samples.push((performance.now() - start) / 1000);
  }
  samples.sort((a, b) => a - b);
  const perCallMs = samples[2];
  assert.ok(perCallMs < 0.25, `expected median < 0.25ms per call, got ${perCallMs}`);
});

test("readToolSafetyPolicySync fails closed on corrupted JSON, invalid enum, and non-ENOENT read errors", async (t) => {
  const agentDir = await mkdtemp(path.join(tmpdir(), "awp-safety-corrupt-"));
  t.after(async () => {
    invalidateToolSafetyPolicyCache(agentDir);
    await rm(agentDir, { recursive: true, force: true });
  });

  const policyPath = getToolSafetyPolicyPath(agentDir);
  await mkdir(path.dirname(policyPath), { recursive: true });

  // Cold start with corrupted JSON -> read_only + corrupted: true (never auto)
  await writeFile(policyPath, "{not-valid-json", "utf8");
  assert.deepEqual(readToolSafetyPolicySync(agentDir), {
    mode: "read_only",
    updatedAt: null,
    corrupted: true,
  });

  // Invalid mode enum -> read_only + corrupted: true
  await writeFile(policyPath, JSON.stringify({ mode: "yolo" }), "utf8");
  assert.deepEqual(readToolSafetyPolicySync(agentDir), {
    mode: "read_only",
    updatedAt: null,
    corrupted: true,
  });

  // Valid restrictive mode followed by corruption -> preserves prior restrictive mode and marks corrupted
  const confirmed = setToolSafetyMode("confirm_destructive", agentDir);
  await writeFile(policyPath, "{broken", "utf8");
  const afterCorrupt = readToolSafetyPolicySync(agentDir);
  assert.equal(afterCorrupt.mode, "confirm_destructive");
  assert.equal(afterCorrupt.updatedAt, confirmed.updatedAt);
  assert.equal(afterCorrupt.corrupted, true);

  // Prior auto mode followed by corruption -> never stays auto; fails closed to read_only
  setToolSafetyMode("auto", agentDir);
  await writeFile(policyPath, "{broken-again", "utf8");
  assert.deepEqual(readToolSafetyPolicySync(agentDir), {
    mode: "read_only",
    updatedAt: null,
    corrupted: true,
  });

  // Non-ENOENT filesystem error (directory in place of policy file -> EISDIR) -> fails closed
  const dirAgent = await mkdtemp(path.join(tmpdir(), "awp-safety-eisdir-"));
  t.after(async () => {
    invalidateToolSafetyPolicyCache(dirAgent);
    await rm(dirAgent, { recursive: true, force: true });
  });
  await mkdir(getToolSafetyPolicyPath(dirAgent), { recursive: true });
  assert.deepEqual(readToolSafetyPolicySync(dirAgent), {
    mode: "read_only",
    updatedAt: null,
    corrupted: true,
  });
});

test("evaluateToolCallSafety enforces read_only allowlist, blocks unknown/MCP write tools, and supports modeOverride", () => {
  // auto allows everything unless modeOverride forces read_only
  assert.deepEqual(evaluateToolCallSafety("auto", "write", { path: "a.ts" }), { decision: "allow" });
  assert.deepEqual(evaluateToolCallSafety("auto", "bash", { command: "rm -rf /" }), { decision: "allow" });
  assert.deepEqual(
    evaluateToolCallSafety("auto", "write", { path: "a.ts" }, undefined, { modeOverride: "read_only" }),
    { decision: "block", reason: READ_ONLY_BLOCK_REASON },
  );
  // Global read_only cannot be relaxed by modeOverride: "auto"
  assert.deepEqual(
    evaluateToolCallSafety("read_only", "write", { path: "a.ts" }, undefined, { modeOverride: "auto" }),
    { decision: "block", reason: READ_ONLY_BLOCK_REASON },
  );

  // read_only allows explicit READ_ONLY_TOOLS and caller-provided trustedReadOnlyTools
  for (const tool of ["read", "grep", "find", "ls", "tool_search"]) {
    assert.deepEqual(evaluateToolCallSafety("read_only", tool, {}), { decision: "allow" }, tool);
  }
  assert.deepEqual(
    evaluateToolCallSafety("read_only", "mcp__docs__search", { q: "x" }, undefined, {
      trustedReadOnlyTools: ["mcp__docs__search"],
    }),
    { decision: "allow" },
  );
  // Even if someone passes a write tool in trustedReadOnlyTools, WRITE_TOOLS stay blocked
  assert.deepEqual(
    evaluateToolCallSafety("read_only", "write", { path: "a.ts" }, undefined, {
      trustedReadOnlyTools: ["write"],
    }),
    { decision: "block", reason: READ_ONLY_BLOCK_REASON },
  );

  // read_only blocks WRITE_TOOLS and unknown/MCP mutating tools by default
  for (const tool of ["write", "edit", "apply_patch", "codemode", "mcp__github__create_issue", "custom_mutator", ""]) {
    assert.deepEqual(
      evaluateToolCallSafety("read_only", tool, {}),
      { decision: "block", reason: READ_ONLY_BLOCK_REASON },
      tool,
    );
  }

  // Allowed read-only shell commands
  for (const cmd of [
    "ls -la",
    "ls >/dev/null",
    "cat package.json 2>/dev/null",
    "echo ok >&2",
    "grep \"2>&1\" app.log",
    "git status",
    "git diff HEAD~1",
    "git log --oneline | head -n 5",
    "git config --get user.name",
    "git config --list",
    "pwd",
    "which node",
    "grep -rn hello lib/",
    "rg -n foo components/",
    "find . -name \"*.ts\"",
    "sort -rn file.txt",
    "sort -t, -k2,2n file.txt",
    "uniq -c file.txt",
    "uniq -f 1 file.txt",
    "sed 's/window/door/g' file.txt",
    "sed -n '/warn/p' file.txt",
  ]) {
    assert.equal(isReadOnlyShellCommand(cmd), true, `expected allow: ${cmd}`);
    assert.deepEqual(evaluateToolCallSafety("read_only", "bash", { command: cmd }), { decision: "allow" }, cmd);
  }

  // Blocked mutating / bypass shell & PowerShell commands
  for (const cmd of [
    "touch evil.txt",
    "echo 1 > f",
    "echo 1 >> f",
    "cat <> f",
    "echo 1 &> f",
    "echo 1 3>/dev/null",
    "sort -o out.txt in.txt",
    "sort --output out.txt in.txt",
    "sort --output=out.txt in.txt",
    "sort -oout.txt in.txt",
    "sort -ro out.txt in.txt",
    "uniq in.txt out.txt",
    "uniq -c in.txt out.txt",
    "uniq - out.txt",
    "uniq -f 1 in.txt out.txt",
    "git diff --output out.patch",
    "git diff --output=out.patch",
    "git log --output=out.log",
    "git -c core.fsmonitor=echo status",
    "git -cfoo=bar status",
    "git diff --ext-diff",
    "git show --textconv HEAD",
    "git config user.name evil",
    "git config --unset user.name",
    "git tag -d v1.0.0",
    "git commit -m test",
    "find . -name tmp -delete",
    "sed -i \"s/a/b/\" file.txt",
    "sed --in-place \"s/a/b/\" file.txt",
    "sed 's/a/b/w out' file.txt",
    "sed -n '1,5w out.txt' file.txt",
    "sed -e 'w out.txt' file.txt",
    "sed 's/a/b/; s/c/d/gw out.txt' file.txt",
    "ls -la && rm -rf build",
    "cat $(whoami)",
    "echo `whoami`",
    "diff <(ls) <(pwd)",
    "cat >(cat)",
    "Set-Content out.txt hello",
    "echo hi | Out-File out.txt",
    "Add-Content out.txt hello",
    "New-Item out.txt",
    "Remove-Item out.txt",
    "Move-Item a.txt b.txt",
    "Copy-Item a.txt b.txt",
  ]) {
    assert.equal(isReadOnlyShellCommand(cmd), false, `expected block: ${cmd}`);
    const res = evaluateToolCallSafety("read_only", "bash", { command: cmd });
    assert.equal(res.decision, "block", cmd);
    assert.equal(res.reason, READ_ONLY_BLOCK_REASON, cmd);
    const psRes = evaluateToolCallSafety("read_only", "powershell", { command: cmd });
    assert.equal(psRes.decision, "block", `powershell: ${cmd}`);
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

  // read_only blocks write & unknown MCP tool
  setToolSafetyMode("read_only", agentDir);
  const roBlock = await pi.emit(
    "tool_call",
    { type: "tool_call", toolCallId: "2", toolName: "write", input: { path: "x.txt", content: "x" } },
    { hasUI: true },
  );
  assert.deepEqual(roBlock, { block: true, reason: READ_ONLY_BLOCK_REASON });

  const mcpBlock = await pi.emit(
    "tool_call",
    { type: "tool_call", toolCallId: "2b", toolName: "mcp__unknown__write", input: {} },
    { hasUI: true },
  );
  assert.deepEqual(mcpBlock, { block: true, reason: READ_ONLY_BLOCK_REASON });

  // modeOverride: "read_only" keeps subagent read_only even when global policy is auto
  setToolSafetyMode("auto", agentDir);
  const subagentExt = createToolSafetyPolicyExtension({ agentDir, modeOverride: "read_only" });
  const subPi = createMockPi();
  subagentExt.factory(subPi);
  assert.deepEqual(
    await subPi.emit("tool_call", { type: "tool_call", toolCallId: "2c", toolName: "write", input: { path: "x.txt", content: "x" } }, { hasUI: false }),
    { block: true, reason: READ_ONLY_BLOCK_REASON },
  );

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

test("real Pi AgentSession tool_call integration prevents file creation in read_only mode", async (t) => {
  const agentDir = await mkdtemp(path.join(tmpdir(), "awp-safety-real-agent-"));
  const cwd = await mkdtemp(path.join(tmpdir(), "awp-safety-real-cwd-"));
  t.after(async () => {
    invalidateToolSafetyPolicyCache(agentDir);
    await rm(agentDir, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  });

  const existingPath = path.join(cwd, "existing.txt");
  await writeFile(existingPath, "original-content\n", "utf8");
  const writeTarget = path.join(cwd, "blocked-write.txt");
  const bashTarget = path.join(cwd, "blocked-bash.txt");

  setToolSafetyMode("read_only", agentDir);

  const faux = fauxProvider({ models: [{ id: "faux-safety" }] });
  const modelRuntime = await ModelRuntime.create({
    authPath: path.join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({});
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: [createToolSafetyPolicyExtension({ agentDir })],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model: faux.getModel("faux-safety"),
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
    resourceLoader,
  });
  t.after(() => session.dispose());

  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall("read", { path: "existing.txt" }, { id: "call-read" }),
          fauxToolCall("write", { path: "blocked-write.txt", content: "should-not-exist" }, { id: "call-write" }),
          fauxToolCall("edit", { path: "existing.txt", oldText: "original-content", newText: "mutated" }, { id: "call-edit" }),
          fauxToolCall("bash", { command: "echo pwned > blocked-bash.txt" }, { id: "call-bash" }),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("done")]),
  ]);

  await session.prompt("verify read_only execution");

  const results = session.messages.filter((msg) => msg.role === "toolResult");
  const byId = new Map(results.map((msg) => [msg.toolCallId, msg]));
  const textOf = (msg) => msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");

  assert.equal(byId.get("call-read")?.isError, false);
  assert.match(textOf(byId.get("call-read")), /original-content/);

  for (const blockedId of ["call-write", "call-edit", "call-bash"]) {
    const res = byId.get(blockedId);
    assert.ok(res, `missing toolResult for ${blockedId}`);
    assert.equal(res.isError, true, blockedId);
    assert.ok(textOf(res).includes(READ_ONLY_BLOCK_REASON), `${blockedId}: ${textOf(res)}`);
  }

  assert.equal(existsSync(writeTarget), false, "write target file must not be created");
  assert.equal(existsSync(bashTarget), false, "bash redirect target file must not be created");
  assert.equal(await readFile(existingPath, "utf8"), "original-content\n", "existing file must remain untouched");
});
