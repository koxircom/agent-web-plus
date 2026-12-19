import type { AgentMessage, AssistantMessage, ToolResultMessage, UserMessage } from "@/lib/types";

/** Times refer to one displayed turn; null means the transcript cannot prove a breakdown. */
export interface NativeTurnDuration {
  totalSec: number;
  activeSec: number;
  pausedSec: number;
  queueSec: number;
  steerCount: number;
  interruptCount: number;
  uTime: number;
  aTime: number;
  toolCounts: Record<string, number>;
  toolSec: number | null;
  thinkingSec: number | null;
  approximate: boolean;
}

type ToolInterval = { start: number; end: number | null; ambiguous: boolean };
type Group = {
  user: UserMessage;
  firstAssistant: AssistantMessage | null;
  latestAssistant: AssistantMessage | null;
  latestEntryId: string | null;
  terminalAssistant: AssistantMessage | null;
  terminalEntryId: string | null;
  aborted: AssistantMessage | null;
  hasTerminal: boolean;
  steerCount: number;
  interruptCount: number;
  pausedMs: number;
  toolCounts: Map<string, number>;
  tools: Map<string, ToolInterval>;
  approximate: boolean;
  lastUserIndex: number;
};

function time(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function text(message: UserMessage): string {
  return typeof message.content === "string" ? message.content
    : Array.isArray(message.content) ? message.content.map(item => item.type === "text" ? item.text : "").join(" ").trim() : "";
}
function resumeInstruction(value: string): boolean {
  const t = value.trim();
  return /^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t)
    || (/^继续|^接着/i.test(t) && t.length <= 25);
}
function completedTime(message: AssistantMessage): number {
  const started = time(message.timestamp);
  const completed = time(message.completedAt);
  return completed && (!started || completed >= started) ? completed : 0;
}
function isTerminal(message: AssistantMessage): boolean {
  if (message.stopReason && message.stopReason !== "toolUse") return true;
  if (!Array.isArray(message.content)) return !message.stopReason;
  const calls = message.content.filter(block => block.type === "toolCall");
  return message.content.length > 0 && (!calls.some(block => block.toolName !== "select_quick_action" && block.toolName !== "ask_user")
    || calls.some(block => block.toolName === "select_quick_action" || block.toolName === "ask_user"));
}
function elapsedToolSeconds(tools: Map<string, ToolInterval>, turnStart: number, turnEnd: number, activeSec: number): number | null {
  if (!tools.size) return 0;
  const ranges = [...tools.values()];
  if (ranges.some(item => item.ambiguous || !item.start || item.end === null || item.end < item.start || item.start < turnStart || item.end > turnEnd)) return null;
  const sorted = ranges.map(item => [item.start, item.end!] as const).sort((a,b) => a[0] - b[0]);
  let sum = 0, start = sorted[0][0], end = sorted[0][1];
  for (const [nextStart, nextEnd] of sorted.slice(1)) {
    if (nextStart <= end) end = Math.max(end, nextEnd);
    else { sum += end - start; start = nextStart; end = nextEnd; }
  }
  const seconds = Math.round((sum + end - start) / 1000);
  return seconds <= activeSec ? seconds : null;
}

