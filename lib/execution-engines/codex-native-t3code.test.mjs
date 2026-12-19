import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

test("Codex T3 Code helpers: env isolation, token usage math, error classification, MCP elicitation & hover guard", async () => {
  const mod = await jiti.import("./codex-native-engine.ts");
  const prevKey = process.env.OPENAI_API_KEY;
  const prevBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_API_KEY = "sk-host-leak";
  process.env.OPENAI_BASE_URL = "https://host-leak.example";
  try {
    const oauthEnv = mod.buildNativeCodexChildEnv({
      enabled: true, mode: "native", binaryPath: "/bin/codex", homeDir: "/tmp/codex-home",
      permissionPolicy: "bypass", defaultModel: "", defaultReasoningEffort: "high", baseUrl: "", apiKey: "",
    });
    assert.equal(oauthEnv.CODEX_INTERNAL_ORIGINATOR_OVERRIDE, "agent-web-plus");
    assert.equal(oauthEnv.OPENAI_API_KEY, undefined, "OAuth mode must strip leaked host OPENAI_API_KEY");
    assert.equal(oauthEnv.OPENAI_BASE_URL, undefined, "OAuth mode must strip leaked host OPENAI_BASE_URL");
  } finally {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevKey;
    if (prevBase === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = prevBase;
  }

  // Token usage math: inputTokens includes cachedInputTokens; outputTokens includes reasoningOutputTokens
  const usage = mod.buildUsageFromBreakdown({
    inputTokens: 1000,
    cachedInputTokens: 700,
    cacheWriteInputTokens: 100,
    outputTokens: 300,
    reasoningOutputTokens: 200,
    totalTokens: 1300,
  });
  assert.equal(usage.input, 200, "uncached input = 1000 - 700 - 100");
  assert.equal(usage.cacheRead, 700);
  assert.equal(usage.cacheWrite, 100);
  assert.equal(usage.output, 300, "output must NOT double-count reasoningOutputTokens");

  // Error classification
  assert.match(mod.classifyNativeCodexError({ codexErrorInfo: "usageLimitExceeded", message: "Quota hit" }), /配额\/限流受限/);
  assert.match(mod.classifyNativeCodexError({ message: "invalid_encrypted_content" }), /加密历史上下文已失效/);
  assert.match(mod.classifyNativeCodexError({ message: "already has an active writer" }), /其他客户端写入占用/);

  // MCP elicitation: URL mode & unfillable required form safely cancel (never decline!)
  assert.deepEqual(mod.buildCodexMcpElicitationDecision({ mode: "url" }, "accept"), { action: "cancel" });
  assert.deepEqual(
    mod.buildCodexMcpElicitationDecision({ mode: "form", requestedSchema: { required: ["secret"], properties: { secret: { type: "string" } } } }, "accept"),
    { action: "cancel" },
  );
  assert.deepEqual(
    mod.buildCodexMcpElicitationDecision({ mode: "form", requestedSchema: { required: ["confirm"], properties: { confirm: { type: "boolean" } } } }, "accept_for_session"),
    { action: "accept", content: { confirm: true }, _meta: { persist: "session" } },
  );

  // Hover guard skips codex:native:
  const prefetchSrc = await readFile(new URL("../session-view-prefetch.ts", import.meta.url), "utf8");
  assert.match(prefetchSrc, /codex:native:/);
});

test("Codex T3 Code E2E: warm pool, zero-spawn state/SSE, single-flight cache + sync unchanged, last contextTokens, steer fallback & approvals", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "awp-codex-t3-"));
  const agentDir = join(root, "agent");
  const codexHome = join(root, "codex-home");
  const logFile = join(root, "mock-codex.log");
  const fakeCodex = join(root, "fake-codex.mjs");
  await mkdir(agentDir, { recursive: true });
  await mkdir(codexHome, { recursive: true });

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    const mod = await jiti.import("./codex-native-engine.ts");
    await mod.disposeAllNativeCodexRuntimes().catch(() => {});
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    await rm(root, { recursive: true, force: true });
  });

  const mockCodex = [
    "#!/usr/bin/env node",
    'import { appendFileSync } from "node:fs";',
    'import { createInterface } from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.178.0\\n"); process.exit(0); }',
    `appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ spawnPid: process.pid, argv: process.argv.slice(2), originator: process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE }) + "\\n");`,
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'const rl = createInterface({ input: process.stdin });',
    'let resumeAttempts = 0;',
    'let unarchived = false;',
    'let turnSeq = 0;',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (!msg.method) {',
    `    appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ clientReplyId: msg.id, result: msg.result ?? null, error: msg.error ?? null }) + "\\n");`,
    '    return;',
    '  }',
    `  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ method: msg.method, params: msg.params ?? null }) + "\\n");`,
    '  if (msg.method === "initialize") {',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "codex-cli/0.178.0" } });',
    '  }',
    '  if (msg.method === "thread/read") {',
    '    setTimeout(() => send({',
    '      jsonrpc: "2.0", id: msg.id, result: {',
    '        thread: {',
    `          id: msg.params.threadId, cwd: ${JSON.stringify(root)}, name: "T3 Codex Thread", model: "gpt-5.4", reasoningEffort: "high",`,
    '          createdAt: 1765800000, updatedAt: 1765800050,',
    '          turns: [{ id: "t0", status: "completed", items: [',
    '            { type: "userMessage", id: "u0", content: [{ type: "text", text: "Hello Codex" }] },',
    '            { type: "plan", id: "p0", text: "Step 1: check files" },',
    '            { type: "agentMessage", id: "a0", text: "Hi there!" },',
    '          ] }],',
    '        },',
    '      },',
    '    }), 60);',
    '    return;',
    '  }',
    '  if (msg.method === "thread/unarchive") {',
    '    unarchived = true;',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '  }',
    '  if (msg.method === "thread/resume") {',
    '    resumeAttempts += 1;',
    '    if (resumeAttempts === 1 && !unarchived) {',
    '      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "session " + msg.params.threadId + " is archived; run codex unarchive" } });',
    '    }',
    '    return send({ jsonrpc: "2.0", id: msg.id, result: { cwd: msg.params.cwd, model: "gpt-5.4", reasoningEffort: "high", thread: { id: msg.params.threadId, name: "T3 Codex Thread" } } });',
    '  }',
    '  if (msg.method === "turn/steer") {',
    '    // Simulate race: previous turn just completed before turn/steer arrived',
    '    return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "expectedTurnId mismatch: turn already completed" } });',
    '  }',
    '  if (msg.method === "turn/start") {',
    '    turnSeq += 1;',
    '    const tid = "turn-" + turnSeq;',
    '    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
    '    send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: msg.params.threadId, turn: { id: tid } } });',
    '    // Send unknown server request + MCP URL elicitation to verify safe protocol responses',
    '    if (turnSeq === 1) {',
    '      send({ jsonrpc: "2.0", id: "srv-unknown-1", method: "unknown/serverRequest", params: {} });',
    '      send({ jsonrpc: "2.0", id: "srv-mcp-url-1", method: "mcpServer/elicitation/request", params: { mode: "url", serverName: "browser", message: "Open URL" } });',
    '      // Reconnect retry error (willRetry: true) must NOT abort turn',
    '      send({ jsonrpc: "2.0", method: "error", params: { threadId: msg.params.threadId, willRetry: true, error: { message: "Reconnecting... 1/5" } } });',
    '      // Cumulative total = 500000, current turn last = 12000 (context bar must show 12000, NOT 500000!)',
    '      send({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { threadId: msg.params.threadId, tokenUsage: { modelContextWindow: 200000, last: { inputTokens: 10000, cachedInputTokens: 6000, outputTokens: 2000, reasoningOutputTokens: 800, totalTokens: 12000 }, total: { inputTokens: 400000, cachedInputTokens: 300000, outputTokens: 100000, totalTokens: 500000 } } } });',
    '      send({ jsonrpc: "2.0", method: "item/started", params: { threadId: msg.params.threadId, item: { type: "agentMessage", id: "am-1" } } });',
    '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: msg.params.threadId, itemId: "am-1", delta: "Done step 1." } });',
    '      send({ jsonrpc: "2.0", method: "item/completed", params: { threadId: msg.params.threadId, item: { type: "agentMessage", id: "am-1", text: "Done step 1." } } });',
    '      setTimeout(() => send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: msg.params.threadId, turn: { id: tid, status: "completed", durationMs: 80 } } }), 60);',
    '      return;',
    '    }',
    '    // Turn 2 (fallback from failed turn/steer): simulate failed turn with turn.error',
    '    send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: msg.params.threadId, turn: { id: tid, status: "failed", error: { codexErrorInfo: "usageLimitExceeded", message: "Plan quota exhausted" } } } });',
    '    return;',
    '  }',
    '  if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
  ].join("\n") + "\n";

  await writeFile(fakeCodex, mockCodex, "utf8");
  await chmod(fakeCodex, 0o755);
  await writeFile(join(agentDir, "codex-native-settings.json"), JSON.stringify({
    enabled: true, mode: "native", binaryPath: fakeCodex, homeDir: codexHome,
    permissionPolicy: "bypass", defaultModel: "gpt-5.4", defaultReasoningEffort: "high", baseUrl: "", apiKey: "",
  }), "utf8");

  const mod = await jiti.import("./codex-native-engine.ts");
  mod.resetNativeCodexDiscoveryCaches();
  const sid = "codex:native:thread-t3-1";

  // 1. Cold state + lazy SSE stream must spawn ZERO codex processes & report isAlive()=true!
  const coldState = await mod.readNativeCodexSessionStateFast(sid, false);
  assert.equal(coldState.running, false);
  assert.equal(coldState.runtimeAlive, false);
  const lazyStream = mod.getNativeCodexEventStreamSession(sid);
  assert.equal(lazyStream.isAlive(), true, "cold history SSE must stay alive (no session_shutdown)");
  const receivedEvents = [];
  const unsub = lazyStream.onEvent((ev) => receivedEvents.push(ev));
  t.after(() => unsub());

  // 2. 3 concurrent readNativeCodexSession calls -> single-flight 1 thread/read + 1 pooled spawn!
  const [s1, s2, s3] = await Promise.all([
    mod.readNativeCodexSession(sid),
    mod.readNativeCodexSession(sid),
    mod.readNativeCodexSession(sid),
  ]);
  assert.equal(s1.context.messages.length, 2);
  assert.equal(s2.context.messages.length, 2);
  assert.equal(s3.context.messages.length, 2);
  assert.ok(s1.snapshotRevision.startsWith("codex-native:v2:2:"));
  // Proposed plan projected as visible text block (not hidden thinking)
  assert.equal(s1.context.messages[1].content.some((b) => b.type === "text" && b.text.includes("Step 1")), true);

  // 3. Cached read + sync=1 unchanged must spawn ZERO new processes & zero extra thread/read
  const unchanged = await mod.readNativeCodexSession(
    sid,
    new Request(`http://localhost/api/sessions/${encodeURIComponent(sid)}?sync=1&baseRevision=${encodeURIComponent(s1.snapshotRevision)}`),
  );
  assert.equal(unchanged.mode, "unchanged");

  // 4. Send turn 1 -> tests auto-unarchive on thread/resume, contextTokens=12000 (not 500000),
  //    willRetry error suppression, unknown server request -> -32601, MCP URL elicitation -> cancel!
  const runtime = await mod.getNativeCodexRuntime(sid);
  await runtime.send({ type: "prompt", message: "Run turn 1", requestId: "req-c1" });
  await new Promise((r) => setTimeout(r, 150));

  const st1 = runtime.getState();
  assert.equal(st1.contextUsage?.tokens, 12000, "contextUsage.tokens must use last.totalTokens (12000), NOT cumulative 500000");
  assert.equal(st1.contextUsage?.contextWindow, 200000);
  // willRetry:true error must not have been emitted
  assert.equal(receivedEvents.some((e) => e.type === "error" && String(e.message).includes("Reconnecting")), false);

  // 5. Simulate steer race -> turn/steer rejects with expectedTurnId mismatch -> auto falls back to turn/start
  //    and surfaces classified quota error from turn.error!
  runtime.isStreaming = true;
  runtime.activeTurnId = "stale-turn";
  await runtime.send({ type: "steer", message: "Steer after finish", requestId: "req-c2" });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(
    receivedEvents.some((e) => e.type === "error" && String(e.message).includes("配额/限流受限")),
    true,
    "failed turn.error must surface classified quota error message",
  );

  // Verify wire logs
  const entries = (await readFile(logFile, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  const spawns = entries.filter((e) => e.spawnPid);
  assert.ok(spawns.every((s) => s.argv.includes("thread_unload_delay_secs=0") && s.originator === "agent-web-plus"));
  const initCall = entries.find((e) => e.method === "initialize");
  assert.deepEqual(initCall?.params?.capabilities?.optOutNotificationMethods, ["turn/diff/updated"]);
  assert.equal(entries.filter((e) => e.method === "thread/read").length, 1, "concurrent reads must single-flight to 1 thread/read");
  assert.equal(entries.some((e) => e.method === "thread/unarchive"), true, "archived thread/resume must auto-unarchive");
  const unknownReply = entries.find((e) => e.clientReplyId === "srv-unknown-1");
  assert.equal(unknownReply?.error?.code, -32601, "unknown server request must return -32601, never auto-accept");
  const mcpUrlReply = entries.find((e) => e.clientReplyId === "srv-mcp-url-1");
  assert.deepEqual(mcpUrlReply?.result, { action: "cancel" }, "URL MCP elicitation must return cancel, never decline");
  const turnStart1 = entries.find((e) => e.method === "turn/start");
  assert.equal(turnStart1?.params?.summary, "auto");
  assert.deepEqual(turnStart1?.params?.sandboxPolicy, { type: "dangerFullAccess" });
});
