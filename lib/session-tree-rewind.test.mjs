import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  CHECKPOINT_REF_ROOT,
  FS_CHECKPOINT_REF_ROOT,
  CheckpointError,
  captureSessionCheckpoint,
  listSessionCheckpoints,
} = await jiti.import("./git-checkpoint.ts");
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const {
  executeAtomicCheckpointRollback,
  readEffectiveSessionLeafId,
  resolveCheckpointConversationAnchor,
} = await jiti.import("./session-tree-rewind.ts");
const { clearWorkspaceActivityForTest, registerWorkspaceWriter, unregisterWorkspaceWriter } = await jiti.import("./workspace-activity.ts");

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

async function createTwoTurnFixture(t, options = { withAnchors: true }) {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-tree-rewind-test-")));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const repoDir = path.join(root, "repo");
  const sessionDir = path.join(root, "sessions");
  await mkdir(repoDir, { recursive: true });
  await mkdir(sessionDir, { recursive: true });

  runGitSync(repoDir, ["init", "-b", "main"]);
  runGitSync(repoDir, ["config", "user.name", "Test User"]);
  runGitSync(repoDir, ["config", "user.email", "test@example.invalid"]);
  await writeFile(path.join(repoDir, "app.txt"), "v0\n", "utf8");
  runGitSync(repoDir, ["add", "app.txt"]);
  runGitSync(repoDir, ["commit", "-m", "initial"]);

  const sm = SessionManager.create(repoDir, sessionDir);
  const sessionId = sm.getSessionId();

  // Turn 1
  const u1 = sm.appendMessage({ role: "user", content: "implement v1", timestamp: Date.now() });
  const a1 = sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "implemented v1" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  });
  await writeFile(path.join(repoDir, "app.txt"), "v1\n", "utf8");
  const cp1 = await captureSessionCheckpoint({
    cwd: repoDir,
    sessionId,
    turnId: options.withAnchors ? "turn-1" : "legacy-turn-1",
    summary: "回合 1",
    ...(options.withAnchors ? { leafEntryId: a1, userEntryId: u1 } : {}),
  });
  assert.equal(cp1.captured, true);

  // Turn 2
  const u2 = sm.appendMessage({ role: "user", content: "implement v2", timestamp: Date.now() });
  const a2 = sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "implemented v2" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  });
  await writeFile(path.join(repoDir, "app.txt"), "v2\n", "utf8");
  await writeFile(path.join(repoDir, "extra.txt"), "turn2-only\n", "utf8");
  const cp2 = await captureSessionCheckpoint({
    cwd: repoDir,
    sessionId,
    turnId: options.withAnchors ? "turn-2" : "legacy-turn-2",
    summary: "回合 2",
    ...(options.withAnchors ? { leafEntryId: a2, userEntryId: u2 } : {}),
  });
  assert.equal(cp2.captured, true);

  const sessionFile = sm.getSessionFile();
  assert.ok(sessionFile);

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  });

  const deps = {
    getRpcSession: () => undefined,
    resolveSessionPath: async (sid) => (sid === sessionId ? sessionFile : null),
  };

  return { root, repoDir, sessionDir, sessionFile, sessionId, u1, a1, u2, a2, cp1, cp2, deps };
}

