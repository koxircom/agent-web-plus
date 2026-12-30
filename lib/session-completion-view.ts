export type SessionCompletionView = { turnIds: string[]; sourceRevision?: number };
import { VISIBLE_STATUS_FRESHNESS_MS } from "./status-freshness";
const STATUS_TTL_MS = VISIBLE_STATUS_FRESHNESS_MS;

/** Only the current, engine-scoped, fresh native status may authorize a view action. */
export function sessionCompletionView(envelope: unknown, engine: "pi" | "codex" | "acp", sessionId: string, now: number): SessionCompletionView | null {
  if (!envelope || typeof envelope !== "object" || !sessionId || !Number.isFinite(now)) return null;
  const e = envelope as { engine?: unknown; observedAt?: unknown; payload?: unknown };
  if (e.engine !== engine || typeof e.observedAt !== "number" || !Number.isFinite(e.observedAt) || now < e.observedAt || now - e.observedAt >= STATUS_TTL_MS || !e.payload || typeof e.payload !== "object") return null;
  const review = (e.payload as { completionReview?: unknown }).completionReview as { version?: unknown; available?: unknown; sessions?: unknown; sourceRevision?: unknown } | undefined;
  if (!review || review.version !== 1 || review.available !== true || !Array.isArray(review.sessions)) return null;
  if (engine === "codex" && (!Number.isSafeInteger(review.sourceRevision) || (review.sourceRevision as number) < 0)) return null;
  const seen = new Set<string>(); let selected: string[] | null = null;
  for (const raw of review.sessions) {
    if (!raw || typeof raw !== "object") return null;
    const row = raw as { sessionId?: unknown; pendingTurnIds?: unknown };
    if (typeof row.sessionId !== "string" || !row.sessionId || seen.has(row.sessionId) || !Array.isArray(row.pendingTurnIds) ||
        !row.pendingTurnIds.length || row.pendingTurnIds.length > 500 ||
        row.pendingTurnIds.some(id => typeof id !== "string" || !id.trim() || id.length > 512 || /[\x00-\x1f\x7f]/.test(id)) ||
        new Set(row.pendingTurnIds).size !== row.pendingTurnIds.length) return null;
    seen.add(row.sessionId);
    if (row.sessionId === sessionId) selected = [...row.pendingTurnIds] as string[];
  }
  if (!selected) return null;
  return { turnIds: selected, ...(engine === "codex" ? { sourceRevision: review.sourceRevision as number } : {}) };
}

export async function markSessionCompletionsViewed(sessionId: string, view: SessionCompletionView): Promise<void> {
  const response = await fetch("/api/session-completions/viewed", {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ sessionId, turnIds: view.turnIds, ...(view.sourceRevision === undefined ? {} : { sourceRevision: view.sourceRevision }) }),
    signal: AbortSignal.timeout(8_000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || result.ok !== true) throw new Error(response.status === 409 ? "完成记录或连接已变化，请刷新后重试" : "查看状态暂时无法确认，请稍后刷新核对");
}
