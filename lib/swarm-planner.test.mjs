import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
  buildScoutHeuristicFallbackDag,
  parsePlannedDagResponse,
  planSwarmDag,
  scoutWorkspaceReadOnly,
} = await jiti.import("./swarm-planner.ts");
const { SwarmOrchestratorError } = await jiti.import("./swarm-orchestrator.ts");

function runGitSync(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      LC_ALL: "C",
      GIT_AUTHOR_NAME: "Planner Test",
      GIT_AUTHOR_EMAIL: "planner-test@example.invalid",
      GIT_COMMITTER_NAME: "Planner Test",
      GIT_COMMITTER_EMAIL: "planner-test@example.invalid",
    },
  }).trim();
}

test("scoutWorkspaceReadOnly inspects structure, manifests, README/AGENTS, git branch, and ignores .git/node_modules/.next", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-scout-")));
  t.after(async () => rm(root, { recursive: true, force: true }));

  await mkdir(path.join(root, "lib"), { recursive: true });
  await mkdir(path.join(root, "app"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "fake-pkg"), { recursive: true });
  await mkdir(path.join(root, ".next", "cache"), { recursive: true });

  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "demo-planner-app",
      scripts: {
        typecheck: "tsc --noEmit",
        test: "node --test lib/*.test.mjs",
      },
    }),
    "utf8",
  );
  await writeFile(path.join(root, "README.md"), "# Demo App\nRead-only scout verification.\n", "utf8");
  await writeFile(path.join(root, "AGENTS.md"), "Keep edits scoped and run typecheck.\n", "utf8");
  await writeFile(path.join(root, "lib", "core.ts"), "export const ok = true;\n", "utf8");
  await writeFile(path.join(root, "app", "page.tsx"), "export default function Page() { return null; }\n", "utf8");
  await writeFile(path.join(root, "node_modules", "fake-pkg", "index.js"), "module.exports = 1;\n", "utf8");
  await writeFile(path.join(root, ".next", "cache", "tmp.txt"), "ignored\n", "utf8");

  runGitSync(root, ["init", "-b", "main"]);
  runGitSync(root, ["config", "user.name", "Planner Test"]);
  runGitSync(root, ["config", "user.email", "planner-test@example.invalid"]);
  runGitSync(root, ["config", "commit.gpgsign", "false"]);
  runGitSync(root, ["add", "package.json", "README.md", "AGENTS.md", "lib/core.ts", "app/page.tsx"]);
  runGitSync(root, ["commit", "-m", "init"]);

  const beforeStatus = runGitSync(root, ["status", "--porcelain"]);
  const scout = await scoutWorkspaceReadOnly(root);
  const afterStatus = runGitSync(root, ["status", "--porcelain"]);

  assert.equal(beforeStatus, afterStatus, "scout must leave workspace git status untouched");
  assert.equal(scout.exists, true);
  assert.equal(scout.isGitRepo, true);
  assert.equal(scout.gitBranch, "main");
  assert.equal(scout.packageName, "demo-planner-app");
  assert.ok(scout.manifests.includes("package.json"));
  assert.equal(scout.scripts.typecheck, "tsc --noEmit");
  assert.equal(scout.scripts.test, "node --test lib/*.test.mjs");
  assert.equal(scout.suggestedGateCommand, "npm run typecheck && npm test");
  assert.match(scout.readmeExcerpt ?? "", /Demo App/);
  assert.match(scout.agentsExcerpt ?? "", /Keep edits scoped/);
  assert.ok(scout.topDirs.includes("lib"));
  assert.ok(scout.topDirs.includes("app"));
  assert.equal(scout.topDirs.includes(".git"), false);
  assert.equal(scout.topDirs.includes("node_modules"), false);
  assert.equal(scout.topDirs.includes(".next"), false);
  assert.equal(scout.sampleFiles.some((f) => f.includes("node_modules") || f.includes(".next") || f.includes(".git")), false);
  assert.equal(scout.summaryText.includes(root), false, "scout summary must redact host path");

  const missingScout = await scoutWorkspaceReadOnly(path.join(root, "does-not-exist"));
  assert.equal(missingScout.exists, false);
  assert.equal(missingScout.isGitRepo, false);
});