test("executes two-turn atomic rollback (Git + JSONL) and atomic undo cleanly", async (t) => {
  const fx = await createTwoTurnFixture(t, { withAnchors: true });

  const rolledBack = await executeAtomicCheckpointRollback({
    sessionId: fx.sessionId,
    cwd: fx.repoDir,
    ref: fx.cp1.checkpoint.ref,
    mode: "atomic",
    deps: fx.deps,
  });

  assert.equal(rolledBack.ok, true);
  assert.equal(rolledBack.mode, "atomic");
  assert.equal(rolledBack.restoredRef, fx.cp1.checkpoint.ref);
  assert.equal(rolledBack.conversationRewound, true);
  assert.equal(rolledBack.targetEntryId, fx.a1);
  assert.equal(rolledBack.previousLeafEntryId, fx.a2);
  assert.match(rolledBack.preRollbackRef, new RegExp(`^${CHECKPOINT_REF_ROOT}/${fx.sessionId}/\\d{6}-pre-rollback$`));

  // Workspace files must be back at Turn 1
  assert.equal(await readFile(path.join(fx.repoDir, "app.txt"), "utf8"), "v1\n");
  assert.equal(existsSync(path.join(fx.repoDir, "extra.txt")), false);

  // Cold JSONL reopened from disk must reflect Turn 1 leaf and retain Turn 2 entries for undo
  const reopened1 = SessionManager.open(fx.sessionFile, fx.sessionDir);
  assert.equal(readEffectiveSessionLeafId(reopened1), fx.a1);
  const ctx1 = reopened1.buildSessionContext();
  assert.equal(ctx1.messages.length, 2);
  assert.equal(ctx1.messages[0].content, "implement v1");
  assert.ok(reopened1.getEntry(fx.a2), "Turn 2 branch entry must stay preserved for undo");

  // Pre-rollback snapshot must carry previousLeafEntryId (a2)
  const listed = await listSessionCheckpoints(fx.repoDir, fx.sessionId);
  const preCheckpoint = listed.checkpoints.find((c) => c.ref === rolledBack.preRollbackRef);
  assert.equal(preCheckpoint?.leafEntryId, fx.a2);
  assert.equal(preCheckpoint?.userEntryId, fx.u2);

  // Atomic undo using preRollbackRef must restore both Turn 2 files AND Turn 2 conversation leaf
  const undone = await executeAtomicCheckpointRollback({
    sessionId: fx.sessionId,
    cwd: fx.repoDir,
    ref: rolledBack.preRollbackRef,
    mode: "atomic",
    deps: fx.deps,
  });
  assert.equal(undone.ok, true);
  assert.equal(undone.conversationRewound, true);
  assert.equal(undone.targetEntryId, fx.a2);
  assert.equal(undone.previousLeafEntryId, fx.a1);
  assert.equal(await readFile(path.join(fx.repoDir, "app.txt"), "utf8"), "v2\n");
  assert.equal(await readFile(path.join(fx.repoDir, "extra.txt"), "utf8"), "turn2-only\n");

  const reopened2 = SessionManager.open(fx.sessionFile, fx.sessionDir);
  assert.equal(readEffectiveSessionLeafId(reopened2), fx.a2);
  assert.equal(reopened2.buildSessionContext().messages.length, 4);
});

test("compensates workspace files automatically when Step 2 fails or is cancelled", async (t) => {
  const fx = await createTwoTurnFixture(t, { withAnchors: true });

  await assert.rejects(
    () =>
      executeAtomicCheckpointRollback({
        sessionId: fx.sessionId,
        cwd: fx.repoDir,
        ref: fx.cp1.checkpoint.ref,
        mode: "atomic",
        deps: {
          ...fx.deps,
          rewindSessionConversationTree: async () => {
            throw new Error("模拟对话树写入失败");
          },
        },
      }),
    (err) => err instanceof CheckpointError && err.message.includes("已自动恢复回滚前的工作区文件"),
  );

  // Files MUST be compensated back to Turn 2 (no half-rolled-back state!)
  assert.equal(await readFile(path.join(fx.repoDir, "app.txt"), "utf8"), "v2\n");
  assert.equal(await readFile(path.join(fx.repoDir, "extra.txt"), "utf8"), "turn2-only\n");
  const afterFail = SessionManager.open(fx.sessionFile, fx.sessionDir);
  assert.equal(readEffectiveSessionLeafId(afterFail), fx.a2);

  // Also test cancelled extension hook in Step 2 -> must compensate workspace files too
  await assert.rejects(
    () =>
      executeAtomicCheckpointRollback({
        sessionId: fx.sessionId,
        cwd: fx.repoDir,
        ref: fx.cp1.checkpoint.ref,
        mode: "atomic",
        deps: {
          ...fx.deps,
          rewindSessionConversationTree: async () => ({
            rewound: false,
            cancelled: true,
            leafEntryId: fx.a2,
          }),
        },
      }),
    (err) => err instanceof CheckpointError && err.message.includes("已被取消") && err.message.includes("已自动恢复回滚前的工作区文件"),
  );
  assert.equal(await readFile(path.join(fx.repoDir, "app.txt"), "utf8"), "v2\n");
  assert.equal(await readFile(path.join(fx.repoDir, "extra.txt"), "utf8"), "turn2-only\n");
});

