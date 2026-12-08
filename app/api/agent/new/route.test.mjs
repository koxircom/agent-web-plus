import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
  interopDefault: true,
});
const { resolveExecutionEngine } = await jiti.import("../../../../lib/execution-engine-context.ts");
const { createPromptDeliveryStore, validPromptRequestId, isPromptCoordinationUncertain } =
  await jiti.import("../../../../lib/prompt-delivery.ts");
const { SessionManager } = await import("@earendil-works/pi-coding-agent");

const routeSource = readFileSync(new URL("./route.ts", import.meta.url), "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
  .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
  .replace("export async function POST", "async function POST")
  .replace(
    'await (await import("@/lib/execution-engines/codex-engine")).createCodexSession',
    "await createCodexFixture",
  );

class CodexBridgeError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

test("BUG-3 regression: ensure_session with persist=true flushes 0-message .jsonl + sessionName to disk and keeps SessionManager append-safe", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "awp-new-ensure-persist-"));
  const workDir = join(root, "ws");
  const sessionDir = join(root, "nested", "sessions");
  mkdirSync(workDir, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const sm = SessionManager.create(workDir, sessionDir);
  const realSessionId = sm.getSessionId();
  const cachedPaths = [];
  let cacheInvalidated = 0;

  const session = {
    sessionFile: sm.getSessionFile() ?? "",
    inner: {
      model: { provider: "openai", id: "gpt-5.4" },
      agent: { state: { thinkingLevel: "medium" } },
      sessionManager: sm,
    },
    send: async () => {
      throw new Error("ensure_session must not call send()");
    },
  };

  const store = createPromptDeliveryStore(root);
  const startCalls = [];
  const POST = vm.runInNewContext(stripTypeScriptTypes(routeSource) + "\nPOST", {
    CodexBridgeError,
    resolveExecutionEngine,
    RangeError,
    readExecutionEngineSettings: async () => ({ defaultEngine: "pi" }),
    Response: { json: (body) => ({ body, status: 200 }) },
    createCodexFixture: async () => ({ sessionId: "codex:unused" }),
    NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) },
    existsSync,
    mkdirSync,
    writeFileSync,
    dirname,
    randomUUID,
    validPromptRequestId,
    isPromptCoordinationUncertain,
    runPromptDelivery: store.run,
    getPromptReceipt: store.receipt,
    allowFileRoot: () => {},
    resolveRequestWebUser: () => null,
    isCwdAllowedForUser: () => true,
    isModelAllowedByPermissions: () => true,
    READ_ONLY_AGENT_TOOLS: [],
    WRITE_AGENT_TOOLS: new Set(),
    resolveEffectiveUserPermissionsForUser: async () => null,
    recordSessionOwner: () => {},
    cacheSessionPath: (sid, fp) => cachedPaths.push({ sid, fp }),
    invalidateSessionListCache: () => {
      cacheInvalidated += 1;
    },
    startRpcSession: async (...args) => {
      startCalls.push(args);
      return { session, realSessionId };
    },
    Error,
    Set,
    String,
  });

  // Before ensure_session, SessionManager has not flushed an empty session to disk
  const targetFile = sm.getSessionFile();
  assert.ok(targetFile);
  assert.equal(existsSync(targetFile), false);

  const res = await POST({
    json: async () => ({
      cwd: workDir,
      engine: "pi",
      type: "ensure_session",
      persist: true,
      sessionName: "多代理协作会话",
      provider: "openai",
      modelId: "gpt-5.4",
      thinkingLevel: "medium",
    }),
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.sessionId, realSessionId);
  assert.equal(res.body.sessionFile, targetFile);
  assert.deepEqual(JSON.parse(JSON.stringify(res.body.model)), { provider: "openai", modelId: "gpt-5.4" });
  assert.equal(res.body.thinkingLevel, "medium");
  assert.deepEqual(JSON.parse(JSON.stringify(startCalls[0][3])), {
    initialModel: { provider: "openai", modelId: "gpt-5.4" },
    thinkingLevel: "medium",
  });

  // File exists on disk immediately with header + session_info
  assert.equal(existsSync(targetFile), true);
  const lines = readFileSync(targetFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(lines[0].type, "session");
  assert.equal(lines[0].id, realSessionId);
  assert.equal(lines[1].type, "session_info");
  assert.equal(lines[1].name, "多代理协作会话");

  // SessionManager.flushed must be true so a subsequent message appends rather than throwing EEXIST
  assert.equal(sm.flushed, true);
  sm.appendMessage({
    role: "user",
    content: [{ type: "text", text: "启动多代理协作" }],
    timestamp: Date.now(),
  });
  const afterMsgLines = readFileSync(targetFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(afterMsgLines.length, 3);
  assert.equal(afterMsgLines[2].type, "message");
  assert.deepEqual(cachedPaths, [{ sid: realSessionId, fp: targetFile }]);
  assert.equal(cacheInvalidated, 2);
});

test("BUG-3 regression: ensure_session without persist=true keeps 0-message session unpersisted on disk", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "awp-new-ensure-nopersist-"));
  const workDir = join(root, "ws");
  const sessionDir = join(root, "sessions");
  mkdirSync(workDir, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const sm = SessionManager.create(workDir, sessionDir);
  const realSessionId = sm.getSessionId();
  const session = {
    sessionFile: sm.getSessionFile() ?? "",
    inner: {
      model: { provider: "openai", id: "gpt-5.4" },
      agent: { state: { thinkingLevel: "off" } },
      sessionManager: sm,
    },
    send: async () => null,
  };
  const store = createPromptDeliveryStore(root);
  const POST = vm.runInNewContext(stripTypeScriptTypes(routeSource) + "\nPOST", {
    CodexBridgeError,
    resolveExecutionEngine,
    RangeError,
    readExecutionEngineSettings: async () => ({ defaultEngine: "pi" }),
    Response: { json: (body) => ({ body, status: 200 }) },
    createCodexFixture: async () => ({ sessionId: "codex:unused" }),
    NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) },
    existsSync,
    mkdirSync,
    writeFileSync,
    dirname,
    randomUUID,
    validPromptRequestId,
    isPromptCoordinationUncertain,
    runPromptDelivery: store.run,
    getPromptReceipt: store.receipt,
    allowFileRoot: () => {},
    resolveRequestWebUser: () => null,
    isCwdAllowedForUser: () => true,
    isModelAllowedByPermissions: () => true,
    READ_ONLY_AGENT_TOOLS: [],
    WRITE_AGENT_TOOLS: new Set(),
    resolveEffectiveUserPermissionsForUser: async () => null,
    recordSessionOwner: () => {},
    cacheSessionPath: () => {},
    invalidateSessionListCache: () => {},
    startRpcSession: async () => ({ session, realSessionId }),
    Error,
    Set,
    String,
  });

  const res = await POST({
    json: async () => ({
      cwd: workDir,
      engine: "pi",
      type: "ensure_session",
    }),
  });
  assert.equal(res.status, 200);
  assert.equal(existsSync(sm.getSessionFile()), false);
  assert.equal(sm.flushed, false);
});
