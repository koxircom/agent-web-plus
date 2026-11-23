import type { WorkgroupRecord } from "./enhancement-state-store.cjs";
import type { SessionFamily } from "./session-family";

/** Sidebar-only projection. The journal remains the only relationship owner. */
export type WorkgroupSidebarFamily = SessionFamily & {
  allWorkgroupChildren: SessionFamily[];
  visibleWorkgroupChildren: SessionFamily[];
  hasWorkgroupChildren: boolean;
  workgroupCode?: string;
};

type ValidGroup = { code: string; master: string; workers: Array<{ sessionId: string; index: number }> };

/**
 * Group already-filtered, already-sorted families without changing them. A
 * missing parent leaves its visible workers at the top level; conflicting or
 * malformed groups never hide a session. Hidden SDK subagents remain owned by
 * the original SessionFamily and are not confused with visible work sessions.
 */
export function groupWorkgroupSidebarFamilies(
  families: readonly SessionFamily[],
  workgroups: Record<string, WorkgroupRecord> | null | undefined,
  collapsed: ReadonlySet<string> = new Set(),
): WorkgroupSidebarFamily[] {
  const byId = new Map<string, SessionFamily>();
  const duplicateIds = new Set<string>();
  for (const family of families) {
    const sid = family?.root?.id;
    if (typeof sid !== "string" || !sid) continue;
    if (byId.has(sid)) duplicateIds.add(sid);
    else byId.set(sid, family);
  }
  const valid: ValidGroup[] = [];
  const claims = new Map<string, Set<string>>();
  let invalidMetadata = false;
  if (workgroups && typeof workgroups === "object" && !Array.isArray(workgroups)) {
    for (const [code, raw] of Object.entries(workgroups)) {
      if (!/^[A-Z]{1,80}$/.test(code) || !raw || typeof raw !== "object" ||
          raw.groupCode !== code || raw.groupId !== code ||
          typeof raw.masterSessionId !== "string" || !raw.masterSessionId || !Array.isArray(raw.workers)) {
        invalidMetadata = true; continue;
      }
      const members = new Set([raw.masterSessionId]);
      const indices = new Set<number>();
      const workers: ValidGroup["workers"] = [];
      let good = true;
      for (const child of raw.workers) {
        if (!child || typeof child.sessionId !== "string" || !child.sessionId || members.has(child.sessionId) ||
            !Number.isSafeInteger(child.workerIndex) || child.workerIndex < 1 || indices.has(child.workerIndex)) {
          good = false; break;
        }
        members.add(child.sessionId); indices.add(child.workerIndex);
        workers.push({ sessionId: child.sessionId, index: child.workerIndex });
      }
      if (!good) { invalidMetadata = true; continue; }
      valid.push({ code, master: raw.masterSessionId, workers });
      for (const id of members) {
        const set = claims.get(id) ?? new Set<string>(); set.add(code); claims.set(id, set);
      }
    }
  }
  const childrenByMaster = new Map<string, { code: string; children: SessionFamily[] }>();
  const hiddenTopLevel = new Set<string>();
  // An invalid record may conceal claims against otherwise valid groups. Do
  // not remove any top-level rows until the authoritative snapshot is sound.
  if (invalidMetadata) return families.map(family => ({ ...family, allWorkgroupChildren: [], visibleWorkgroupChildren: [], hasWorkgroupChildren: false }));
  for (const group of valid) {
    const members = [group.master, ...group.workers.map(worker => worker.sessionId)];
    if (members.some(id => duplicateIds.has(id) || (claims.get(id)?.size ?? 0) !== 1)) continue;
    if (!byId.has(group.master)) continue;
    const children = [...group.workers].sort((a, b) => a.index - b.index)
      .flatMap(worker => byId.has(worker.sessionId) ? [byId.get(worker.sessionId)!] : []);
    if (!children.length) continue;
    childrenByMaster.set(group.master, { code: group.code, children });
    for (const child of children) hiddenTopLevel.add(child.root.id);
  }
  return families.filter(family => !hiddenTopLevel.has(family?.root?.id)).map(family => {
    const grouped = childrenByMaster.get(family.root.id);
    const children = grouped?.children ?? [];
    return {
      ...family,
      allWorkgroupChildren: children,
      visibleWorkgroupChildren: collapsed.has(family.root.id) ? [] : children,
      hasWorkgroupChildren: children.length > 0,
      ...(grouped ? { workgroupCode: grouped.code } : {}),
    };
  });
}

/** A server-verified identity badge, independent of per-browser optional tags.
 * Never infer a role from a title, local cache, or visual nesting. */
export function getWorkgroupRoleTag(
  sessionId: string,
  state: { workgroups?: Record<string, WorkgroupRecord>; sessionTagsDefinitions: Array<{ id: string; name: string; color?: string }>; sessionTagMappings: Record<string, unknown> } | null | undefined,
): { id: string; name: string; color?: string } | undefined {
  if (!state || !Array.isArray(state.sessionTagsDefinitions) || !state.sessionTagMappings) return;
  const matches: Array<{ id: string; name: string }> = [];
  for (const [code, group] of Object.entries(state.workgroups ?? {})) {
    if (!/^[A-Z]{1,80}$/.test(code) || !group || group.groupCode !== code || group.groupId !== code || !Array.isArray(group.workers)) return;
    const ids = new Set([group.masterSessionId]);
    const indices = new Set<number>();
    if (group.masterSessionId === sessionId) matches.push({ id: group.masterTagId, name: `主控 ${code}` });
    for (const worker of group.workers) {
      if (!worker || !worker.sessionId || ids.has(worker.sessionId) || !Number.isSafeInteger(worker.workerIndex) || worker.workerIndex < 1 || indices.has(worker.workerIndex)) return;
      ids.add(worker.sessionId); indices.add(worker.workerIndex);
      if (worker.sessionId === sessionId) matches.push({ id: worker.tagId, name: `被控 ${code}${worker.workerIndex}` });
    }
  }
  if (matches.length !== 1) return;
  const role = matches[0];
  const mapped = state.sessionTagMappings[sessionId];
  if (!Array.isArray(mapped) || !mapped.includes(role.id)) return;
  const definitions = state.sessionTagsDefinitions.filter(tag => tag && tag.id === role.id);
  if (definitions.length !== 1 || definitions[0].name !== role.name) return;
  return definitions[0];
}

/** One effective tag list for rendering and virtual row measurement. */
export function mergeWorkgroupRoleTag<T extends { id: string; name: string; color?: string }>(
  tags: readonly T[], role: T | undefined,
): T[] {
  return role ? [role, ...tags.filter(tag => tag.id !== role.id)] : [...tags];
}
