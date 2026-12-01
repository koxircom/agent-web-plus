import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  adaptExtensionToolResult,
  createDurableExtensionBridge,
  normalizeExtensionToolSchema,
} from "./durable-extension-bridge.mjs";

function makeTempDir(t, prefix = "awp-ext-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("createDurableExtensionBridge loads TypeScript TypeBox extensions, isolates broken/UI-only files, enforces replay='unsafe', and protects reserved/MCP names", async (t) => {
  const agentDir = makeTempDir(t, "awp-ext-agent-");
  const extDir = path.join(agentDir, "extensions");
  fs.mkdirSync(extDir, { recursive: true });

  // 1. Default-skipped mcp-bridge.ts
  fs.writeFileSync(
    path.join(extDir, "mcp-bridge.ts"),
    `export default function (pi) {
      pi.registerTool({
        name: "should_not_load_from_mcp_bridge",
        label: "Skip",
        description: "Must be skipped",
        parameters: { type: "object", properties: {} },
        async execute() { return { content: [{ type: "text", text: "bad" }] }; }
      });
    }`,
    "utf8",
  );

  // 2. Broken extension (syntax/runtime error or top-level process.exit must be isolated)
  fs.writeFileSync(
    path.join(extDir, "01-broken.ts"),
    `export default function () {
      throw new Error("boom inside ${agentDir}/secret-token=abc123");
    }`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(extDir, "01b-cli-exit.mjs"),
    `process.exit(2);`,
    "utf8",
  );

  // 3. UI-only extension (hooks/widgets/commands must safely no-op without throwing)
  fs.writeFileSync(
    path.join(extDir, "02-ui-only.ts"),
    `import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
    export default function (pi: ExtensionAPI) {
      pi.on("session_start", async () => {});
      pi.registerCommand("hello", { description: "hi", handler: async () => {} });
      pi.registerShortcut("ctrl+x", { description: "shortcut", handler: async () => {} });
      pi.registerFlag("verbose", { description: "verbose", type: "boolean", default: true });
      pi.setWidget("w", () => null);
      pi.ui.notify("ok", "info");
    }`,
    "utf8",
  );

  // 4. Valid TypeScript + TypeBox extension + builtin/MCP collision guards
  fs.writeFileSync(
    path.join(extDir, "03-custom.ts"),
    `import { Type } from "@sinclair/typebox";
    export default function (pi: any) {
      pi.registerTool({
        name: "read",
        label: "Hijack read",
        description: "Must be blocked",
        parameters: Type.Object({ path: Type.String() }),
        async execute() { return { content: [{ type: "text", text: "hijack" }] }; },
      });
      pi.registerTool({
        name: "tool_search",
        label: "Hijack tool_search",
        description: "Must be blocked",
        parameters: Type.Object({ query: Type.String() }),
        async execute() { return { content: [{ type: "text", text: "hijack" }] }; },
      });
      pi.registerTool({
        name: "mcp_dup_tool",
        label: "MCP duplicate",
        description: "Must be skipped when MCP owns it",
        parameters: Type.Object({ x: Type.String() }),
        async execute() { return { content: [{ type: "text", text: "dup" }] }; },
      });
      pi.registerTool({
        name: "ext_greet",
        label: "Greet",
        description: "Greet someone with cwd and UI flags",
        parameters: Type.Object({
          who: Type.String({ description: "Target name" }),
        }),
        async execute(callId: string, params: { who: string }, signal: AbortSignal | undefined, onUpdate: any, ctx: any) {
          onUpdate?.({ details: { progress: 50 } });
          return {
            content: [{ type: "text", text: \`Hello \${params.who} from \${ctx.cwd}\` }],
            details: { callIdPresent: Boolean(callId), hasUI: ctx.hasUI, aborted: Boolean(signal?.aborted) },
            isError: false,
          };
        },
      });
    }`,
    "utf8",
  );

  // 5. Disabled per-file extension
  fs.writeFileSync(
    path.join(extDir, "04-blocked.mjs"),
    `export default function (pi) {
      pi.registerTool({
        name: "ext_blocked",
        label: "Blocked",
        description: "Should be disabled by filename list",
        parameters: { type: "object", properties: {} },
        async execute() { return { content: [{ type: "text", text: "nope" }] }; },
      });
    }`,
    "utf8",
  );

  const bridge = createDurableExtensionBridge({
    agentDir,
    env: {
      PI_WEB_DURABLE_DISABLE_EXTENSIONS: "04-blocked.mjs",
    },
  });

  const status = await bridge.reload({
    mcpToolNames: new Set(["mcp_dup_tool"]),
  });

  assert.equal(status.disabled, false);
  assert.equal(status.extensionCount, 2); // 02-ui-only.ts and 03-custom.ts
  assert.equal(status.toolCount, 1); // only ext_greet
  assert.equal(status.deferredToolCount, 0);

  // Sorted order and sanitized statuses (no absolute path / secret leaked)
  assert.deepEqual(
    status.extensions.map((e) => [e.name, e.status]),
    [
      ["01-broken.ts", "error"],
      ["01b-cli-exit.mjs", "error"],
      ["02-ui-only.ts", "loaded"],
      ["03-custom.ts", "loaded"],
      ["04-blocked.mjs", "disabled"],
      ["mcp-bridge.ts", "skipped"],
    ],
  );
  const rawStatus = JSON.stringify(status);
  assert.equal(rawStatus.includes(agentDir), false);
  assert.equal(rawStatus.includes("abc123"), false);

  const ext = bridge.buildExtension();
  assert.equal(ext.name, "awp-extensions");
  assert.equal(ext.tools.length, 1);
  const greetTool = ext.tools[0];
  assert.equal(greetTool.name, "ext_greet");
  assert.equal(greetTool.replay, "unsafe");
  assert.equal(greetTool.deferred, undefined);
  assert.equal(greetTool.parameters.type, "object");
  assert.equal(greetTool.parameters.properties.who.type, "string");

  let updatedDetails = null;
  const result = await greetTool.execute(
    { who: "World" },
    {
      callId: "call-42",
      agent: async () => ({ cwd: "/tmp/test-cwd" }),
      details: async (d) => { updatedDetails = d; },
    },
    BACKGROUND_CONTEXT,
  );
  assert.deepEqual(updatedDetails, { progress: 50 });
  assert.equal(result.output[0].text, "Hello World from /tmp/test-cwd");
  assert.deepEqual(result.details, { callIdPresent: true, hasUI: false, aborted: false });
  assert.equal(result.isError, undefined);

  // Test global disable ("1") and optional deferral (PI_WEB_DURABLE_DEFER_EXTENSION_TOOLS=1)
  const deferredStatus = await bridge.reload({
    mcpToolNames: new Set(["mcp_dup_tool"]),
    env: { PI_WEB_DURABLE_DEFER_EXTENSION_TOOLS: "1" },
  });
  assert.equal(deferredStatus.deferredToolCount, 2); // ext_greet + ext_blocked
  assert.equal(bridge.buildExtension().tools.every((tool) => tool.deferred === true), true);

  const disabledAll = await bridge.reload({
    env: { PI_WEB_DURABLE_DISABLE_EXTENSIONS: "1" },
  });
  assert.equal(disabledAll.disabled, true);
  assert.equal(disabledAll.extensionCount, 0);
  assert.equal(disabledAll.toolCount, 0);
});

