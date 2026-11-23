import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createSubagentController, resolveSubagentModel, resolveSubagentThinking } = await jiti.import("./subagent-runtime.ts");
const { SUBAGENT_NOTIFICATION_PREFIX } = await jiti.import("./subagent-extension.ts");

function completedRun() {
  return {
    sessionId: "child-session",
    sessionPath: "/tmp/child.jsonl",
    parentSessionId: "parent-session",
    parentToolCallId: "tool-call",
    profile: "Explore",
    description: "Inspect parser",
    task: "Find the parser",
    runInBackground: true,
    status: "completed",
    createdAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:01:00.000Z",
    result: "Parser found",
  };
}

test("subagent model and thinking resolution honors per-profile overrides and explicit parameters", () => {
  const models = [
    { provider: "cliproxyapi", id: "gemini-3.8-flash-high" },
    { provider: "openai-codex", id: "gpt-5.6-luna" },
    { provider: "anthropic", id: "claude-sonnet" },
    { provider: "meta", id: "llama-3" },
  ];
  const byKey = new Map(models.map((model) => [`${model.provider}/${model.id}`, model]));
  const runtime = {
    getModel: (provider, id) => byKey.get(`${provider}/${id}`),
    getModels: () => models,
  };
  const gemini = byKey.get("cliproxyapi/gemini-3.8-flash-high");
  const luna = byKey.get("openai-codex/gpt-5.6-luna");
  const claude = byKey.get("anthropic/claude-sonnet");
  const llama = byKey.get("meta/llama-3");

  // 1. Explicit model is highest priority
  assert.strictEqual(
    resolveSubagentModel(runtime, "openai-codex/gpt-5.6-luna", "cliproxyapi/gemini-3.8-flash-high", "meta/llama-3", claude.id),
    luna,
  );

  // 2. Profile override takes precedence over global subagentModel and profile frontmatter
  assert.strictEqual(
    resolveSubagentModel(runtime, undefined, "cliproxyapi/gemini-3.8-flash-high", "meta/llama-3", claude.id),
    gemini,
  );
  assert.strictEqual(
    resolveSubagentModel(runtime, "  ", "cliproxyapi/gemini-3.8-flash-high", "meta/llama-3", claude.id),
    gemini,
  );

  // 3. Global subagentModel takes precedence over profile frontmatter if no profile override
  assert.strictEqual(
    resolveSubagentModel(runtime, undefined, null, "meta/llama-3", claude.id),
    llama,
  );

  // 4. Profile frontmatter model is used when no overrides
  assert.strictEqual(
    resolveSubagentModel(runtime, undefined, null, null, "anthropic/claude-sonnet"),
    claude,
  );

  // 5. Undefined when nothing specified
  assert.equal(resolveSubagentModel(runtime, undefined, null, null, undefined), undefined);

  // Thinking resolution:
  // 1. Explicit call thinking
  assert.equal(resolveSubagentThinking("max", "high", "medium", "low"), "max");
  assert.equal(resolveSubagentThinking("  ", "high", "medium", "low"), "high");

  // 2. Profile override thinking
  assert.equal(resolveSubagentThinking(undefined, "high", "medium", "low"), "high");

  // 3. Profile frontmatter thinking
  assert.equal(resolveSubagentThinking(undefined, null, "medium", "low"), "medium");

  // 4. Inherit parent thinking
  assert.equal(resolveSubagentThinking(undefined, null, undefined, "low"), "low");
});