test("supports files_only mode without rewinding conversation tree", async (t) => {
  const fx = await createTwoTurnFixture(t, { withAnchors: true });

  const result = await executeAtomicCheckpointRollback({
    sessionId: fx.sessionId,
    cwd: fx.repoDir,
    ref: fx.cp1.checkpoint.ref,
    mode: "files_only",
    deps: fx.deps,
  });

  assert.equal(result.ok, true);
  assert.equal(result.mode, "files_only");
  assert.equal(result.conversationRewound, false);
  assert.equal(await readFile(path.join(fx.repoDir, "app.txt"), "utf8"), "v1\n");
  assert.equal(existsSync(path.join(fx.repoDir, "extra.txt")), false);

  const reopened = SessionManager.open(fx.sessionFile, fx.sessionDir);
  assert.equal(readEffectiveSessionLeafId(reopened), fx.a2);
  assert.equal(reopened.buildSessionContext().messages.length, 4);
});

test("stays backward compatible with legacy checkpoints that lack conversation anchors", async (t) => {
  const fx = await createTwoTurnFixture(t, { withAnchors: false });

  const result = await executeAtomicCheckpointRollback({
    sessionId: fx.sessionId,
    cwd: fx.repoDir,
    ref: fx.cp1.checkpoint.ref,
    mode: "atomic",
    deps: fx.deps,
  });

  assert.equal(result.ok, true);
  assert.equal(result.conversationRewound, false);
  assert.equal(result.targetEntryId, null);
  assert.equal(await readFile(path.join(fx.repoDir, "app.txt"), "utf8"), "v1\n");
  assert.equal(existsSync(path.join(fx.repoDir, "extra.txt")), false);

  const reopened = SessionManager.open(fx.sessionFile, fx.sessionDir);
  assert.equal(readEffectiveSessionLeafId(reopened), fx.a2);
  assert.equal(reopened.buildSessionContext().messages.length, 4);
});

test("resolveCheckpointConversationAnchor prioritizes leafEntryId -> userEntryId -> turnId", async (t) => {
  const fx = await createTwoTurnFixture(t, { withAnchors: true });

  const byLeaf = await resolveCheckpointConversationAnchor(
    fx.sessionId,
    { leafEntryId: fx.a1, userEntryId: fx.u1, turnId: fx.u2 },
    fx.deps,
  );
  assert.deepEqual(byLeaf, { targetEntryId: fx.a1, currentLeafEntryId: fx.a2 });

  const byUser = await resolveCheckpointConversationAnchor(
    fx.sessionId,
    { leafEntryId: "missing-leaf", userEntryId: fx.u1, turnId: fx.u2 },
    fx.deps,
  );
  assert.deepEqual(byUser, { targetEntryId: fx.u1, currentLeafEntryId: fx.a2 });

  const byTurn = await resolveCheckpointConversationAnchor(
    fx.sessionId,
    { leafEntryId: "missing-leaf", userEntryId: "missing-user", turnId: fx.u1 },
    fx.deps,
  );
  assert.deepEqual(byTurn, { targetEntryId: fx.u1, currentLeafEntryId: fx.a2 });
});