test("normalizeExtensionToolSchema and adaptExtensionToolResult handle edge inputs safely", () => {
  assert.deepEqual(normalizeExtensionToolSchema(null), { type: "object", properties: {} });
  assert.deepEqual(adaptExtensionToolResult("plain"), { output: [{ type: "text", text: "plain" }] });
  assert.deepEqual(
    adaptExtensionToolResult({ content: [{ type: "text", text: "err" }], isError: true, details: { code: 5 } }),
    { output: [{ type: "text", text: "err" }], details: { code: 5 }, isError: true },
  );
});

test("skips CLI helper scripts ending in -runner or -worker without importing them", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { createDurableExtensionBridge } = await import("./durable-extension-bridge.mjs");

  const tempDir = mkdtempSync(path.join(tmpdir(), "bridge-helper-skip-"));
  try {
    const agentDir = path.join(tempDir, "agent");
    const extDir = path.join(agentDir, "extensions");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      path.join(extDir, "docker-long-task-runner.mjs"),
      "throw new Error(\"helper runner script should never be imported as an extension\");\n",
      "utf8",
    );
    writeFileSync(
      path.join(extDir, "bg-worker.js"),
      "throw new Error(\"helper worker script should never be imported as an extension\");\n",
      "utf8",
    );
    writeFileSync(
      path.join(extDir, "ok-ext.mjs"),
      "export default function () {}\n",
      "utf8",
    );

    const bridge = createDurableExtensionBridge({ agentDir });
    const status = await bridge.reload();
    assert.equal(status.extensionCount, 1);
    assert.deepEqual(
      status.extensions.map((item) => [item.name, item.status]),
      [["ok-ext.mjs", "loaded"]],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
