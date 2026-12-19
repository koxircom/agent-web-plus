import test from "node:test";
import assert from "node:assert/strict";
import * as acp from "@agentclientprotocol/sdk";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";

const AGY_BIN = "/root/.pi/agent/bin/agy";

test("official agy acp --stdio handshake responds to initialize and rejects unauthenticated session/list cleanly", {
  skip: !existsSync(AGY_BIN) ? "agy binary not installed in this environment" : false,
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-handshake-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const child = spawn(AGY_BIN, ["acp", "--stdio"], {
    env: { ...process.env, HOME: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => {
    if (!child.killed) child.kill("SIGTERM");
  });

  const stream = acp.ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout),
  );
  const conn = acp.client({ name: "awp-acp-smoke" }).connect(stream);
  t.after(() => conn.close());

  const init = await conn.agent.request(acp.AGENT_METHODS.initialize, {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
    clientInfo: { name: "agent-web-plus", version: "1.43.0" },
  });

  assert.equal(init.protocolVersion, acp.PROTOCOL_VERSION);
  assert.equal(init.agentInfo?.name, "Antigravity ACP Server");
  const authIds = (init.authMethods ?? []).map((m) => m.id);
  assert.equal(authIds.includes("oauth-personal"), true);
  assert.equal(authIds.includes("gemini-api-key"), true);

  await assert.rejects(
    () => conn.agent.request(acp.AGENT_METHODS.session_list, {}),
    (err) => err instanceof acp.RequestError && err.code === -32000,
  );
});
