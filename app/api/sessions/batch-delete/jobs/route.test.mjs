import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" } });
const { POST } = await jiti.import("./route.ts");
const { getSessionDeleteJobs } = await jiti.import("@/lib/session-delete-jobs.ts");
const { encodeCodexSessionId } = await jiti.import("@/lib/codex-connection-session-id.ts");

async function waitForTerminal(store, id) {
  for (let i = 0; i < 200; i++) {
    const info = store.get(id);
    if (info.status !== "running") return store.events(id, 0);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Isolated deletion job did not finish");
}

test("job route admits immutable multi-connection IDs and reports missing source without fallback", async t => {
  const dir = await mkdtemp(join(tmpdir(), "batch-delete-job-route-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR, previousFetch = globalThis.fetch;
  let dispatches = 0;
  process.env.PI_CODING_AGENT_DIR = dir;
  globalThis.fetch = async () => { dispatches++; throw new Error("must not dispatch for an unregistered source"); };
  t.after(async () => {
    globalThis.fetch = previousFetch;
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });

  const jobId = "multi-source-job-test-0001";
  const sessionId = encodeCodexSessionId("cc_323e4567-e89b-12d3-a456-426614174002", "01900000-0000-7000-8000-0000000000c3");
  const response = await POST(new Request("http://localhost/api/sessions/batch-delete/jobs", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: jobId, ids: [sessionId] }),
  }));
  assert.equal(response.status, 202);
  const store = getSessionDeleteJobs();
  const receipt = await waitForTerminal(store, jobId);
  const done = receipt.frames.at(-1).frame;
  assert.equal(dispatches, 0);
  assert.equal(done.type, "done");
  assert.equal(done.results[0].state, "not_started");
  assert.match(done.results[0].error, /来源连接身份无法核验/);
  assert.deepEqual(done.deletedSessionIds, []);
});
