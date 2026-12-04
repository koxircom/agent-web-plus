import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import {
  postDurableSwarmMessage,
  readDurableSwarmBoard,
  spawnDurableSwarmWorker,
  summarizeDurableEntriesUsage,
} from "./swarm-durable-tools-core.mjs";
import { evaluateToolCallSafety } from "./tool-safety-policy-core.mjs";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
});
const { createSwarmBoardStore } = await jiti.import("./swarm-board-store.ts");

test("swarm-durable-tools-core reads, posts messages, spawns workers atomically, and enforces readOnly & DAG constraints", async (t) => {
  const tmpBase = await mkdtemp(path.join(tmpdir(), "awp-durable-swarm-core-"));
  t.after(async () => rm(tmpBase, { recursive: true, force: true }));
  const boardsDir = path.join(tmpBase, "boards");
  const store = createSwarmBoardStore({ boardsDir });

  const board = store.createBoard({
    id: "sw-durable-core",
    title: "Durable Core Test",
    goal: "Collaborate inside durable sidecar",
    executionBackend: "durable",
    workers: [
      { id: "scout", name: "scout", role: "Scout", task: "Inspect repo", isolation: "shared" },
      { id: "impl", name: "impl", role: "Worker", task: "Implement feature", needs: ["scout"], isolation: "worktree" },
    ],
  });

  const readRes = readDurableSwarmBoard({ boardsDir, swarmId: board.id, sinceSeq: 0, limit: 20 });
  assert.equal(readRes.ok, true);
  assert.match(readRes.text, /@scout/);
  assert.match(readRes.text, /@impl/);

  const postRes = postDurableSwarmMessage({
    boardsDir,
    swarmId: board.id,
    workerId: "impl",
    workerName: "impl",
    body: "Started working on feature handoff",
    mentions: ["scout"],
    kind: "handoff",
  });
  assert.equal(postRes.ok, true);
  assert.equal(postRes.message.seq, 2);

  // Read-only role cannot spawn worker
  const roSpawn = spawnDurableSwarmWorker({
    boardsDir,
    swarmId: board.id,
    parentWorkerId: "scout",
    parentWorkerName: "scout",
    readOnly: true,
    name: "forbidden",
    prompt: "should fail",
  });
  assert.equal(roSpawn.ok, false);
  assert.match(roSpawn.error, /只读/);

  // Non-readonly worker spawns dynamic worker and updates disk board cleanly
  const okSpawn = spawnDurableSwarmWorker({
    boardsDir,
    swarmId: board.id,
    parentWorkerId: "impl",
    parentWorkerName: "impl",
    readOnly: false,
    name: "qa-extra",
    role: "Verifier",
    prompt: "Verify new module",
    dependsOn: ["impl"],
    isolation: "shared",
  });
  assert.equal(okSpawn.ok, true);
  assert.equal(okSpawn.worker.id, "qa-extra");

  const reloaded = store.reloadBoardFromDisk(board.id);
  assert.equal(reloaded?.workers.length, 3);
  assert.ok(reloaded?.workers.some((w) => w.id === "qa-extra" && w.spawnedByWorkerId === "impl"));
  assert.ok(reloaded?.messages.some((m) => m.seq === 2 && m.from === "impl"));
});

test("summarizeDurableEntriesUsage sums tokens, cache, steps, and cost across durable assistant entries", () => {
  const summary = summarizeDurableEntriesUsage([
    { id: 1, kind: "pi.user", model: [{ role: "user", content: "hi" }] },
    {
      id: 2,
      kind: "pi.assistant",
      model: [{
        role: "assistant",
        usage: { input: 120, output: 30, cacheRead: 50, cacheWrite: 10, totalTokens: 210, cost: { total: 0.012 } },
      }],
    },
    {
      id: 3,
      kind: "pi.assistant",
      model: [{
        role: "assistant",
        usage: { input: 80, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 100, cost: { total: 0.008 } },
      }],
    },
  ]);
  assert.deepEqual(summary, {
    input: 200,
    output: 50,
    cacheRead: 50,
    cacheWrite: 10,
    totalTokens: 310,
    cost: 0.02,
    steps: 2,
  });
});

test("tool-safety-policy read_only allows swarm_read_board and swarm_post_message while blocking swarm_spawn_worker", () => {
  assert.equal(evaluateToolCallSafety("read_only", "swarm_read_board", {}, undefined).decision, "allow");
  assert.equal(evaluateToolCallSafety("read_only", "swarm_post_message", { body: "sync" }, undefined).decision, "allow");
  assert.equal(evaluateToolCallSafety("read_only", "swarm_spawn_worker", { name: "x", prompt: "y" }, undefined).decision, "block");
});