/** Compute turn metrics from the current native session snapshot, never from rendered DOM. */
export function buildNativeTurnDurations(
  messages: readonly AgentMessage[],
  entryIds: readonly (string | null | undefined)[],
  options: { engine: "pi" | "codex" | "acp"; hasEarlier?: boolean; isRunning?: boolean },
): Map<string, NativeTurnDuration> {
  const output = new Map<string, NativeTurnDuration>();
  const idCounts = new Map<string, number>();
  for (const id of entryIds) if (typeof id === "string" && id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  let current: Group | null = null;
  let firstGroup = true;
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === "user") { lastUserIndex = i; break; }

  const finalize = (atBoundary: boolean) => {
    if (!current || (options.isRunning && current.lastUserIndex === lastUserIndex)) return;
    const target = current.terminalAssistant ?? (atBoundary ? current.latestAssistant : null);
    const targetId = current.terminalAssistant ? current.terminalEntryId : (atBoundary ? current.latestEntryId : null);
    if (!target || !targetId || idCounts.get(targetId) !== 1) return;
    const uTime = time(current.user.timestamp), started = time(target.timestamp), completed = completedTime(target);
    // Codex's projected historical timestamp is not a completion time.
    if (options.engine === "codex" && !completed) return;
    const aTime = completed || started;
    if (!uTime || !aTime || aTime < uTime) return;
    const totalSec = Math.max(1, Math.round((aTime - uTime) / 1000));
    const pausedSec = Math.max(0, Math.min(totalSec, Math.round(current.pausedMs / 1000)));
    const activeSec = Math.max(1, totalSec - pausedSec);
    const firstAt = time(current.firstAssistant?.timestamp) || started;
    const queueSec = Math.max(0, Math.min(totalSec, Math.round((firstAt - uTime) / 1000)));
    const measuredTools = elapsedToolSeconds(current.tools, uTime, aTime, activeSec);
    output.set(targetId, {
      totalSec, activeSec, pausedSec, queueSec, steerCount: current.steerCount,
      interruptCount: current.interruptCount, uTime, aTime,
      toolCounts: Object.fromEntries(current.toolCounts),
      toolSec: measuredTools,
      thinkingSec: null,
      approximate: current.approximate || !completed || !started || !firstAt || !current.terminalAssistant,
    });
  };

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const id = typeof entryIds[index] === "string" && entryIds[index] ? entryIds[index]! : null;
    if (message.role === "user") {
      const msgTime = time(message.timestamp), lastTime = time(current?.latestAssistant?.timestamp);
      const longGap = lastTime > 0 && msgTime > lastTime && msgTime - lastTime > 45_000;
      const steer = current && !current.hasTerminal && !current.aborted && !longGap;
      const resume = current && current.aborted && (resumeInstruction(text(message)) || !current.hasTerminal);
      if (steer && current) {
        current.steerCount += 1; current.lastUserIndex = index; current.approximate = true;
      } else if (resume && current?.aborted) {
        const abortAt = completedTime(current.aborted) || time(current.aborted.timestamp);
        if (msgTime > abortAt && abortAt > 0) current.pausedMs += msgTime - abortAt;
        current.aborted = null; current.hasTerminal = false; current.interruptCount += 1;
        current.lastUserIndex = index; current.approximate = true;
      } else {
        finalize(true);
        current = { user: message, firstAssistant: null, latestAssistant: null, latestEntryId: null,
          terminalAssistant: null, terminalEntryId: null, aborted: null, hasTerminal: false,
          steerCount: 0, interruptCount: 0, pausedMs: 0, toolCounts: new Map(), tools: new Map(),
          approximate: Boolean(options.hasEarlier && firstGroup), lastUserIndex: index };
        firstGroup = false;
      }
    } else if (message.role === "assistant" && current) {
      current.firstAssistant ??= message;
      current.latestAssistant = message;
      current.latestEntryId = id;
      for (const block of message.content ?? []) {
        if (block.type !== "toolCall") continue;
        const name = block.toolName || "tool";
        current.toolCounts.set(name, (current.toolCounts.get(name) ?? 0) + 1);
        const callId = block.toolCallId;
        if (typeof callId === "string" && callId) {
          if (current.tools.has(callId)) current.tools.get(callId)!.ambiguous = true;
          else current.tools.set(callId, { start: completedTime(message), end: null, ambiguous: false });
        } else current.tools.set(`missing:${index}:${current.tools.size}`, { start: 0, end: null, ambiguous: true });
      }
      if (message.stopReason === "aborted" || message.stopReason === "error") current.aborted = message;
      else if (isTerminal(message)) {
        current.terminalAssistant = message; current.terminalEntryId = id; current.hasTerminal = true; current.aborted = null;
      }
    } else if (message.role === "toolResult" && current) {
      const result = message as ToolResultMessage;
      const interval = current.tools.get(result.toolCallId);
      if (interval && !result.inProgress) {
        if (interval.end !== null) interval.ambiguous = true;
        else interval.end = time(result.timestamp) || null;
      }
    }
  }
  finalize(false);
  return output;
}
