import { classifySessionId } from "./codex-connection-session-id.ts";
export type ExecutionEngine = "pi" | "codex" | "acp";

/** Session identity wins; a new composer supplies its engine explicitly.
 * The shared default is only for older callers that supplied no context. */
export function resolveExecutionEngine(
  requested: unknown,
  fallback: ExecutionEngine,
  sessionId?: string | null,
): ExecutionEngine {
  if (requested !== undefined && requested !== null && requested !== "pi" && requested !== "codex" && requested !== "acp") {
    throw new RangeError("执行引擎无效，请选择 Pi Agent、Codex 或 Antigravity");
  }
  if (sessionId) {
    if (sessionId === "acp" || sessionId.startsWith("acp:")) return "acp";
    const classification = classifySessionId(sessionId);
    return classification.kind === "codex" || classification.kind === "invalid-codex" ? "codex" : "pi";
  }
  return requested === "pi" || requested === "codex" || requested === "acp" ? requested : fallback;
}