test("rewinds live RpcSession via rewindToEntryForRollback while preserving pinned tool selection", async (t) => {
  const fx = await createTwoTurnFixture(t, { withAnchors: true });
  const sm = SessionManager.open(fx.sessionFile, fx.sessionDir);
  sm.appendCustomEntry("pi-web:tool-selection", { version: 1, tools: ["read"] });
  const pinnedLeaf = sm.getLeafId();

  let activeTools = ["read"];
  const setToolCalls = [];
  const inner = {
    sessionId: fx.sessionId,
    sessionFile: fx.sessionFile,
    sessionManager: sm,
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    settingsManager: { getDefaultTools: () => undefined, getShellPath: () => undefined, setProjectTrusted: () => {} },
    extensionRunner: { getRegisteredCommands: () => [] },
    agent: { state: { messages: sm.buildSessionContext().messages } },
    getActiveToolNames: () => [...activeTools],
    setActiveToolsByName: (names) => {
      activeTools = [...names];
      setToolCalls.push([...names]);
    },
    getAllTools: () => [{ name: "read" }, { name: "bash" }, { name: "edit" }],
    navigateTree: async (targetId) => {
      // Simulate pi restoring transcript tools during tree navigation
      activeTools = ["read", "bash", "edit"];
      sm.branch(targetId);
      return { cancelled: false };
    },
    subscribe: () => () => {},
    dispose: () => {},
  };

  const wrapper = new AgentSessionWrapper(inner);
  wrapper.start();
  t.after(async () => {
    await wrapper.shutdown().catch(() => {});
  });

  assert.equal(wrapper.getCurrentLeafEntryId(), pinnedLeaf);
  const rolledBack = await executeAtomicCheckpointRollback({
    sessionId: fx.sessionId,
    cwd: fx.repoDir,
    ref: fx.cp1.checkpoint.ref,
    mode: "atomic",
    deps: {
      getRpcSession: (sid) => (sid === fx.sessionId ? wrapper : undefined),
    },
  });

  assert.equal(rolledBack.ok, true);
  assert.equal(rolledBack.conversationRewound, true);
  assert.equal(rolledBack.targetEntryId, fx.a1);
  assert.equal(rolledBack.previousLeafEntryId, pinnedLeaf);
  assert.equal(wrapper.getCurrentLeafEntryId(), fx.a1);
  assert.deepEqual(activeTools, ["read"]);
  assert.ok(setToolCalls.length >= 1);

  const reopened = SessionManager.open(fx.sessionFile, fx.sessionDir);
  assert.equal(readEffectiveSessionLeafId(reopened), fx.a1);
  assert.equal(reopened.buildSessionContext().messages.length, 2);
});

