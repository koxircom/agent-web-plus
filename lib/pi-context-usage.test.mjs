import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { derivePiContextUsageFromMessages, resolveAssistantContextTokens } = await jiti.import("./pi-context-usage.ts");
const { resolveModelContextWindow } = await jiti.import("./model-context-window.ts");

function assistant(overrides = {}) {
  return {
    role: "assistant",
    provider: "fixture-provider",
    model: "fixture-model",
    content: [{ type: "text", text: "done" }],
    stopReason: "stop",
    usage: {
      input: 100,
      output: 20,
      cacheRead: 300,
      cacheWrite: 40,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
    },
    ...overrides,
  };
}

const user = (text = "hi") => ({ role: "user", content: text });

test("resolveAssistantContextTokens mirrors SDK totalTokens or four-part sum", () => {
  assert.equal(resolveAssistantContextTokens({ input: 100, output: 20, cacheRead: 300, cacheWrite: 40 }), 460);
  assert.equal(resolveAssistantContextTokens({ input: 100, output: 20, cacheRead: 300, cacheWrite: 40, totalTokens: 777 }), 777);
  assert.equal(resolveAssistantContextTokens({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }), null);
});

test("derivePiContextUsageFromMessages uses the latest valid assistant usage and model window", () => {
  const seen = [];
  const ctx = derivePiContextUsageFromMessages({
    messages: [
      user("first"),
      assistant({ usage: { input: 50, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 55 } }),
      user("next"),
      assistant({ stopReason: "aborted", usage: { totalTokens: 999 } }),
      assistant({ stopReason: "error", usage: { totalTokens: 888 } }),
      user("latest prompt"),
    ],
    entryIds: ["u1", "a1", "u2", "a2", "a3", "u3"],
    resolveContextWindow: (model) => {
      seen.push(model);
      return model?.modelId === "fixture-model" ? 1000 : undefined;
    },
  });
  assert.deepEqual(ctx, { tokens: 55, contextWindow: 1000, percent: 5.5 });
  assert.deepEqual(seen[0], { provider: "fixture-provider", modelId: "fixture-model" });
});

test("derivePiContextUsageFromMessages returns null without a reliable window or valid usage", () => {
  const messages = [user("hi"), assistant()];
  assert.equal(derivePiContextUsageFromMessages({ messages, resolveContextWindow: () => undefined }), null);
  assert.equal(derivePiContextUsageFromMessages({ messages: [user("hi")], resolveContextWindow: () => 1000 }), null);
  assert.equal(derivePiContextUsageFromMessages({ messages: [], resolveContextWindow: () => 1000 }), null);
});

test("derivePiContextUsageFromMessages keeps post-compaction estimate instead of stale pre-compaction usage", () => {
  const calls = [];
  const ctx = derivePiContextUsageFromMessages({
    messages: [
      user("old"),
      assistant({ usage: { input: 900, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 950 } }),
      {
        role: "custom",
        customType: "compaction",
        content: "short summary",
        display: true,
        details: { tokensBefore: 950, firstKeptEntryId: "u2" },
      },
      user("continue"),
    ],
    entryIds: ["u1", "a1", "c1", "u2"],
    fallbackModel: { provider: "fixture-provider", modelId: "fixture-model" },
    resolveContextWindow: (model) => {
      calls.push(model);
      return model?.modelId === "fixture-model" ? 1000 : undefined;
    },
  });
  assert.equal(ctx?.postCompaction, true);
  assert.equal(ctx?.compactedFromTokens, 950);
  assert.equal(ctx?.contextWindow, 1000);
  assert.equal(ctx?.isEstimate, true);
  assert.ok(typeof ctx?.tokens === "number" && ctx.tokens > 0 && ctx.tokens < 950);
  assert.equal(calls[0]?.modelId, "fixture-model");
});

test("resolveModelContextWindow prefers models.json and falls back to built-in model catalog", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "awp-model-window-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, "models.json"), JSON.stringify({
    providers: {
      "fixture-provider": { models: [{ id: "fixture-model", contextWindow: 123456 }] },
      "override-provider": { models: [], modelOverrides: { "override-model": { contextWindow: 654321 } } },
    },
  }));
  assert.equal(resolveModelContextWindow("fixture-model", "fixture-provider"), 123456);
  assert.equal(resolveModelContextWindow("override-model", "override-provider"), 654321);
  assert.equal(resolveModelContextWindow("", "fixture-provider"), undefined);
  assert.equal(resolveModelContextWindow("unknown-model", "unknown-provider"), undefined);
  const builtin = resolveModelContextWindow("gemini-4-neon", "sub2api");
  assert.ok(typeof builtin === "number" && builtin > 0);
});
