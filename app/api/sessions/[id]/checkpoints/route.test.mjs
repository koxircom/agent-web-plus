import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-checkpoints-route-test-")));
const agentDir = path.join(root, "agent");
const repoDir = path.join(root, "repo");
const nonGitDir = path.join(root, "non-git");
const outsideDir = path.join(root, "outside");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

await mkdir(path.join(agentDir, "sessions", "--test-sessions--"), { recursive: true });
await mkdir(repoDir, { recursive: true });
await mkdir(nonGitDir, { recursive: true });
await mkdir(outsideDir, { recursive: true });

function runGitSync(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      LC_ALL: "C",
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();
}

runGitSync(repoDir, ["init", "-b", "main"]);
runGitSync(repoDir, ["config", "user.name", "Test User"]);
runGitSync(repoDir, ["config", "user.email", "test@example.invalid"]);
await writeFile(path.join(repoDir, "app.txt"), "initial-v0\n", "utf8");
runGitSync(repoDir, ["add", "app.txt"]);
runGitSync(repoDir, ["commit", "-m", "init"]);

const gitSessionId = "sess-git-001";
const nonGitSessionId = "sess-nongit-001";
const badPathSessionId = "sess-escape-001";

async function writeSessionFile(id, cwd) {
  const filePath = path.join(agentDir, "sessions", "--test-sessions--", `2026-11-29T00-00-00-000Z_${id}.jsonl`);
  const header = JSON.stringify({
    type: "session",
    version: 3,
    id,
    timestamp: "2026-11-29T00:00:00.000Z",
    cwd,
  });
  await writeFile(filePath, `${header}\n`, "utf8");
  return filePath;
}

await writeSessionFile(gitSessionId, repoDir);
await writeSessionFile(nonGitSessionId, nonGitDir);
// Parent segment `..` is rejected by isExistingPathWithinRoots even when targeting an existing dir.
await writeSessionFile(badPathSessionId, `${repoDir}/../outside`);

const jiti = createJiti(import.meta.url, {
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});
const { allowFileRoot } = await jiti.import("../../../../../lib/file-access.ts");
const { CHECKPOINT_REF_ROOT, captureSessionCheckpoint } = await jiti.import("../../../../../lib/git-checkpoint.ts");
const { clearWorkspaceActivityForTest, registerWorkspaceWriter, unregisterWorkspaceWriter } = await jiti.import("../../../../../lib/workspace-activity.ts");
const { GET, POST } = await jiti.import("./route.ts");

allowFileRoot(repoDir);
allowFileRoot(nonGitDir);

after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(root, { recursive: true, force: true });
});

function makeGetReq(id, headers = {}) {
  return new Request(`http://localhost:30141/api/sessions/${encodeURIComponent(id)}/checkpoints`, {
    method: "GET",
    headers: { host: "localhost:30141", ...headers },
  });
}