test("parsePlannedDagResponse validates rolePresets, deduplicates slugs, and rejects cycles or invalid predecessors", () => {
  const validRaw = [
    "```json",
    JSON.stringify({
      planSummary: "并行拆分前后端后统一验收",
      workers: [
        { id: "scout", name: "scout", rolePreset: "scout", task: "只读梳理契约", needs: [] },
        { id: "api", name: "Worker", rolePreset: "worker", task: "实现后端接口", needs: ["scout"] },
        { id: "ui", name: "Worker", rolePreset: "worker", task: "实现前端界面", needs: ["scout"] },
        { id: "verifier", name: "verifier", rolePreset: "verifier", task: "执行门禁验收", needs: ["api", "ui"] },
      ],
    }),
    "```",
  ].join("\n");

  const parsed = parsePlannedDagResponse(validRaw, { isolation: "worktree", gateCommand: "npm run typecheck" });
  assert.equal(parsed.workers.length, 4);
  assert.equal(parsed.workers[0].isolation, "shared", "scout stays shared");
  assert.equal(parsed.workers[1].name, "Worker");
  assert.equal(parsed.workers[2].name, "Worker-2", "duplicate worker names deduplicated");
  assert.equal(parsed.workers[1].gateCommand, "npm run typecheck");
  assert.equal(parsed.workers[3].isolation, "shared", "verifier stays shared");
  assert.deepEqual(parsed.workers[3].needs, ["api", "ui"]);

  // Reject unrecognized rolePreset
  assert.throws(
    () =>
      parsePlannedDagResponse(
        JSON.stringify({
          workers: [{ name: "x", rolePreset: "superuser", task: "hack", needs: [] }],
        }),
      ),
    /rolePreset 无效/,
  );

  // Reject dependency cycle via validateSwarmDag
  assert.throws(
    () =>
      parsePlannedDagResponse(
        JSON.stringify({
          workers: [
            { id: "a", name: "a", rolePreset: "worker", task: "t1", needs: ["b"] },
            { id: "b", name: "b", rolePreset: "worker", task: "t2", needs: ["a"] },
          ],
        }),
      ),
    (err) => err instanceof SwarmOrchestratorError && err.code === "cycle-detected",
  );

  // Reject unknown upstream predecessor
  assert.throws(
    () =>
      parsePlannedDagResponse(
        JSON.stringify({
          workers: [
            { id: "a", name: "a", rolePreset: "worker", task: "t1", needs: ["ghost"] },
          ],
        }),
      ),
    (err) => err instanceof SwarmOrchestratorError && err.code === "invalid-dag",
  );
});

test("buildScoutHeuristicFallbackDag and planSwarmDag handle LLM success, timeout, and malformed fallback", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-swarm-plan-")));
  t.after(async () => rm(root, { recursive: true, force: true }));

  await mkdir(path.join(root, "lib"), { recursive: true });
  await mkdir(path.join(root, "components"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "fullstack-sample",
      scripts: { typecheck: "tsc --noEmit", test: "node --test" },
    }),
    "utf8",
  );
  await writeFile(path.join(root, "lib", "api.ts"), "export const api = 1;\n", "utf8");
  await writeFile(path.join(root, "components", "View.tsx"), "export const View = () => null;\n", "utf8");

  const scout = await scoutWorkspaceReadOnly(root);
  const heuristic = buildScoutHeuristicFallbackDag("完善前后端联动能力", scout, { isolation: "worktree" });
  assert.ok(heuristic.workers.length >= 3);
  const verifier = heuristic.workers.find((w) => w.rolePreset === "verifier");
  assert.ok(verifier);
  assert.match(verifier.task, /npm run typecheck/);
  assert.match(verifier.task, /npm test/);

  // 1) Injected LLM succeeds
  const llmSuccess = await planSwarmDag({
    goal: "重构登录流程",
    cwd: root,
    isolation: "worktree",
    plannerLlm: async ({ scout: s }) => {
      assert.equal(s.packageName, "fullstack-sample");
      return JSON.stringify({
        planSummary: "先侦察再实现最后验收",
        workers: [
          { id: "scout", name: "scout", rolePreset: "scout", task: "侦察现有认证代码", needs: [] },
          { id: "auth-impl", name: "auth-impl", rolePreset: "worker", task: "实现新登录逻辑", needs: ["scout"] },
          { id: "verifier", name: "verifier", rolePreset: "verifier", task: "运行单测验证", needs: ["auth-impl"] },
        ],
      });
    },
  });
  assert.equal(llmSuccess.usedLlm, true);
  assert.equal(llmSuccess.fallbackReason, undefined);
  assert.deepEqual(llmSuccess.workers.map((w) => w.id), ["scout", "auth-impl", "verifier"]);

  // 2) Timeout transparently falls back to heuristic DAG
  const llmTimeout = await planSwarmDag({
    goal: "测试超时降级",
    cwd: root,
    timeoutMs: 60,
    plannerLlm: async ({ signal }) =>
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve("{}"), 5_000);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      }),
  });
  assert.equal(llmTimeout.usedLlm, false);
  assert.match(llmTimeout.fallbackReason ?? "", /超时/);
  assert.ok(llmTimeout.workers.length >= 3);

  // 3) Invalid/cyclic LLM output falls back cleanly
  const llmBadJson = await planSwarmDag({
    goal: "测试非法输出降级",
    cwd: root,
    plannerLlm: async () => "not json at all",
  });
  assert.equal(llmBadJson.usedLlm, false);
  assert.match(llmBadJson.fallbackReason ?? "", /降级/);

  // 4) No host model available falls back cleanly
  const noModel = await planSwarmDag({
    goal: "无宿主模型自动拆解",
    cwd: root,
  });
  assert.equal(noModel.usedLlm, false);
  assert.match(noModel.fallbackReason ?? "", /未检测到可用宿主模型/);
});