test("completion notification reopens an idle parent and uses its current session", async () => {
  const delivered = [];
  const reopened = [];
  let ready = false;
  let parent;
  const liveParent = {
    cwd: "/tmp",
    sessionFile: "/tmp/parent.jsonl",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => { ready = true; },
    inner: {
      sendCustomMessage: async (message, options) => delivered.push({ message, options }),
    },
  };
  const controller = createSubagentController({
    getSession: () => parent,
    registerSession: () => {},
    reopenSession: async (sessionId, sessionFile) => {
      reopened.push([sessionId, sessionFile]);
      parent = liveParent;
      return liveParent;
    },
    resolveSessionPath: async () => "/tmp/parent.jsonl",
    invalidateSessionList: () => {},
  });

  await controller.extensionRuntime.notifyParent(completedRun());

  assert.deepEqual(reopened, [["parent-session", "/tmp/parent.jsonl"]]);
  assert.equal(ready, true);
  assert.equal(delivered.length, 1);
  assert.equal(
    delivered[0].message.content,
    `${SUBAGENT_NOTIFICATION_PREFIX}Subagent child-session completed.\n\nParser found`,
  );
  // Compaction reads custom messages as user turns, so the report must announce that it is not one (#875).
  assert.match(delivered[0].message.content, /^The following is a background subagent's report/);
  assert.equal(delivered[0].message.details.sessionId, "child-session");
  assert.deepEqual(delivered[0].options, { deliverAs: "followUp", triggerTurn: true });
});

test("disabled built-in subagents reject stale Agent calls before starting", async () => {
  const controller = createSubagentController({
    getSession: () => { throw new Error("must not inspect a parent"); },
    registerSession: () => {},
    reopenSession: async () => { throw new Error("unused"); },
    resolveSessionPath: async () => null,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => false,
  });

  await assert.rejects(
    controller.extensionRuntime.start({
      parentContext: { sessionManager: { getSessionId: () => "parent" } },
      parentToolCallId: "call",
      profile: "explore",
      task: "Inspect",
      description: "Inspect",
    }),
    /built-in sub-agents are disabled/,
  );
});

test("resume reuses the persisted child session and keeps its session id", async () => {
  const calls = [];
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "explore",
      description: "old task",
      task: "old",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "custom", customType: "pi-web:subagent-result", data: {
      version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old result",
    } },
  ];
  const childInner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }) },
    prompt: async (task) => { calls.push(task); },
    getLastAssistantText: () => "new result",
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent" } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const execution = await controller.extensionRuntime.resume({
    parentContext: parent.inner,
    parentToolCallId: "new-call",
    sessionId: "child",
    task: "continue this",
    description: "Continue task",
  });
  const result = await execution.completion;
  assert.equal(execution.run.sessionId, "child");
  assert.equal(result.sessionId, "child");
  assert.equal(result.status, "completed");
  assert.deepEqual(calls, ["continue this"]);
});

test("resume rejects a child owned by another parent", async () => {
  const controller = createSubagentController({
    getSession: (id) => id === "parent" ? { inner: { sessionManager: { getSessionId: () => "parent" } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} } : undefined,
    registerSession: () => {},
    reopenSession: async () => { throw new Error("unused"); },
    resolveSessionPath: async () => null,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  await assert.rejects(controller.extensionRuntime.resume({
    parentContext: { sessionManager: { getSessionId: () => "parent" } },
    parentToolCallId: "call",
    sessionId: "missing",
    task: "continue",
    description: "Continue",
  }), /Subagent not found/);
});

test("a run whose last assistant message ended with a provider error is reported as failed, not completed", async () => {
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "builder",
      description: "old task",
      task: "old",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "custom", customType: "pi-web:subagent-result", data: { version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z" } },
  ];
  const childInner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }) },
    // pi's agent loop records a provider stream error as an assistant message and resolves prompt() normally.
    prompt: async () => {
      entries.push({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "edit", arguments: {} }], stopReason: "error", errorMessage: "stream error: stream disconnected before completion" } });
    },
    getLastAssistantText: () => undefined,
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent" } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const execution = await controller.extensionRuntime.resume({
    parentContext: parent.inner,
    parentToolCallId: "new-call",
    sessionId: "child",
    task: "continue this",
    description: "Continue task",
  });
  const result = await execution.completion;
  assert.equal(result.status, "failed");
  assert.match(result.error, /stream disconnected/);
  const persisted = entries.at(-1);
  assert.equal(persisted.customType, "pi-web:subagent-result");
  assert.equal(persisted.data.status, "failed");
  assert.match(persisted.data.error, /stream disconnected/);
});

function idleParentDependencies(delivered, overrides = {}) {
  const parent = {
    cwd: "/tmp",
    sessionFile: "/tmp/parent.jsonl",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => {},
    inner: {
      sendCustomMessage: async (message, options) => delivered.push({ message, options }),
    },
    ...overrides,
  };
  return {
    getSession: () => parent,
    registerSession: () => {},
    reopenSession: async () => parent,
    resolveSessionPath: async () => "/tmp/parent.jsonl",
    invalidateSessionList: () => {},
  };
}

test("a result already collected with get_subagent_result is never delivered again", async () => {
  const delivered = [];
  const controller = createSubagentController(idleParentDependencies(delivered));
  const run = { ...completedRun(), sessionId: "collected-child" };

  controller.extensionRuntime.markResultConsumed(run.sessionId);
  await controller.extensionRuntime.notifyParent(run);

  assert.equal(delivered.length, 0);

  // The mark is consumed, so a later run reusing that session ID still notifies.
  await controller.extensionRuntime.notifyParent(run);
  assert.equal(delivered.length, 1);
});

