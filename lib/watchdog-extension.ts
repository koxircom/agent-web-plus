import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import {
  formatWatchdogAdviceBlock,
  SessionWatchdogController,
  type WatchdogAdvice,
} from "./watchdog-runtime";
import { readOmpFeaturesConfig } from "./omp-features-config";

export const WATCHDOG_EXTENSION_NAME = "pi-web-omp-watchdog";

export interface CreateWatchdogExtensionOptions {
  agentDir?: string;
  sessionId: string | (() => string);
  cwd: string;
  onAdvice?: (advice: WatchdogAdvice) => void;
}

function summarizeMessageText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as { type?: string; text?: string; name?: string; arguments?: unknown };
    if (b.type === "text" && typeof b.text === "string") {
      parts.push(b.text);
    } else if (b.type === "toolCall" && typeof b.name === "string") {
      parts.push(`[ToolCall ${b.name}] ${JSON.stringify(b.arguments ?? {}).slice(0, 400)}`);
    }
  }
  return parts.join("\n");
}

export function createWatchdogExtension(options: CreateWatchdogExtensionOptions): InlineExtension {
  return {
    name: WATCHDOG_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      const cfg = readOmpFeaturesConfig(options.agentDir).watchdog;
      const controller = new SessionWatchdogController({
        agentDir: options.agentDir,
        maxNotesPerUpdate: cfg.maxNotesPerUpdate,
      });

      let latestUserObjective = "";
      let pendingAdviceNote: string | null = null;

      pi.registerCommand("watchdog", {
        description: "Toggle or inspect side-channel Watchdog reviewer (/watchdog on|off|status)",
        handler: async (args, ctx) => {
          const arg = args.trim().toLowerCase();
          if (arg === "on") {
            controller.setSessionEnabled(true);
            ctx.ui.notify("已在本会话开启 Watchdog 旁路监督", "info");
          } else if (arg === "off") {
            controller.setSessionEnabled(false);
            ctx.ui.notify("已在本会话关闭 Watchdog 旁路监督", "info");
          } else {
            const current = readOmpFeaturesConfig(options.agentDir).watchdog;
            ctx.ui.notify(
              `Watchdog: ${controller.isEnabled() ? "开启" : "关闭"} | 引擎=${current.engine} | 模式=${current.reviewMode}`,
              "info",
            );
          }
        },
      });

      pi.on("input", (event) => {
        if (!event.text.startsWith("/")) {
          latestUserObjective = event.text;
        }
      });

      pi.on("session_compact", () => {
        controller.reset();
      });

      pi.on("before_agent_start", () => {
        if (!pendingAdviceNote) return;
        const text = pendingAdviceNote;
        pendingAdviceNote = null;
        return {
          message: {
            customType: "watchdog-advice",
            content: text,
            display: false,
            details: { source: "watchdog" },
          },
        };
      });

      pi.on("turn_end", async (event, ctx) => {
        if (!controller.isEnabled()) return;
        try {
          const toolSummaries = event.toolResults
            .map((tr) => `[ToolResult ${tr.toolName}${tr.isError ? " ERROR" : ""}] ${summarizeMessageText(tr).slice(0, 600)}`)
            .join("\n");
          const turnDelta = [summarizeMessageText(event.message), toolSummaries].filter(Boolean).join("\n");
          if (!turnDelta.trim()) return;

          const advice = await controller.reviewTurn(
            {
              sessionId: typeof options.sessionId === "function" ? options.sessionId() : options.sessionId,
              cwd: options.cwd || ctx.cwd,
              userObjective: latestUserObjective || "Complete the user request accurately.",
              turnDeltaSummary: turnDelta,
              primaryModel: ctx.model,
              modelRegistry: ctx.modelRegistry,
              agentDir: options.agentDir,
            },
            "turn",
          );
          if (!advice) return;
          options.onAdvice?.(advice);
          const block = formatWatchdogAdviceBlock(advice);
          pi.sendMessage(
            {
              customType: "watchdog-advice",
              content: block,
              display: true,
              details: advice,
            },
            { deliverAs: advice.severity === "blocker" ? "steer" : "followUp" },
          );
        } catch {
          // Watchdog must never break the primary turn.
        }
      });

      pi.on("agent_end", async (event, ctx) => {
        if (!controller.isEnabled()) return;
        try {
          const cfgNow = readOmpFeaturesConfig(options.agentDir).watchdog;
          if (cfgNow.reviewMode !== "agent-end") return;
          const last = event.messages.at(-1);
          const delta = summarizeMessageText(last);
          if (!delta.trim()) return;
          const advice = await controller.reviewTurn(
            {
              sessionId: typeof options.sessionId === "function" ? options.sessionId() : options.sessionId,
              cwd: options.cwd || ctx.cwd,
              userObjective: latestUserObjective || "Complete the user request accurately.",
              turnDeltaSummary: delta,
              primaryModel: ctx.model,
              modelRegistry: ctx.modelRegistry,
              agentDir: options.agentDir,
            },
            "agent-end",
          );
          if (!advice) return;
          options.onAdvice?.(advice);
          pendingAdviceNote = formatWatchdogAdviceBlock(advice);
        } catch {
          // Ignore non-fatal watchdog error.
        }
      });
    },
  };
}