test("planSwarmDag forwards roleModels.planner and assigns per-role worker models with explicit precedence", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-planner-role-models-")));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, "lib"), { recursive: true });
  await mkdir(path.join(root, "components"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "role-model-demo", scripts: { typecheck: "tsc --noEmit" } }), "utf8");

  let observedPlannerModel;
  const roleModels = {
    planner: "anthropic/claude-sonnet-4-5",
    scout: "openai/gpt-4o-mini",
    worker: "anthropic/claude-opus-4",
    verifier: "openai/o3-mini",
  };

  const llmPlan = await planSwarmDag({
    goal: "分配不同模型协同开发",
    cwd: root,
    roleModels,
    plannerLlm: async ({ model }) => {
      observedPlannerModel = model;
      return JSON.stringify({
        planSummary: "按角色模型拆解",
        workers: [
          { id: "scout", name: "scout", rolePreset: "scout", role: "侦察", task: "只读侦察", needs: [] },
          { id: "impl", name: "impl", rolePreset: "worker", role: "实现", task: "编码实现", needs: ["scout"] },
          { id: "custom", name: "custom", rolePreset: "worker", model: "google/gemini-2.5-pro", role: "特例", task: "特例编码", needs: ["scout"] },
          { id: "verifier", name: "verifier", rolePreset: "verifier", role: "验收", task: "跑测验收", needs: ["impl", "custom"] },
        ],
      });
    },
  });

  assert.equal(observedPlannerModel, "anthropic/claude-sonnet-4-5");
  assert.equal(llmPlan.usedLlm, true);
  assert.equal(llmPlan.workers.find((w) => w.id === "scout")?.model, "openai/gpt-4o-mini");
  assert.equal(llmPlan.workers.find((w) => w.id === "impl")?.model, "anthropic/claude-opus-4");
  assert.equal(llmPlan.workers.find((w) => w.id === "custom")?.model, "google/gemini-2.5-pro");
  assert.equal(llmPlan.workers.find((w) => w.id === "verifier")?.model, "openai/o3-mini");

  const fallbackPlan = await planSwarmDag({
    goal: "前后端并行但无宿主模型",
    cwd: root,
    roleModels,
  });
  assert.equal(fallbackPlan.usedLlm, false);
  assert.equal(fallbackPlan.workers.find((w) => w.rolePreset === "scout")?.model, "openai/gpt-4o-mini");
  assert.equal(fallbackPlan.workers.find((w) => w.rolePreset === "worker")?.model, "anthropic/claude-opus-4");
  assert.equal(fallbackPlan.workers.find((w) => w.rolePreset === "verifier")?.model, "openai/o3-mini");
});