test("executes non-git atomic rollback (filesystem snapshot + JSONL), compensation, and atomic undo cleanly", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-nongit-rewind-test-")));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const wsDir = path.join(root, "workspace");
  const sessionDir = path.join(root, "sessions");
  await mkdir(wsDir, { recursive: true });
  await mkdir(sessionDir, { recursive: true });

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  });

  const sm = SessionManager.create(wsDir, sessionDir);
  const sessionId = sm.getSessionId();

  const u1 = sm.appendMessage({ role: "user", content: "nongit turn 1", timestamp: Date.now() });
  const a1 = sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "nongit answer 1" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  });
  await writeFile(path.join(wsDir, "doc.txt"), "nongit-v1\n", "utf8");
  const cp1 = await captureSessionCheckpoint({
    cwd: wsDir,
    sessionId,
    turnId: "t1",
    leafEntryId: a1,
    userEntryId: u1,
  });
  assert.equal(cp1.captured, true);
  assert.match(cp1.checkpoint.ref, new RegExp(`^${FS_CHECKPOINT_REF_ROOT}/${sessionId}/`));

  const u2 = sm.appendMessage({ role: "user", content: "nongit turn 2", timestamp: Date.now() });
  const a2 = sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "nongit answer 2" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  });
  await writeFile(path.join(wsDir, "doc.txt"), "nongit-v2\n", "utf8");
  await writeFile(path.join(wsDir, "added.txt"), "turn2-file\n", "utf8");
  const cp2 = await captureSessionCheckpoint({
    cwd: wsDir,
    sessionId,
    turnId: "t2",
    leafEntryId: a2,
    userEntryId: u2,
  });
  assert.equal(cp2.captured, true);

  const sessionFile = sm.getSessionFile();
  const deps = {
    getRpcSession: () => undefined,
    resolveSessionPath: async (sid) => (sid === sessionId ? sessionFile : null),
  };

  // Step 2 failure must compensate filesystem snapshot back to v2
  await assert.rejects(
    () =>
      executeAtomicCheckpointRollback({
        sessionId,
        cwd: wsDir,
        ref: cp1.checkpoint.ref,
        mode: "atomic",
        deps: {
          ...deps,
          rewindSessionConversationTree: async () => {
            throw new Error("模拟非 Git 对话树失败");
          },
        },
      }),
    (err) => err instanceof CheckpointError && err.message.includes("已自动恢复回滚前的工作区文件"),
  );
  assert.equal(await readFile(path.join(wsDir, "doc.txt"), "utf8"), "nongit-v2\n");
  assert.equal(await readFile(path.join(wsDir, "added.txt"), "utf8"), "turn2-file\n");

  // Real atomic rollback on non-git workspace
  const rolledBack = await executeAtomicCheckpointRollback({
    sessionId,
    cwd: wsDir,
    ref: cp1.checkpoint.ref,
    mode: "atomic",
    deps,
  });
  assert.equal(rolledBack.ok, true);
  assert.equal(rolledBack.conversationRewound, true);
  assert.equal(rolledBack.targetEntryId, a1);
  assert.equal(await readFile(path.join(wsDir, "doc.txt"), "utf8"), "nongit-v1\n");
  assert.equal(existsSync(path.join(wsDir, "added.txt")), false);
  assert.equal(readEffectiveSessionLeafId(SessionManager.open(sessionFile, sessionDir)), a1);

  // Atomic undo
  const undone = await executeAtomicCheckpointRollback({
    sessionId,
    cwd: wsDir,
    ref: rolledBack.preRollbackRef,
    mode: "atomic",
    deps,
  });
  assert.equal(undone.ok, true);
  assert.equal(undone.conversationRewound, true);
  assert.equal(undone.targetEntryId, a2);
  assert.equal(await readFile(path.join(wsDir, "doc.txt"), "utf8"), "nongit-v2\n");
  assert.equal(await readFile(path.join(wsDir, "added.txt"), "utf8"), "turn2-file\n");
  assert.equal(readEffectiveSessionLeafId(SessionManager.open(sessionFile, sessionDir)), a2);
});

