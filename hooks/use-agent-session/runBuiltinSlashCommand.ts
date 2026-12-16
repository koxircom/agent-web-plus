import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import { copyText } from "@/lib/clipboard";
import { bareMcpOpensSettings } from "@/lib/mcp-command";
import { classifySessionEngine, getEngineCapabilities } from "@/lib/execution-engine-capabilities";
import type { SettingsSection } from "@/lib/settings-navigation";
import type { SessionStatsInfo } from "@/lib/pi-types";
import {
  readCompactResult,
  type AgentStateResponse,
  type CodexServiceTier,
  type CompactCommandResult,
  type LastAssistantTextResponse,
  type BuiltinSlashCommandResult,
  type CompactResultInfo,
  type NoticeType,
  type SlashCommandInfo,
} from "./session-types-and-utils";

export interface BuiltinSlashCommandContext {
  executionEngine: "pi" | "codex" | "acp";
  sessionIdRef: MutableRefObject<string | null>;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType; recovery?: "session"; error?: unknown }) => void;
  ensureNewSession: () => Promise<string | null>;
  isCompacting: boolean;
  setIsCompacting: Dispatch<SetStateAction<boolean>>;
  setCompactError: Dispatch<SetStateAction<string | null>>;
  setCompactResult: Dispatch<SetStateAction<CompactResultInfo | null>>;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>;
  promoteNewSession: () => void;
  setAutoCompactionEnabled: Dispatch<SetStateAction<boolean>>;
  loadTools: (sid: string) => Promise<unknown>;
  loadSlashCommands: () => Promise<SlashCommandInfo[]>;
  loadModels: () => Promise<void>;
  setSessionStatsOverride: Dispatch<SetStateAction<SessionStatsInfo | null>>;
  onSessionStatsPanelOpen?: () => void;
  onOpenSettings?: (section: SettingsSection) => void;
  slashCommandsForMcp: () => Promise<SlashCommandInfo[] | null>;
  agentRunningRef: MutableRefObject<boolean>;
  bashRunningRef: MutableRefObject<boolean>;
  appendedLeafRef: MutableRefObject<{ base: string | null; lastEntryId: string; leafId: string } | null>;
  activeLeafId: string | null;
  entryIdsRef: MutableRefObject<string[]>;
  onSessionForked?: (newSessionId: string) => void;
  onEngineModeChange?: (modeId: string) => Promise<void> | void;
  onServiceTierChange?: (tier: CodexServiceTier) => Promise<void> | void;
  currentServiceTier?: CodexServiceTier;
}

