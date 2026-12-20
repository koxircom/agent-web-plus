import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  SWARM_WORKER_META_TYPE,
  isSwarmWorkerTaskPrompt,
  parseSwarmWorkerMeta,
  readSwarmWorkerMeta,
  swarmWorkerRelation,
} = await createJiti(import.meta.url).import("./swarm-worker-meta.ts");

test("parses persisted swarm worker metadata and task prompt prefix", () => {
  assert.equal(SWARM_WORKER_META_TYPE, "pi-web:swarm-worker");
  assert.equal(isSwarmWorkerTaskPrompt("[AWP Swarm 协作任务]\nSwarm ID: swarm-1"), true);
  assert.equal(isSwarmWorkerTaskPrompt("normal user request"), false);
  assert.equal(isSwarmWorkerTaskPrompt(null), false);

  const meta = parseSwarmWorkerMeta({
    version: 1, swarmId: "swarm-1", workerId: "worker-1", workerName: "ui-worker",
    parentSessionId: "parent-1", parentSessionPath: "/sessions/parent.jsonl", role: "implementer",
  });
  assert.deepEqual(meta, {
    version: 1, swarmId: "swarm-1", workerId: "worker-1", workerName: "ui-worker",
    role: "implementer", parentSessionId: "parent-1", parentSessionPath: "/sessions/parent.jsonl",
  });
  assert.equal(parseSwarmWorkerMeta({ version: 1, swarmId: "", workerId: "worker-1" }), null);
});

test("reads custom metadata and recognizes legacy worker sessions by parent + prompt", () => {
  const customEntries = [{
    type: "custom",
    id: "meta",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    customType: SWARM_WORKER_META_TYPE,
    data: { version: 1, swarmId: "swarm-2", workerId: "worker-2", workerName: "reviewer" },
  }];
  assert.equal(readSwarmWorkerMeta(customEntries)?.swarmId, "swarm-2");

  const legacy = readSwarmWorkerMeta([], {
    firstUserMessage: "[AWP Swarm 协作任务]\nSwarm ID: swarm-old",
    hasParentSession: true,
  });
  assert.equal(legacy?.swarmId, "");
  assert.equal(readSwarmWorkerMeta([], { firstUserMessage: "[AWP Swarm 协作任务]", hasParentSession: false }), null);

  assert.deepEqual(swarmWorkerRelation({ version: 1, swarmId: "swarm-2", workerId: "w", workerName: "reviewer", parentSessionId: "parent-2" }), {
    kind: "swarm_worker", parentSessionId: "parent-2", swarmId: "swarm-2", workerName: "reviewer",
  });
});