test("V2 guard: executeAtomicCheckpointRollback blocks with 409 when active writer exists on same workspace and allows 3 independent workspaces concurrently", async (t) => {
  clearWorkspaceActivityForTest();
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-rewind-v2-")));
  const agentDir = path.join(root, "agent");
  await mkdir(agentDir, { recursive: true });
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    clearWorkspaceActivityForTest();
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    await rm(root, { recursive: true, force: true });
  });

  const makeWorkspaceSession = async (idx) => {
    const wsDir = path.join(root, `ws-${idx}`);
    const sessDir = path.join(agentDir, "sessions", `proj-${idx}`);
    await mkdir(wsDir, { recursive: true });
    await mkdir(sessDir, { recursive: true });
    const sm = SessionManager.create(wsDir, sessDir);
    const sid = sm.getSessionId();
    const u1 = sm.appendMessage({ role: "user", content: `u1-${idx}`, timestamp: Date.now() });
    const a1 = sm.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `a1-${idx}` }],
      api: "anthropic-messages",
      provider: "anthropic",
      model: "claude-test",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: Date.now(),
    });
    await writeFile(path.join(wsDir, "file.txt"), `v1-${idx}\n`, "utf8");
    const cp1 = await captureSessionCheckpoint({ cwd: wsDir, sessionId: sid, turnId: "t1", leafEntryId: a1, userEntryId: u1 });
    assert.equal(cp1.captured, true);

    await writeFile(path.join(wsDir, "file.txt"), `v2-${idx}\n`, "utf8");
    return { wsDir, sid, ref1: cp1.checkpoint.ref, sessionFile: sm.getSessionFile() };
  };

  const [s1, s2, s3] = await Promise.all([
    makeWorkspaceSession(1),
    makeWorkspaceSession(2),
    makeWorkspaceSession(3),
  ]);

  // 1) Active writer on ws-1 blocks rollback on ws-1 with 409 without mutating files
  registerWorkspaceWriter({
    writerId: "swarm:sw1:shared-worker",
    kind: "swarm_worker",
    cwd: s1.wsDir,
    label: "Swarm 共享写入者",
  });
  await assert.rejects(
    () =>
      executeAtomicCheckpointRollback({
        sessionId: s1.sid,
        cwd: s1.wsDir,
        ref: s1.ref1,
        mode: "files_only",
        deps: {
          getRpcSession: () => undefined,
          resolveSessionPath: async (id) => (id === s1.sid ? s1.sessionFile : null),
        },
      }),
    (err) => err instanceof CheckpointError && err.statusCode === 409 && /活跃写入/.test(err.message),
  );
  assert.equal(await readFile(path.join(s1.wsDir, "file.txt"), "utf8"), "v2-1\n");

  // External writer injected via deps.listExternalWorkspaceWriters (Wave 2 Durable integration point) also blocks with 409
  unregisterWorkspaceWriter("swarm:sw1:shared-worker", s1.wsDir);
  await assert.rejects(
    () =>
      executeAtomicCheckpointRollback({
        sessionId: s1.sid,
        cwd: s1.wsDir,
        ref: s1.ref1,
        mode: "files_only",
        deps: {
          getRpcSession: () => undefined,
          resolveSessionPath: async (id) => (id === s1.sid ? s1.sessionFile : null),
          listExternalWorkspaceWriters: async (cwd) => [
            {
              writerId: "durable:conv-99",
              kind: "durable",
              cwd,
              canonicalRoot: cwd,
              label: "Durable Sidecar 任务 #99",
              registeredAt: new Date().toISOString(),
            },
          ],
        },
      }),
    (err) => err instanceof CheckpointError && err.statusCode === 409 && /Durable Sidecar/.test(err.message),
  );

  // 2) 3 independent workspaces execute concurrent atomic rollbacks with zero cross-blocking
  const sessionMap = new Map([
    [s1.sid, s1.sessionFile],
    [s2.sid, s2.sessionFile],
    [s3.sid, s3.sessionFile],
  ]);
  const results = await Promise.all(
    [s1, s2, s3].map((s) =>
      executeAtomicCheckpointRollback({
        sessionId: s.sid,
        cwd: s.wsDir,
        ref: s.ref1,
        mode: "atomic",
        deps: {
          getRpcSession: () => undefined,
          resolveSessionPath: async (id) => sessionMap.get(id) ?? null,
        },
      }),
    ),
  );
  assert.equal(results.every((r) => r.ok === true), true);
  assert.equal(await readFile(path.join(s1.wsDir, "file.txt"), "utf8"), "v1-1\n");
  assert.equal(await readFile(path.join(s2.wsDir, "file.txt"), "utf8"), "v1-2\n");
  assert.equal(await readFile(path.join(s3.wsDir, "file.txt"), "utf8"), "v1-3\n");
});
