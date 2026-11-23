import type { SessionInfo } from "@/lib/types";

type MembershipResult = { sessions: SessionInfo[]; status: "listed" | "active" | "absent" | "unknown" };

/** Never infer deletion, or continued membership, from an incomplete catalog. */
export async function reconcileOmittedCodexSession(
  sessions: SessionInfo[], candidate: SessionInfo | null,
  fetchMembership: (id: string) => Promise<unknown>,
): Promise<MembershipResult> {
  if (!candidate || !candidate.id.startsWith("codex:") || sessions.some(row => row.id === candidate.id)) {
    return { sessions, status: "listed" };
  }
  try {
    const result = await fetchMembership(candidate.id);
    if (!result || typeof result !== "object" || !("sessionId" in result) || result.sessionId !== candidate.id || !("membership" in result)) {
      return { sessions, status: "unknown" };
    }
    if (result.membership === "active") return { sessions: [candidate, ...sessions], status: "active" };
    if (result.membership === "archived" || result.membership === "missing") return { sessions, status: "absent" };
  } catch { /* Unavailable authority is not a deletion receipt. */ }
  return { sessions, status: "unknown" };
}
