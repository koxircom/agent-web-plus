import type { SessionFamily } from "./session-family";
import type { SessionInfo } from "./types";

/**
 * A subagent may only be opened/viewed inside a session that is associated
 * with it: its own session, or an ancestor session (parent/grandparent) in the
 * subagent chain. Siblings and unrelated sessions must never see it.
 */
export function isSubagentVisibleInSession(
  subagent: SessionInfo,
  selectedSessionId: string | null | undefined,
  sessionsById?: ReadonlyMap<string, SessionInfo>,
): boolean {
  if (!selectedSessionId) return false;
  const relation = subagent.relation;
  if (relation?.kind !== "subagent") return false;
  if (subagent.id === selectedSessionId) return true;

  const visited = new Set<string>();
  let parentId: string | undefined = relation.parentSessionId;
  while (parentId && !visited.has(parentId)) {
    if (parentId === selectedSessionId) return true;
    visited.add(parentId);
    const parent: SessionInfo | undefined = sessionsById?.get(parentId);
    if (!parent) break;
    if (parent.relation?.kind !== "subagent") break;
    parentId = parent.relation.parentSessionId;
  }
  return false;
}

/**
 * Data-layer visibility boundary for the subagent work panel and topbar
 * status indicator. Whenever any member of the active session family (its
 * root or one of its subagents) is selected, all legitimate subagents under
 * that family's root are returned so the work panel keeps the full list open
 * while the selected card is marked as the current chat. Entries whose
 * ancestry cannot be traced back to the family root (forged cross-family
 * entries) are filtered out.
 */
export function scopedSubagentsForSession(
  family: SessionFamily | null | undefined,
  selectedSessionId: string | null | undefined,
  sessionsById?: ReadonlyMap<string, SessionInfo>,
): SessionInfo[] {
  if (!family || !selectedSessionId) return [];
  const rootId = family.root.id;
  const familyIds = new Set([rootId, ...family.subagents.map((session) => session.id)]);
  if (!familyIds.has(selectedSessionId)) return [];
  const selectedBelongsToRoot = selectedSessionId === rootId
    || family.subagents.some((session) => (
      session.id === selectedSessionId
      && session.relation?.kind === "subagent"
      && isSubagentVisibleInSession(session, rootId, sessionsById)
    ));
  if (!selectedBelongsToRoot) return [];
  return family.subagents.filter((subagent) => (
    subagent.relation?.kind === "subagent"
    && isSubagentVisibleInSession(subagent, rootId, sessionsById)
  ));
}