test("a notification waits for a busy parent and is dropped when that turn collects the result", async () => {
  const delivered = [];
  let running = true;
  const controller = createSubagentController(idleParentDependencies(delivered, { isRunning: () => running }));
  const run = { ...completedRun(), sessionId: "racing-child" };

  const notified = controller.extensionRuntime.notifyParent(run);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(delivered.length, 0, "must not deliver while the parent turn is still running");

  // The parent's in-flight get_subagent_result call returns the same result, then the turn ends.
  controller.extensionRuntime.markResultConsumed(run.sessionId);
  running = false;
  await notified;

  assert.equal(delivered.length, 0);
});

test("a notification held for a busy parent is delivered once that parent goes idle", async () => {
  const delivered = [];
  let running = true;
  const controller = createSubagentController(idleParentDependencies(delivered, { isRunning: () => running }));
  const run = { ...completedRun(), sessionId: "waiting-child" };

  const notified = controller.extensionRuntime.notifyParent(run);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(delivered.length, 0);

  running = false;
  await notified;

  assert.equal(delivered.length, 1);
  assert.equal(
    delivered[0].message.content,
    `${SUBAGENT_NOTIFICATION_PREFIX}Subagent waiting-child completed.\n\nParser found`,
  );
  assert.deepEqual(delivered[0].options, { deliverAs: "followUp", triggerTurn: true });
});

test("subagent tool resolution applies shell settings and preserves host adapters", async () => {
  const { resolveShellTools } = await createJiti(import.meta.url).import("./powershell-settings.ts");

  // A subagent profile with bash tool on Windows without Git falls back to powershell
  const tools1 = resolveShellTools(
    ["read", "bash", "edit"],
    undefined,
    {
      platform: "win32",
      availability: { hasBash: false, hasPowerShell: true },
    },
  );
  assert.deepEqual(tools1, ["read", "powershell", "edit"]);

  // A readonly subagent profile (no shell) never gets a shell tool injected
  const tools2 = resolveShellTools(
    ["read", "grep"],
    undefined,
    {
      platform: "win32",
      availability: { hasBash: false, hasPowerShell: true },
    },
  );
  assert.deepEqual(tools2, ["read", "grep"]);

  // Explicit shellPath is respected for subagents
  const tools3 = resolveShellTools(
    ["read", "bash", "edit"],
    undefined,
    {
      platform: "win32",
      shellPath: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      availability: { hasBash: true, hasPowerShell: true },
    },
  );
  assert.deepEqual(tools3, ["read", "bash", "edit"], "An explicit SDK Bash shellPath must not be discarded based on its filename");
});

test("subagent active tools resolution never elevates read-only profile with host shell adapters regardless of loadExtensions", async () => {
  const { resolveSubagentActiveTools } = await jiti.import("./subagent-runtime.ts");
  const { HOST_EXTENSION_PATH, HOST_POWERSHELL_EXTENSION_PATH } = await jiti.import("./project-command-env.ts");

  const hostExtensions = [
    { path: HOST_EXTENSION_PATH, tools: new Map([["bash", {}]]) },
    { path: HOST_POWERSHELL_EXTENSION_PATH, tools: new Map([["powershell", {}]]) },
    { path: "plugin:lookup", tools: new Map([["lookup_doc", {}]]) },
  ];

  // 1. read-only profile + loadExtensions: true must NOT gain bash or powershell, but gets user tools
  const toolsWithExtensions = resolveSubagentActiveTools({
    profileTools: ["read"],
    loadExtensions: true,
    extensions: hostExtensions,
    defaultTools: ["read", "bash", "edit", "write"],
    platform: "win32",
    availability: { hasBash: false, hasPowerShell: true },
  });
  assert.deepEqual(toolsWithExtensions, ["read", "lookup_doc"]);
  assert.equal(toolsWithExtensions.includes("bash"), false);
  assert.equal(toolsWithExtensions.includes("powershell"), false);

  // 2. read-only profile + loadExtensions: false keeps only profile tools
  const toolsWithoutExtensions = resolveSubagentActiveTools({
    profileTools: ["read"],
    loadExtensions: false,
    extensions: hostExtensions,
    defaultTools: ["read", "bash", "edit", "write"],
    platform: "win32",
    availability: { hasBash: false, hasPowerShell: true },
  });
  assert.deepEqual(toolsWithoutExtensions, ["read"]);
  assert.equal(toolsWithoutExtensions.includes("bash"), false);
  assert.equal(toolsWithoutExtensions.includes("powershell"), false);
});

