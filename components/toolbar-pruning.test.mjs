import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const app = read("./AppShell.tsx");
const hook = read("../hooks/useAgentSession.ts");
const rpc = read("../lib/rpc-manager.ts");

test("removed toolbar panels and history button leave no frontend owner", () => {
  for (const old of ["handleViewFullHistory", "handleSystemInfoToggle", "SystemPromptPanel", "ToolDefinitionsPanel"]) {
    assert.equal(app.includes(old), false, old);
  }
  assert.equal(existsSync(new URL("./SystemPromptPanel.tsx", import.meta.url)), false);
  assert.equal(existsSync(new URL("./ToolDefinitionsPanel.tsx", import.meta.url)), false);
});

test("agent keeps its real tool controls and system prompt production", () => {
  assert.match(hook, /sendAgentCommand<ToolEntry\[\]>\(sid, \{ type: "get_tools" \}\)/);
  assert.match(hook, /type: "set_tools"/);
  assert.match(hook, /type: "get_state"/);
  assert.match(rpc, /case "get_tools"/);
  assert.match(rpc, /case "set_tools"/);
  assert.match(rpc, /systemPrompt: this\.exactSystemPrompt/);
});

test("session export compatibility and underlying history remain available", () => {
  const exportRoute = read("../app/api/sessions/[id]/export/route.ts");
  assert.match(exportRoute, /resolveSessionPath\(id\)/);
  assert.match(exportRoute, /exportSession\(filePath, outputPath\)/);
  assert.match(hook, /loadSession\(session\.id/);
});
