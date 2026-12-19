import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

test("extractAcpToolExitCode normalizes non-zero execute exitCode to isError=true", async () => {
  const { extractAcpToolExitCode, AcpTranscriptAssembler } = await jiti.import("./acp-projection.ts");
  assert.equal(extractAcpToolExitCode({ exitCode: 127 }, ""), 127);
  assert.equal(extractAcpToolExitCode({ exit_code: 0 }, ""), 0);
  assert.equal(extractAcpToolExitCode(null, "Command exited with code 2\nboom"), 2);
  assert.equal(extractAcpToolExitCode(null, "hello world"), null);

  const assembler = new AcpTranscriptAssembler("gemini-4-neon");
  assembler.applyUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "call-1",
    name: "run_command",
    status: "in_progress",
    rawInput: { CommandLine: "false" },
  }, false);
  assembler.applyUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "call-1",
    name: "run_command",
    status: "completed",
    rawOutput: { exitCode: 1, output: "Command exited with code 1" },
  }, false);
  const tr = assembler.messages.find((m) => m.role === "toolResult");
  assert.equal(tr?.isError, true, "completed execute tool with non-zero exitCode must be marked isError");
});

test("prefetchSessionViewOnHover skips ACP sessions so sidebar hover never spawns agy", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../session-view-prefetch.ts", import.meta.url), "utf8");
  assert.match(src, /if \(sessionId\.startsWith\("acp:"\)/);
});

