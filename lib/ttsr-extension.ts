import { isToolCallEventType, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { readOmpFeaturesConfig } from "./omp-features-config";
import {
  BUILTIN_TTSR_RULES,
  extractCandidatePathsFromToolInput,
  TtsrRuleEngine,
  type TtsrMatchResult,
} from "./ttsr-rules";

export const TTSR_EXTENSION_NAME = "pi-web-omp-ttsr";
const TTSR_FIRED_ENTRY_TYPE = "awp-ttsr-fired";

export interface TtsrInterruptPayload {
  ruleId: string;
  ruleName: string;
  reminderText: string;
  matchedText: string;
  path?: string;
}

export interface CreateTtsrExtensionOptions {
  agentDir?: string;
  sessionId: string | (() => string);
  onInterrupt?: (payload: TtsrInterruptPayload) => void;
}

function createConfiguredEngine(agentDir?: string, previouslyFired?: ReadonlySet<string>): TtsrRuleEngine | null {
  const cfg = readOmpFeaturesConfig(agentDir);
  if (!cfg.ttsr.enabled) return null;
  const rules = [
    ...(cfg.ttsr.builtinEnterpriseGuards ? BUILTIN_TTSR_RULES : []),
    ...cfg.ttsr.customRules,
  ];
  const engine = new TtsrRuleEngine(rules, {
    globalInterruptMode: cfg.ttsr.interruptMode,
    disabledRuleIds: cfg.ttsr.disabledRuleIds,
  });
  if (previouslyFired) {
    for (const id of previouslyFired) engine.markRuleFired(id);
  }
  return engine;
}

export function createTtsrExtension(options: CreateTtsrExtensionOptions): InlineExtension {
  return {
    name: TTSR_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      const firedMemory = new Set<string>();
      let interruptedThisTurn = false;
      let engine = createConfiguredEngine(options.agentDir, firedMemory);

      const hydrateFiredFromEntries = (entries: ReadonlyArray<{ type?: string; customType?: string; data?: unknown }>) => {
        for (const entry of entries) {
          if (entry.type === "custom" && entry.customType === TTSR_FIRED_ENTRY_TYPE && entry.data && typeof entry.data === "object") {
            const ruleId = (entry.data as { ruleId?: unknown }).ruleId;
            if (typeof ruleId === "string" && ruleId) {
              firedMemory.add(ruleId);
              engine?.markRuleFired(ruleId);
            }
          }
        }
      };

      const recordFired = (ruleId: string) => {
        if (firedMemory.has(ruleId)) return;
        firedMemory.add(ruleId);
        try {
          pi.appendEntry(TTSR_FIRED_ENTRY_TYPE, { ruleId, at: Date.now() });
        } catch {
          // Best-effort persistence across compactions.
        }
      };

      pi.on("session_start", (_event, ctx) => {
        hydrateFiredFromEntries(ctx.sessionManager.getEntries() as Array<{ type?: string; customType?: string; data?: unknown }>);
        engine = createConfiguredEngine(options.agentDir, firedMemory);
      });

      pi.on("session_compact", (_event, ctx) => {
        hydrateFiredFromEntries(ctx.sessionManager.getEntries() as Array<{ type?: string; customType?: string; data?: unknown }>);
      });

      pi.on("turn_start", () => {
        interruptedThisTurn = false;
        engine = createConfiguredEngine(options.agentDir, firedMemory);
        engine?.resetBuffers();
      });

      pi.on("message_start", () => {
        engine?.resetBuffers();
      });

      pi.on("message_update", (event) => {
        if (!engine || interruptedThisTurn) return;
        const deltaEvent = event.assistantMessageEvent;
        if (!deltaEvent || typeof deltaEvent !== "object") return;

        let hits: TtsrMatchResult[] = [];
        if (deltaEvent.type === "text_delta" && typeof deltaEvent.delta === "string") {
          hits = engine.checkDelta(deltaEvent.delta, { source: "text", streamKey: "assistant-text" });
        } else if (deltaEvent.type === "thinking_delta" && typeof deltaEvent.delta === "string") {
          hits = engine.checkDelta(deltaEvent.delta, { source: "thinking", streamKey: "assistant-thinking" });
        } else if (deltaEvent.type === "toolcall_delta" && typeof deltaEvent.delta === "string") {
          const partial = deltaEvent.partial;
          const idx = deltaEvent.contentIndex;
          const block = partial && Array.isArray(partial.content) ? partial.content[idx] : undefined;
          const toolName = block && typeof block === "object" && "name" in block && typeof block.name === "string"
            ? block.name
            : undefined;
          hits = engine.checkDelta(deltaEvent.delta, {
            source: "tool",
            toolName,
            streamKey: `toolcall-${idx}`,
          });
        }

        if (hits.length === 0) return;
        for (const hit of hits) recordFired(hit.rule.id);

        const interruptHit = hits.find((h) => h.interrupt);
        if (interruptHit && options.onInterrupt) {
          interruptedThisTurn = true;
          options.onInterrupt({
            ruleId: interruptHit.rule.id,
            ruleName: interruptHit.rule.name,
            reminderText: interruptHit.reminderText,
            matchedText: interruptHit.matchedText,
            path: interruptHit.path,
          });
        }
      });

      pi.on("tool_call", (event) => {
        if (!engine) return;
        const input = (event.input && typeof event.input === "object" ? event.input : {}) as Record<string, unknown>;
        const filePaths = extractCandidatePathsFromToolInput(input);

        let serializedPayload = "";
        if (isToolCallEventType("bash", event) || isToolCallEventType("powershell", event)) {
          serializedPayload = typeof event.input.command === "string" ? event.input.command : JSON.stringify(input);
        } else {
          serializedPayload = JSON.stringify(input);
        }

        const hits = engine.checkSnapshot(serializedPayload, {
          source: "tool",
          toolName: event.toolName,
          filePaths,
          streamKey: `tool-${event.toolCallId}`,
        });
        if (hits.length === 0) return;
        for (const hit of hits) recordFired(hit.rule.id);

        const primary = hits.find((h) => h.interrupt) ?? hits[0]!;
        if (primary.interrupt) {
          return {
            block: true,
            reason: primary.reminderText,
          };
        }
        return;
      });
    },
  };
}