export async function runBuiltinSlashCommand(
  text: string,
  ctx: BuiltinSlashCommandContext,
): Promise<BuiltinSlashCommandResult> {
    if (!text.startsWith("/")) return { handled: false };
    const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!match) return { handled: false };

    const [, commandName, rawArgs = ""] = match;
    const args = rawArgs.trim();
    const effectiveEngine = classifySessionEngine(ctx.sessionIdRef.current, ctx.executionEngine);
    const caps = getEngineCapabilities(effectiveEngine);
    // Retired Codex statistics must not create a session or request metadata.
    if (commandName === "session" && !caps.supportsSessionStats) {
      const message = "Codex 统计已停用，请使用官方账号统计";
      ctx.addNotice({ type: "info", message });
      return { handled: true, message };
    }
    const unsupportedByCaps =
      (commandName === "compact" && !caps.supportsCompact)
      || (commandName === "auto-compact" && !caps.supportsAutoCompact)
      || (commandName === "reload" && !caps.supportsReload)
      || (commandName === "clone" && !caps.supportsClone)
      || (commandName === "mcp" && !caps.supportsMcpSettings);
    if (effectiveEngine === "acp" && unsupportedByCaps) {
      const message = `Antigravity 暂不支持 /${commandName} 命令`;
      ctx.addNotice({ type: "info", message });
      return { handled: true, message };
    }
    const complete = (result: BuiltinSlashCommandResult): BuiltinSlashCommandResult => {
      if (!result.handled) return result;
      if (result.error) {
        ctx.addNotice({ type: "error", message: result.error });
      } else if (!result.action) {
        // A command that opens a panel says nothing: the panel is the answer.
        ctx.addNotice({ type: "success", message: result.message ?? "操作已完成" });
      }
      return result;
    };
    const ensureSid = async (): Promise<string | null> => ctx.sessionIdRef.current ?? await ctx.ensureNewSession();

    try {
      switch (commandName) {
        case "compact": {
          const sid = await ensureSid();
          if (!sid || ctx.isCompacting) return complete({ handled: true, error: "No active session to compact" });
          ctx.setIsCompacting(true);
          ctx.setCompactError(null);
          ctx.setCompactResult(null);
          const result = await sendAgentCommand<CompactCommandResult>(sid, {
            type: "compact",
            ...(args ? { customInstructions: args } : {}),
          });
          ctx.setCompactResult(readCompactResult(result, "manual"));
          if ((await ctx.loadSession(sid, true)) !== "error") ctx.promoteNewSession();
          return complete({ handled: true, message: "Compacted context" });
        }

        case "auto-compact": {
          const sid = await ensureSid();
          if (!sid) return complete({ handled: true, error: "No active session" });
          // Read the live wrapper (this POST starts it if idle) so the toggle
          // follows settings.json, not the React default of `true`.
          const liveState = await sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" });
          const nextEnabled = !(liveState?.autoCompactionEnabled ?? true);
          await sendAgentCommand(sid, {
            type: "set_auto_compaction",
            enabled: nextEnabled,
          });
          ctx.setAutoCompactionEnabled(nextEnabled);
          return complete({
            handled: true,
            message: nextEnabled
              ? "Auto-compaction enabled"
              : "Auto-compaction disabled",
          });
        }

        case "reload": {
          const sid = await ensureSid();
          if (!sid) return complete({ handled: true, error: "No active session to reload" });
          await sendAgentCommand(sid, { type: "reload" });
          await Promise.all([
            ctx.loadSession(sid, false, true),
            ctx.loadTools(sid),
            ctx.loadSlashCommands(),
            ctx.loadModels(),
          ]);
          return complete({ handled: true, message: "Reloaded session resources" });
        }

        case "name": {
          const sid = await ensureSid();
          if (!sid) return complete({ handled: true, error: "No active session to name" });
          if (!args) return complete({ handled: true, error: "Usage: /name <name>" });
          await sendAgentCommand(sid, { type: "set_session_name", name: args });
          if ((await ctx.loadSession(sid)) !== "error") ctx.promoteNewSession();
          return complete({ handled: true, message: `Session renamed to ${args}` });
        }

        case "session": {
          const sid = await ensureSid();
          if (!sid) return complete({ handled: true, error: "No active session" });
          const stats = await sendAgentCommand<SessionStatsInfo>(sid, { type: "get_session_stats" });
          if (stats) {
            ctx.setSessionStatsOverride(stats);
          }
          ctx.onSessionStatsPanelOpen?.();
          return complete({ handled: true, action: "openSessionStats" });
        }

        case "mcp": {
          // Only a bare /mcp, and only when pi's built-in MCP extension owns it or
          // nothing does (lib/mcp-command.ts): another extension's /mcp is sent as
          // before, and so is every subcommand, since `/mcp login`, `logout` and
          // `reconnect` act on this session's own connections. Returning before
          // onSend leaves no "/mcp" bubble and no sidebar row for a new chat; a
          // streaming run is not touched.
          if (args || !ctx.onOpenSettings) return { handled: false };
          const commands = await ctx.slashCommandsForMcp();
          if (!commands || !bareMcpOpensSettings(commands)) return { handled: false };
          ctx.onOpenSettings("mcp");
          return complete({ handled: true, action: "openSettings" });
        }

        case "copy": {
          const sid = await ensureSid();
          if (!sid) return complete({ handled: true, error: "No active session" });
          const data = await sendAgentCommand<LastAssistantTextResponse>(sid, { type: "get_last_assistant_text" });
          const textToCopy = data?.text ?? "";
          if (!textToCopy) return complete({ handled: true, error: "No assistant message to copy" });
          await copyText(textToCopy);
          return complete({ handled: true, message: "Copied last assistant message" });
        }

        case "clone": {
          const sid = await ensureSid();
          if (!sid) return complete({ handled: true, error: "No active session to clone" });
          if (ctx.agentRunningRef.current || ctx.bashRunningRef.current) {
            return complete({ handled: true, error: "Cannot clone while the session is running" });
          }
          const appended = typeof ctx.appendedLeafRef !== "undefined" ? ctx.appendedLeafRef.current : null;
          const appendedLeafId = appended && appended.base === ctx.activeLeafId && ctx.entryIdsRef.current.at(-1) === appended.lastEntryId
            ? appended.leafId
            : null;
          const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
            type: "clone",
            leafId: ctx.activeLeafId && appendedLeafId ? appendedLeafId : (appendedLeafId ?? ctx.activeLeafId),
          });
          if (result?.cancelled || !result?.newSessionId) {
            return complete({ handled: true, error: "Cannot clone an empty or unsaved session" });
          }
          const completed = complete({ handled: true, message: "Cloned current session branch" });
          ctx.onSessionForked?.(result.newSessionId);
          return completed;
        }

        case "plan": {
          if ((effectiveEngine !== "codex" && effectiveEngine !== "acp") || !ctx.onEngineModeChange) {
            return { handled: false };
          }
          await ctx.onEngineModeChange("plan");
          return complete({ handled: true, message: "已切换到计划模式（Plan）" });
        }

        case "default": {
          if ((effectiveEngine !== "codex" && effectiveEngine !== "acp") || !ctx.onEngineModeChange) {
            return { handled: false };
          }
          await ctx.onEngineModeChange("default");
          return complete({ handled: true, message: "已切回默认模式（Default）" });
        }

        case "fast": {
          if (effectiveEngine !== "codex" || !ctx.onServiceTierChange) {
            return { handled: false };
          }
          const lower = args.toLowerCase();
          const nextTier: CodexServiceTier = lower === "on" || lower === "fast" || lower === "true" || lower === "1"
            ? "fast"
            : lower === "off" || lower === "default" || lower === "standard" || lower === "false" || lower === "0"
              ? "default"
              : (ctx.currentServiceTier === "fast" ? "default" : "fast");
          await ctx.onServiceTierChange(nextTier);
          return complete({
            handled: true,
            message: nextTier === "fast" ? "已开启 Codex 极速模式（Fast）" : "已切回 Codex 标准档位",
          });
        }

        case "review": {
          if (effectiveEngine !== "codex") return { handled: false };
          const sid = await ensureSid();
          if (!sid) return complete({ handled: true, error: "当前没有可审查的 Codex 会话" });
          await sendAgentCommand(sid, {
            type: "review",
            ...(args ? { instructions: args } : {}),
          });
          ctx.promoteNewSession();
          return complete({ handled: true, message: "已启动 Codex 原生代码审查" });
        }

        case "revert": {
          if (effectiveEngine !== "codex") return { handled: false };
          const sid = await ensureSid();
          if (!sid) return complete({ handled: true, error: "当前没有可回滚的 Codex 会话" });
          if (ctx.agentRunningRef.current || ctx.bashRunningRef.current) {
            return complete({ handled: true, error: "会话正在运行，请先停止后再回滚" });
          }
          await sendAgentCommand(sid, {
            type: "revert",
            ...(args ? { beforeTurnId: args } : {}),
          });
          await ctx.loadSession(sid, true);
          return complete({ handled: true, message: "已回滚上一轮 Codex 对话" });
        }

        default:
          return { handled: false };
      }
    } catch (e) {
      return complete({ handled: true, error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (commandName === "compact") ctx.setIsCompacting(false);
    }
}