function makePostReq(id, body, headers = {}) {
  const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
  return new Request(`http://localhost:30141/api/sessions/${encodeURIComponent(id)}/checkpoints`, {
    method: "POST",
    headers: {
      host: "localhost:30141",
      origin: "http://localhost:30141",
      "sec-fetch-site": "same-origin",
      ...(hasContentType ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("GET lists hidden checkpoints without leaking host paths or tokens", async () => {
  await writeFile(path.join(repoDir, "app.txt"), "turn-1-body\n", "utf8");
  const cp1 = await captureSessionCheckpoint({
    cwd: repoDir,
    sessionId: gitSessionId,
    turnId: "turn-a",
    summary: `Updated ${repoDir}/app.txt with ghp_testfixture1234567890abcdef`,
  });
  assert.equal(cp1.captured, true);

  const response = await GET(makeGetReq(gitSessionId), { params: Promise.resolve({ id: gitSessionId }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");

  const body = await response.json();
  assert.equal(body.sessionId, gitSessionId);
  assert.equal(body.isGitRepo, true);
  assert.equal(body.checkpoints.length, 1);

  const item = body.checkpoints[0];
  assert.deepEqual(Object.keys(item).sort(), [
    "changedFilesCount",
    "createdAt",
    "hasConversationAnchor",
    "id",
    "ref",
    "summary",
    "turnId",
  ]);
  assert.equal(item.hasConversationAnchor, false);
  assert.equal(item.ref, cp1.checkpoint.ref);
  assert.equal(item.turnId, "turn-a");
  assert.equal(item.changedFilesCount, 1);

  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes(repoDir), "response must never expose host repo path");
  assert.ok(!serialized.includes(agentDir), "response must never expose agent dir path");
  assert.ok(!serialized.includes("ghp_testfixture1234567890abcdef"), "response must never expose tokens");
});

test("GET handles non-git workspace, missing session, disallowed path, cross-origin, and codex session", async () => {
  const nonGitRes = await GET(makeGetReq(nonGitSessionId), { params: Promise.resolve({ id: nonGitSessionId }) });
  assert.equal(nonGitRes.status, 200);
  assert.deepEqual(await nonGitRes.json(), {
    sessionId: nonGitSessionId,
    isGitRepo: false,
    checkpoints: [],
  });

  const missingRes = await GET(makeGetReq("does-not-exist"), { params: Promise.resolve({ id: "does-not-exist" }) });
  assert.equal(missingRes.status, 404);

  const deniedRes = await GET(makeGetReq(badPathSessionId), { params: Promise.resolve({ id: badPathSessionId }) });
  assert.equal(deniedRes.status, 403);

  const crossOriginRes = await GET(
    makeGetReq(gitSessionId, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
    { params: Promise.resolve({ id: gitSessionId }) },
  );
  assert.equal(crossOriginRes.status, 403);

  const codexRes = await GET(makeGetReq("codex:conn_1:thread_1"), {
    params: Promise.resolve({ id: "codex:conn_1:thread_1" }),
  });
  assert.equal(codexRes.status, 501);
});

test("POST enforces same-origin, JSON content-type, strict body validation, and ref namespace boundary", async () => {
  const validRef = `${CHECKPOINT_REF_ROOT}/${gitSessionId}/000001-turn-a`;

  const crossOrigin = await POST(
    makePostReq(gitSessionId, { ref: validRef }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
    { params: Promise.resolve({ id: gitSessionId }) },
  );
  assert.equal(crossOrigin.status, 403);

  const nonJson = await POST(
    makePostReq(gitSessionId, { ref: validRef }, { "content-type": "text/plain" }),
    { params: Promise.resolve({ id: gitSessionId }) },
  );
  assert.equal(nonJson.status, 415);

  const malformed = await POST(makePostReq(gitSessionId, "{bad-json"), {
    params: Promise.resolve({ id: gitSessionId }),
  });
  assert.equal(malformed.status, 400);

  const extraField = await POST(makePostReq(gitSessionId, { ref: validRef, force: true }), {
    params: Promise.resolve({ id: gitSessionId }),
  });
  assert.equal(extraField.status, 400);

  for (const unsafeRef of [
    "HEAD",
    "refs/heads/main",
    `${CHECKPOINT_REF_ROOT}/another-session/000001-turn-a`,
    `${CHECKPOINT_REF_ROOT}/${gitSessionId}/../other/000001-turn-a`,
  ]) {
    const rejected = await POST(makePostReq(gitSessionId, { ref: unsafeRef }), {
      params: Promise.resolve({ id: gitSessionId }),
    });
    assert.equal(rejected.status, 400, `must reject unsafe ref ${unsafeRef}`);
  }

  const missingRef = await POST(
    makePostReq(gitSessionId, { ref: `${CHECKPOINT_REF_ROOT}/${gitSessionId}/000999-missing` }),
    { params: Promise.resolve({ id: gitSessionId }) },
  );
  assert.equal(missingRef.status, 404);
});

test("POST rolls back workspace safely and creates reversible preRollbackRef", async () => {
  // Capture state 1
  await writeFile(path.join(repoDir, "app.txt"), "good-state\n", "utf8");
  const cpGood = await captureSessionCheckpoint({
    cwd: repoDir,
    sessionId: gitSessionId,
    turnId: "good",
    summary: "稳定状态",
  });
  assert.equal(cpGood.captured, true);

  // Mutate workspace in a later turn
  await writeFile(path.join(repoDir, "app.txt"), "broken-state\n", "utf8");
  await writeFile(path.join(repoDir, "temp-extra.txt"), "should-disappear\n", "utf8");

  const res = await POST(makePostReq(gitSessionId, { ref: cpGood.checkpoint.ref }), {
    params: Promise.resolve({ id: gitSessionId }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");

  const payload = await res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.restoredRef, cpGood.checkpoint.ref);
  assert.match(payload.preRollbackRef, new RegExp(`^${CHECKPOINT_REF_ROOT}/${gitSessionId}/\\d{6}-pre-rollback$`));
  assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "good-state\n");
  assert.equal(existsSync(path.join(repoDir, "temp-extra.txt")), false);

  // Undo the rollback via POST with preRollbackRef
  const undoRes = await POST(makePostReq(gitSessionId, { ref: payload.preRollbackRef }), {
    params: Promise.resolve({ id: gitSessionId }),
  });
  assert.equal(undoRes.status, 200);
  assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "broken-state\n");
  assert.equal(await readFile(path.join(repoDir, "temp-extra.txt"), "utf8"), "should-disappear\n");
});

test("POST supports mode validation, atomic file+tree rollback, files_only mode, and atomic undo", async () => {
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const atomicSessionId = "sess-atomic-001";
  const sessionsDir = path.join(agentDir, "sessions", "--test-sessions--");
  const sm = SessionManager.create(repoDir, sessionsDir, { id: atomicSessionId });

  const u1 = sm.appendMessage({ role: "user", content: "turn 1 prompt", timestamp: Date.now() });
  const a1 = sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "turn 1 answer" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  });
  await writeFile(path.join(repoDir, "app.txt"), "atomic-turn-1\n", "utf8");
  const cp1 = await captureSessionCheckpoint({
    cwd: repoDir,
    sessionId: atomicSessionId,
    turnId: "t1",
    leafEntryId: a1,
    userEntryId: u1,
    summary: "回合 1",
  });
  assert.equal(cp1.captured, true);

  const u2 = sm.appendMessage({ role: "user", content: "turn 2 prompt", timestamp: Date.now() });
  const a2 = sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "turn 2 answer" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  });
  await writeFile(path.join(repoDir, "app.txt"), "atomic-turn-2\n", "utf8");
  const cp2 = await captureSessionCheckpoint({
    cwd: repoDir,
    sessionId: atomicSessionId,
    turnId: "t2",
    leafEntryId: a2,
    userEntryId: u2,
    summary: "回合 2",
  });
  assert.equal(cp2.captured, true);

  // GET returns anchor metadata
  const getRes = await GET(makeGetReq(atomicSessionId), { params: Promise.resolve({ id: atomicSessionId }) });
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.checkpoints[0].hasConversationAnchor, true);
  assert.equal(getBody.checkpoints[0].leafEntryId, a2);
  assert.equal(getBody.checkpoints[0].userEntryId, u2);

  // Invalid mode returns 400
  const invalidMode = await POST(
    makePostReq(atomicSessionId, { ref: cp1.checkpoint.ref, mode: "invalid_mode" }),
    { params: Promise.resolve({ id: atomicSessionId }) },
  );
  assert.equal(invalidMode.status, 400);

  // files_only mode keeps turn 2 conversation intact
  const filesOnlyRes = await POST(
    makePostReq(atomicSessionId, { ref: cp1.checkpoint.ref, mode: "files_only" }),
    { params: Promise.resolve({ id: atomicSessionId }) },
  );
  assert.equal(filesOnlyRes.status, 200);
  const filesOnlyPayload = await filesOnlyRes.json();
  assert.equal(filesOnlyPayload.mode, "files_only");
  assert.equal(filesOnlyPayload.conversationRewound, false);
  assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "atomic-turn-1\n");
  assert.equal(SessionManager.open(sm.getSessionFile(), sessionsDir).buildSessionContext().messages.length, 4);

  // Restore back to turn 2 files before atomic rollback test
  await POST(
    makePostReq(atomicSessionId, { ref: filesOnlyPayload.preRollbackRef, mode: "files_only" }),
    { params: Promise.resolve({ id: atomicSessionId }) },
  );

  // Default atomic mode rewinds both files AND conversation tree
  const atomicRes = await POST(
    makePostReq(atomicSessionId, { ref: cp1.checkpoint.ref }),
    { params: Promise.resolve({ id: atomicSessionId }) },
  );
  assert.equal(atomicRes.status, 200);
  const atomicPayload = await atomicRes.json();
  assert.equal(atomicPayload.ok, true);
  assert.equal(atomicPayload.mode, "atomic");
  assert.equal(atomicPayload.conversationRewound, true);
  assert.equal(atomicPayload.targetEntryId, a1);
  assert.equal(atomicPayload.previousLeafEntryId, a2);
  assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "atomic-turn-1\n");
  const afterAtomicCtx = SessionManager.open(sm.getSessionFile(), sessionsDir).buildSessionContext();
  assert.equal(afterAtomicCtx.messages.length, 2);

  // Undo via preRollbackRef restores BOTH turn 2 files AND turn 2 conversation
  const undoRes = await POST(
    makePostReq(atomicSessionId, { ref: atomicPayload.preRollbackRef }),
    { params: Promise.resolve({ id: atomicSessionId }) },
  );
  assert.equal(undoRes.status, 200);
  const undoPayload = await undoRes.json();
  assert.equal(undoPayload.conversationRewound, true);
  assert.equal(undoPayload.targetEntryId, a2);
  assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "atomic-turn-2\n");
  const afterUndoCtx = SessionManager.open(sm.getSessionFile(), sessionsDir).buildSessionContext();
  assert.equal(afterUndoCtx.messages.length, 4);
});

test("POST returns HTTP 409 when another active writer holds the same workspace canonical path", async () => {
  clearWorkspaceActivityForTest();
  await writeFile(path.join(repoDir, "app.txt"), "before-concurrent-guard\n", "utf8");
  const cp = await captureSessionCheckpoint({
    cwd: repoDir,
    sessionId: gitSessionId,
    turnId: "turn-v2-guard",
    summary: "并发守卫基线",
  });
  assert.equal(cp.captured, true);

  await writeFile(path.join(repoDir, "app.txt"), "dirty-while-other-writes\n", "utf8");
  registerWorkspaceWriter({
    writerId: "other-active-session",
    kind: "session",
    cwd: repoDir,
    label: "另一个运行中的会话",
  });
  try {
    const blockedRes = await POST(
      makePostReq(gitSessionId, { ref: cp.checkpoint.ref, mode: "files_only" }),
      { params: Promise.resolve({ id: gitSessionId }) },
    );
    assert.equal(blockedRes.status, 409);
    const body = await blockedRes.json();
    assert.match(body.error, /活跃写入/);
    assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "dirty-while-other-writes\n");
  } finally {
    unregisterWorkspaceWriter("other-active-session", repoDir);
  }

  // Once the other writer finishes, rollback succeeds cleanly
  const okRes = await POST(
    makePostReq(gitSessionId, { ref: cp.checkpoint.ref, mode: "files_only" }),
    { params: Promise.resolve({ id: gitSessionId }) },
  );
  assert.equal(okRes.status, 200);
  assert.equal(await readFile(path.join(repoDir, "app.txt"), "utf8"), "before-concurrent-guard\n");
});

test("GET surfaces skipReason when capture was skipped due to repo-too-large", async () => {
  const skipDir = path.join(root, "repo-skip-large");
  await mkdir(skipDir, { recursive: true });
  runGitSync(skipDir, ["init", "-b", "main"]);
  runGitSync(skipDir, ["config", "user.name", "Test User"]);
  runGitSync(skipDir, ["config", "user.email", "test@example.invalid"]);
  for (let i = 0; i < 4; i += 1) {
    await writeFile(path.join(skipDir, `f-${i}.txt`), `v${i}\n`, "utf8");
  }
  const sid = "sess-skip-large-001";
  await writeSessionFile(sid, skipDir);
  allowFileRoot(skipDir);

  const cap = await captureSessionCheckpoint({ cwd: skipDir, sessionId: sid, maxFiles: 2 });
  assert.equal(cap.captured, false);
  assert.equal(cap.reason, "repo-too-large");

  const res = await GET(makeGetReq(sid), { params: Promise.resolve({ id: sid }) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.isGitRepo, true);
  assert.deepEqual(body.checkpoints, []);
  assert.equal(body.skipReason, "repo-too-large");
});