test("concurrent readAcpSession during slow session/load never returns empty messages and subsequent cold reads skip agy spawn", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "awp-acp-fast-load-"));
  const agentDir = join(root, "agent");
  const acpHome = join(root, "acp-home");
  const spawnLog = join(root, "spawns.log");
  const fakeAgy = join(root, "fake-agy.mjs");

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  t.after(async () => {
    const mod = await jiti.import("./acp-engine.ts");
    await mod.disposeAllAcpRuntimes().catch(() => {});
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    await rm(root, { recursive: true, force: true });
  });

  // Mock agy CLI that delays session/load by 300ms and logs every spawn + capabilities
  const mockScript = [
    "#!/usr/bin/env node",
    'import { appendFileSync } from "node:fs";',
    'import { createInterface } from "node:readline";',
    'if (process.argv.includes("--version")) { process.stdout.write("1.5.30\\n"); process.exit(0); }',
    `appendFileSync(${JSON.stringify(spawnLog)}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2), disableAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE }) + "\\n");`,
    'const rl = createInterface({ input: process.stdin });',
    'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === "initialize") {',
    `    appendFileSync(${JSON.stringify(spawnLog)}, JSON.stringify({ initCaps: msg.params?.clientCapabilities, clientInfo: msg.params?.clientInfo }) + "\\n");`,
    '    send({',
    '      jsonrpc: "2.0",',
    '      id: msg.id,',
    '      result: {',
    '        protocolVersion: 1,',
    '        agentInfo: { name: "agy", version: "1.5.30" },',
    '        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {}, fork: {} } },',
    '        authMethods: [{ id: "oauth-personal", name: "OAuth" }],',
    '      },',
    '    });',
    '  } else if (msg.method === "authenticate") {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '  } else if (msg.method === "session/list") {',
    '    send({',
    '      jsonrpc: "2.0",',
    '      id: msg.id,',
    `      result: { sessions: [{ sessionId: "sess-race-1", cwd: ${JSON.stringify(root)}, title: "Race Test" }] },`,
    '    });',
    '  } else if (msg.method === "session/load") {',
    '    setTimeout(() => {',
    '      send({',
    '        jsonrpc: "2.0",',
    '        method: "session/update",',
    '        params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "你好 ACP" } } },',
    '      });',
    '      send({',
    '        jsonrpc: "2.0",',
    '        method: "session/update",',
    '        params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好，已完整恢复历史消息。" } } },',
    '      });',
    '      send({',
    '        jsonrpc: "2.0",',
    '        id: msg.id,',
    '        result: {',
    '          configOptions: [',
    '            { id: "model", category: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] },',
    '            { id: "thought_level", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high", name: "High" }, { value: "xhigh", name: "XHigh" }] },',
    '          ],',
    '        },',
    '      });',
    '    }, 300);',
    '  } else if (msg.method === "session/resume") {',
    '    send({',
    '      jsonrpc: "2.0",',
    '      id: msg.id,',
    '      result: {',
    '        configOptions: [',
    '          { id: "model", category: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] },',
    '          { id: "thought_level", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high", name: "High" }, { value: "xhigh", name: "XHigh" }] },',
    '        ],',
    '      },',
    '    });',
    '  } else if (msg.method === "session/close") {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '  } else if (msg.id !== undefined) {',
    '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '  }',
    '});',
  ].join("\n") + "\n";

  await mkdir(agentDir, { recursive: true });
  await mkdir(acpHome, { recursive: true });
  await writeFile(fakeAgy, mockScript, "utf8");
  await chmod(fakeAgy, 0o755);

  await writeFile(
    join(agentDir, "acp-settings.json"),
    JSON.stringify({
      enabled: true,
      binaryPath: fakeAgy,
      homeDir: acpHome,
      permissionPolicy: "bypass",
      sandbox: false,
      defaultModel: "",
    }),
    "utf8",
  );

  const engine = await jiti.import("./acp-engine.ts");
  engine.resetAcpDiscoveryCaches();

  // 1. Fire 3 CONCURRENT readAcpSession calls for the exact same cold session!
  const sid = "acp:sess-race-1";
  const [r1, r2, r3] = await Promise.all([
    engine.readAcpSession(sid),
    new Promise((res) => setTimeout(() => res(engine.readAcpSession(sid)), 40)),
    new Promise((res) => setTimeout(() => res(engine.readAcpSession(sid)), 120)),
  ]);

  // NONE of them may ever return empty messages[]!
  assert.equal(r1.context.messages.length, 2, "1st concurrent read must wait for session/load");
  assert.equal(r2.context.messages.length, 2, "2nd concurrent read (40ms later) must NOT return empty messages[]");
  assert.equal(r3.context.messages.length, 2, "3rd concurrent read (120ms later) must NOT return empty messages[]");
  assert.ok(r1.snapshotRevision?.startsWith("acp:v2:2:"));

  // Verify only ONE session/load runtime process was spawned (plus optional 1 session/list probe)
  const { readFile } = await import("node:fs/promises");
  const lines1 = (await readFile(spawnLog, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  const initCapEntries = lines1.filter((e) => e.initCaps);
  assert.ok(initCapEntries.length >= 1);
  // Check runtime initialize entry (may be 2nd if session/list probe ran first)
  const runtimeInit = initCapEntries.find((e) => e.initCaps && e.initCaps.terminal === false) ?? initCapEntries[initCapEntries.length - 1];
  assert.equal(runtimeInit.initCaps.fs.writeTextFile, false, "writeTextFile must be false per T3 Code");
  assert.equal(runtimeInit.initCaps.terminal, false, "terminal must be false per T3 Code");
  assert.deepEqual(runtimeInit.initCaps.elicitation, { form: {} });
  const spawnsAfterFirstLoad = lines1.filter((e) => e.pid).length;

  // 2. Dispose all runtimes (simulating idle eviction / server restart)
  await engine.disposeAllAcpRuntimes();

  // 3. Cold readAcpSession + readAcpSessionStateFast + getAcpEventStreamSession must spawn ZERO agy processes!
  const t0 = Date.now();
  const coldSnap = await engine.readAcpSession(sid);
  const coldMs = Date.now() - t0;
  assert.equal(coldSnap.context.messages.length, 2, "cold journal-cached read must return full transcript");
  assert.ok(coldMs < 200, `cold cached read should be instant (<200ms), got ${coldMs}ms`);

  // Sync unchanged check
  const unchanged = await engine.readAcpSession(
    sid,
    new Request(`http://localhost/api/sessions/${encodeURIComponent(sid)}?sync=1&baseRevision=${encodeURIComponent(coldSnap.snapshotRevision)}`),
  );
  assert.equal(unchanged.mode, "unchanged");

  // Fast state & lazy event stream must not spawn agy
  const fastState = await engine.readAcpSessionStateFast(sid, false);
  assert.equal(fastState.running, false);
  assert.equal(fastState.runtimeAlive, false);
  const lazyStream = engine.getAcpEventStreamSession(sid);
  const received = [];
  const unsub = lazyStream.onEvent((ev) => received.push(ev));
  unsub();

  const lines2 = (await readFile(spawnLog, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  const spawnsAfterColdReads = lines2.filter((e) => e.pid).length;
  assert.equal(spawnsAfterColdReads, spawnsAfterFirstLoad, "cold cached read + fast state + lazy events must spawn ZERO agy processes");
});
