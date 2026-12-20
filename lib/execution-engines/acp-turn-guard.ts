/**
 * Pure guards for ACP/AGY turn completion & premature background-task dequeue.
 * Kept dependency-free so unit tests can import directly via jiti.
 */

export const ACP_SYNC_EXECUTION_GUIDANCE =
  "ACP 单轮执行约束：禁止将长命令转入后台后直接返回 end_turn；请使用同步长超时命令等待其完成后再结束当前回合。";

export interface AcpTurnMessageLike {
  role?: string;
  content?: ReadonlyArray<{ type?: string; text?: string }> | string;
}

export interface AcpPrematureEndCheck {
  premature: boolean;
  reason?: "empty_tool_result_with_pending_text" | "background_command_text";
  detail?: string;
}

const COMPLETED_TURN_RE = /(已完成|已通过|已部署|已修复|已同步|已推送|构建成功|验证通过|all done|completed successfully|finished successfully)/i;
const BACKGROUND_PENDING_RE = /(转入后台|后台执行|后台运行|后台继续|正在执行[^\n]{0,80}(?:构建|测试|部署|typecheck|check:version)|完成后我将|通过后立即|running in the background|moved to the background|sent to the background|still running in the background)/i;

function extractMessageText(msg: AcpTurnMessageLike | undefined): string {
  if (!msg) return "";
  if (typeof msg.content === "string") return msg.content;
  if (!Array.isArray(msg.content)) return "";
  return msg.content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n")
    .trim();
}

function isEmptyToolResultMessage(msg: AcpTurnMessageLike | undefined): boolean {
  if (!msg || (msg.role !== "toolResult" && msg.role !== "tool")) return false;
  if (typeof msg.content === "string") return msg.content.trim().length === 0;
  if (!Array.isArray(msg.content)) return true;
  if (msg.content.length === 0) return true;
  return msg.content.every((block) => {
    if (!block || typeof block !== "object") return true;
    if (block.type === "text") return typeof block.text !== "string" || block.text.trim().length === 0;
    return false;
  });
}

/**
 * Detect when an ACP CLI (e.g. agy) prematurely returns stopReason="end_turn"
 * while a tool command appears to have been backgrounded and is still running.
 * Designed conservatively to avoid stalling ordinary completed replies.
 */
export function detectAcpPrematureBackgroundTurnEnd(
  messages: AcpTurnMessageLike[],
  turnStartIndex = 0,
): AcpPrematureEndCheck {
  const slice = turnStartIndex > 0 ? messages.slice(turnStartIndex) : messages;
  if (slice.length === 0) return { premature: false };

  let lastAssistantText = "";
  let lastToolResultEmpty = false;
  let sawToolResult = false;

  for (const msg of slice) {
    if (msg?.role === "toolResult" || msg?.role === "tool") {
      sawToolResult = true;
      lastToolResultEmpty = isEmptyToolResultMessage(msg);
    } else if (msg?.role === "assistant") {
      const txt = extractMessageText(msg);
      if (txt) lastAssistantText = txt;
    }
  }

  if (!lastAssistantText) return { premature: false };

  const tail = lastAssistantText.slice(-400);
  const claimsBackgroundPending = BACKGROUND_PENDING_RE.test(tail);
  if (!claimsBackgroundPending) return { premature: false };

  // If the closing paragraph clearly confirms completion without still-waiting phrasing, allow normal dequeue.
  if (COMPLETED_TURN_RE.test(tail) && !/(完成后我将|通过后立即|转入后台|running in the background|moved to the background|sent to the background)/i.test(tail)) {
    return { premature: false };
  }

  if (sawToolResult && lastToolResultEmpty) {
    return {
      premature: true,
      reason: "empty_tool_result_with_pending_text",
      detail: "最后一个工具返回为空且回复提示后台任务尚未完成，已暂停自动出队 followUp。",
    };
  }

  return {
    premature: true,
    reason: "background_command_text",
    detail: "回复表明仍有后台命令/长任务执行中，已暂停自动出队 followUp。",
  };
}
