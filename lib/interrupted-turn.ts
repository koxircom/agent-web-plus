/**
 * Detect a turn that a previous runtime left unanswered.
 *
 * When the server restarts (deploy, crash, manual restart) an in-flight turn is
 * cut short: the user message is already persisted in the transcript, but no
 * assistant entry ever follows and no error is surfaced. The transcript then
 * ends on a user message that nothing can answer any more, because the current
 * runtime started after that message was written.
 *
 * `serverStartedAtMs` is the current process start time (from `/api/health`
 * uptime). A trailing user message older than it, while nothing is running,
 * is exactly that case — so callers can show an explicit notice instead of
 * silently doing nothing.
 */

export interface InterruptedTurn {
  /** Epoch milliseconds of the unanswered user message. */
  timestamp: number;
  /** Plain text of the unanswered user message (empty when it only had attachments). */
  text: string;
}

export interface InterruptedTurnInput {
  /** Current process start time in epoch ms, or null when unknown. */
  serverStartedAtMs: number | null;
  /** True while the session is streaming, running tools, or has a queued/steered run. */
  busy: boolean;
  messages: readonly unknown[];
}

function userText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: "text"; text?: string } =>
      Boolean(block) && typeof block === "object" && (block as { type?: unknown }).type === "text")
    .map(block => block.text ?? "")
    .join("\n");
}

export function detectInterruptedTurn(input: InterruptedTurnInput): InterruptedTurn | null {
  const { serverStartedAtMs, busy, messages } = input;
  if (serverStartedAtMs === null || !Number.isFinite(serverStartedAtMs)) return null;
  if (busy) return null;
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const last = messages[messages.length - 1] as { role?: unknown; timestamp?: unknown; content?: unknown } | null;
  if (!last || last.role !== "user") return null;

  const timestamp = last.timestamp;
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  // Written by the current runtime: a normal in-flight turn, not an interruption.
  if (timestamp >= serverStartedAtMs) return null;

  return { timestamp, text: userText(last.content).trim() };
}
