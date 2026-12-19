import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const {
  ACP_PROVIDER_ID,
  AcpTranscriptAssembler,
  buildAcpPermissionUiRequest,
  extractAcpConfigOptions,
  extractAcpSessionModelsAndModes,
  mapAcpSessionListToSessionInfo,
  resolveAcpModelAndThinking,
  splitCompositeAcpModelId,
} = await jiti.import("./acp-projection.ts");

test("AcpTranscriptAssembler projects turn, thinking, text, tool calls, usage, and finalize", () => {
  const asm = new AcpTranscriptAssembler("gemini-4-neon-high");
  const startEv = asm.beginUserTurn("hello", undefined, true);
  assert.equal(startEv[0].type, "message_start");

  const thoughtEv = asm.applyUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "plan" } }, true);
  assert.equal(thoughtEv.some((e) => e.type === "message_update" && e.assistantMessageEvent?.type === "thinking_delta"), true);

  const textEv = asm.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } }, true);
  assert.equal(textEv.some((e) => e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta"), true);

  const tcStart = asm.applyUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "tc-1",
    title: "Read package.json",
    kind: "read",
    status: "in_progress",
    rawInput: { path: "package.json" },
  }, true);
  assert.equal(tcStart.some((e) => e.type === "tool_execution_start" && e.toolCallId === "tc-1"), true);

  const tcEnd = asm.applyUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "tc-1",
    status: "completed",
    rawOutput: { output: "{}" },
  }, true);
  assert.equal(tcEnd.some((e) => e.type === "tool_execution_end" && e.toolCallId === "tc-1"), true);

  const finEv = asm.finalizeTurn("end_turn", { inputTokens: 10, outputTokens: 5, totalTokens: 15 }, undefined, true);
  assert.equal(finEv.some((e) => e.type === "message_end"), true);
  assert.equal(asm.activeAssistant, null);
  assert.equal(asm.messages.length, 3);
  const assistant = asm.messages.find((m) => m.role === "assistant");
  assert.equal(assistant.provider, ACP_PROVIDER_ID);
  assert.equal(assistant.stopReason, "stop");
  assert.equal(assistant.usage.input, 10);
  assert.equal(assistant.usage.output, 5);
});

test("model extraction, session list mapping, and permission UI request builder", () => {
  const extracted = extractAcpSessionModelsAndModes({
    models: { currentModelId: "m1", availableModels: [{ modelId: "m1", name: "Model 1" }] },
    modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Ask" }] },
  });
  assert.equal(extracted.currentModelId, "m1");
  assert.equal(extracted.models[0].provider, ACP_PROVIDER_ID);

  const list = mapAcpSessionListToSessionInfo([{ sessionId: "session-01", cwd: "/workspace", title: "Demo" }]);
  assert.equal(list[0].id, "acp:session-01");
  assert.equal(list[0].name, "Demo");

  const ui = buildAcpPermissionUiRequest("perm-1", {
    sessionId: "s-1",
    toolCall: { toolCallId: "tc-2", title: "Write file", kind: "edit" },
    options: [{ optionId: "opt-allow", name: "Allow once", kind: "allow_once" }],
  });
  assert.equal(ui.id, "perm-1");
  assert.equal(ui.method, "select");
  assert.deepEqual(ui.options, ["Allow once [allow_once]"]);
});
test("decouples agy configOptions base models, per-model thinkingLevels, and resolves legacy composite IDs", () => {
  const sampleSessionNew = {
    models: {
      currentModelId: "gemini-4-neon-high",
      availableModels: [
        { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
        { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (Extra)" },
        { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
        { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
        { modelId: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)" },
        { modelId: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
        { modelId: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
        { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
        { modelId: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
        { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
      ],
    },
    modes: {
      currentModeId: "default",
      availableModes: [{ id: "default", name: "Default" }],
    },
    configOptions: [
      {
        id: "model",
        category: "model",
        currentValue: "gemini-4-neon",
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
          { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
          { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        ],
      },
      {
        id: "thought_level",
        category: "thought_level",
        currentValue: "high",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
          { value: "xhigh", name: "Extra" },
        ],
      },
    ],
  };

  const extracted = extractAcpSessionModelsAndModes(sampleSessionNew);
  assert.equal(extracted.supportsConfigOptions, true);
  assert.deepEqual(extracted.models.map((m) => m.id), [
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-pro-orchestrator-neon",
    "claude-opus-5-5",
  ]);
  assert.equal(extracted.currentModelId, "gemini-4-neon");
  assert.equal(extracted.currentThinkingLevel, "high");
  assert.deepEqual(extracted.thinkingLevelsByModel["gemini-4-neon"], ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(extracted.thinkingLevelsByModel["gemini-4-carbon"], ["low", "medium", "high"]);
  assert.deepEqual(extracted.thinkingLevelsByModel["claude-opus-5-5"], ["low", "medium", "high"]);
  assert.deepEqual(extracted.thinkingLevelsByModel["gemini-pro-orchestrator-neon"], ["off"]);

  assert.deepEqual(splitCompositeAcpModelId("claude-opus-5-5-low"), { baseModelId: "claude-opus-5-5", thinkingLevel: "low" });
  assert.deepEqual(splitCompositeAcpModelId("gemini-pro-orchestrator-neon"), { baseModelId: "gemini-pro-orchestrator-neon", thinkingLevel: null });

  const legacyResolved = resolveAcpModelAndThinking(extracted, "claude-opus-5-5-low");
  assert.equal(legacyResolved.baseModelId, "claude-opus-5-5");
  assert.equal(legacyResolved.thinkingLevel, "low");
  assert.equal(legacyResolved.implicitThinkingLevel, "low");

  const clampedResolved = resolveAcpModelAndThinking(extracted, "claude-opus-5-5", "xhigh");
  assert.equal(clampedResolved.baseModelId, "claude-opus-5-5");
  assert.equal(clampedResolved.thinkingLevel, "high");
  assert.equal(clampedResolved.implicitThinkingLevel, null);

  const orchConfig = extractAcpConfigOptions({
    configOptions: [
      { id: "model", category: "model", currentValue: "gemini-pro-orchestrator-neon", options: [{ value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" }] },
    ],
  });
  assert.equal(orchConfig.currentModelId, "gemini-pro-orchestrator-neon");
  assert.equal(orchConfig.hasThoughtLevelOption, false);
});

test("legacy composite-only fallback collapses thinking variants when configOptions is absent", () => {
  const extracted = extractAcpSessionModelsAndModes({
    models: {
      currentModelId: "claude-sonnet-5-5-medium",
      availableModels: [
        { modelId: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)" },
        { modelId: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)" },
        { modelId: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
      ],
    },
  });
  assert.equal(extracted.supportsConfigOptions, false);
  assert.deepEqual(extracted.models, [{ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", provider: ACP_PROVIDER_ID }]);
  assert.equal(extracted.currentModelId, "claude-sonnet-5-5");
  assert.equal(extracted.currentThinkingLevel, "medium");
  assert.deepEqual(extracted.thinkingLevelsByModel["claude-sonnet-5-5"], ["low", "medium", "high"]);
  assert.equal(resolveAcpModelAndThinking(extracted, "claude-sonnet-5-5", "xhigh").compositeModelId, "claude-sonnet-5-5-high");
});
