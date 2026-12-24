import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});

const {
  SWARM_BUILTIN_CHAINS,
  SWARM_BUILTIN_ROLE_PRESETS,
  buildChainWorkersForGoal,
  parseChainJsonTemplate,
  parseChainMarkdownTemplate,
} = await jiti.import("./swarm-presets.ts");
const {
  listSwarmChainTemplates,
  listSwarmRolePresets,
} = await jiti.import("./swarm-presets-server.ts");

test("exports 4 built-in role presets and 3 reusable Chain templates", () => {
  assert.deepEqual(
    SWARM_BUILTIN_ROLE_PRESETS.map((r) => r.id),
    ["scout", "researcher", "worker", "verifier"],
  );
  assert.equal(SWARM_BUILTIN_ROLE_PRESETS.find((r) => r.id === "scout")?.isolation, "shared");
  assert.equal(SWARM_BUILTIN_ROLE_PRESETS.find((r) => r.id === "worker")?.isolation, "worktree");

  assert.deepEqual(
    SWARM_BUILTIN_CHAINS.map((c) => c.id),
    ["feature", "audit", "parallel-fix"],
  );

  const featureWorkers = buildChainWorkersForGoal("feature", "完成鉴权改造");
  assert.deepEqual(featureWorkers.map((w) => w.name), ["scout", "worker", "verifier"]);
  assert.equal(featureWorkers[0].isolation, "shared");
  assert.deepEqual(featureWorkers[1].needs, ["scout"]);
  assert.equal(featureWorkers[1].isolation, "worktree");
  assert.deepEqual(featureWorkers[2].needs, ["worker"]);

  const auditWorkers = buildChainWorkersForGoal("audit", "系统安全审计");
  assert.deepEqual(auditWorkers.map((w) => w.name), ["correctness", "tests", "security", "summarizer"]);
  assert.deepEqual(auditWorkers[3].needs, ["correctness", "tests", "security"]);

  const parallelWorkers = buildChainWorkersForGoal("parallel-fix", "并行修复构建");
  assert.deepEqual(parallelWorkers.map((w) => w.name), ["worker-1", "worker-2", "verifier"]);
  assert.deepEqual(parallelWorkers[2].needs, ["worker-1", "worker-2"]);
});

test("listSwarmRolePresets merges built-in roles with enabled .pi/agents/*.md profiles and skips disabled ones", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-presets-test-")));
  const agentDir = path.join(root, "agent");
  const cwd = path.join(root, "repo");
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  t.after(async () => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(path.join(agentDir), { recursive: true });
  await mkdir(path.join(cwd, ".pi", "agents"), { recursive: true });

  await writeFile(
    path.join(cwd, ".pi", "agents", "db-auditor.md"),
    `---
display_name: 数据库审计员
description: 只读核查 SQL 迁移与索引边界
tools: read, grep, find
enabled: true
---
只读审查数据库迁移脚本，禁止改动文件。
`,
    "utf8",
  );

  await writeFile(
    path.join(cwd, ".pi", "agents", "disabled-role.md"),
    `---
display_name: 已禁用角色
enabled: false
---
不应该出现在预设中。
`,
    "utf8",
  );

  const roles = listSwarmRolePresets(cwd);
  assert.ok(roles.some((r) => r.id === "scout"));
  assert.ok(roles.some((r) => r.id === "researcher"));
  assert.ok(roles.some((r) => r.id === "worker"));
  assert.ok(roles.some((r) => r.id === "verifier"));

  const custom = roles.find((r) => r.id === "db-auditor");
  assert.ok(custom, "enabled .pi/agents profile should be discovered");
  assert.equal(custom.readOnly, true);
  assert.equal(custom.isolation, "shared");
  assert.match(custom.systemPrompt, /数据库迁移脚本/);
  assert.equal(roles.some((r) => r.id === "disabled-role"), false);
});

test("listSwarmChainTemplates discovers .pi/chains/*.chain.md and *.chain.json templates", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-chains-test-")));
  const agentDir = path.join(root, "agent");
  const cwd = path.join(root, "repo");
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  t.after(async () => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(agentDir, { recursive: true });
  await mkdir(path.join(cwd, ".pi", "chains"), { recursive: true });

  await writeFile(
    path.join(cwd, ".pi", "chains", "doc-sync.chain.md"),
    `---
name: doc-sync
label: 文档同步流水线
description: 先侦察改动再生成文档
---
- scout (scout, shared): 侦察「{goal}」变更点
- writer (worker, worktree) [needs: scout]: 为「{goal}」补充文档
`,
    "utf8",
  );

  await writeFile(
    path.join(cwd, ".pi", "chains", "quick-check.chain.json"),
    JSON.stringify({
      label: "快速核查链",
      description: "两阶段验证",
      steps: [
        { id: "scan", name: "scan", rolePreset: "scout", taskTemplate: "扫描 {goal}" },
        { id: "check", name: "check", rolePreset: "verifier", needs: ["scan"], taskTemplate: "验证 {goal}" },
      ],
    }),
    "utf8",
  );

  await writeFile(path.join(cwd, ".pi", "chains", "broken.chain.json"), "{not-json", "utf8");

  assert.equal(parseChainJsonTemplate("bad", "[]"), null);
  assert.equal(parseChainMarkdownTemplate("empty", ""), null);

  const chains = await listSwarmChainTemplates(cwd);
  const docSync = chains.find((c) => c.id === "doc-sync");
  assert.ok(docSync);
  assert.equal(docSync.source, "disk");
  assert.equal(docSync.steps.length, 2);
  assert.deepEqual(docSync.steps[1].needs, ["scout"]);

  const quickCheck = chains.find((c) => c.id === "quick-check");
  assert.ok(quickCheck);
  assert.equal(quickCheck.steps.length, 2);
  assert.equal(quickCheck.steps[1].rolePreset, "verifier");
});
