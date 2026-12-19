import type { SessionInfo } from "./types";
import type { EnhancementStateReadResult } from "./enhancement-state-store.cjs";

export interface ExecutionEngineBootSnapshot {
  defaultEngine: "pi" | "codex" | "acp";
  codexEnabled: boolean;
  codexNativeMode?: boolean;
  acpEnabled?: boolean;
  selectedConnectionId: string | null;
  connections: Array<{ id: string; enabled: boolean }>;
}

export interface WebUserBootSnapshot {
  authEnabled: boolean;
  canManage: boolean;
  currentUser: {
    id: string;
    username: string;
    displayName: string;
    role: "admin" | "member";
    effectivePermissions?: {
      permissions?: Partial<import("./web-permissions").WebUserFeaturePermissions>;
    };
  } | null;
}

export interface ShellBootSnapshot {
  runtimeVersion: string;
  hiddenProjects: import("./hidden-projects").HiddenProject[];
  homeDir?: string;
  openInExplorer: {
    supported: boolean;
    reason: string | null;
    platform: string;
  };
  browserTitle?: {
    version: number;
    revision: number;
    title: string;
    customTitle: string;
    appearance: import("./browser-tab-appearance").BrowserTabAppearance | null;
  };
  safetyPolicyMode?: import("./tool-safety-policy").ToolSafetyMode;
  initialModelNames?: Record<string, string>;
}

export interface SidebarBootstrap {
  renderedAt: number;
  sessions: SessionInfo[];
  sessionListVersion: number;
  runningSessionIds: string[];
  completionNotificationSuppressedSessionIds: string[];
  decorations: EnhancementStateReadResult | null;
  pinnedSessionIds?: string[];
  archivedSessionIds?: string[];
  executionEngineBoot?: ExecutionEngineBootSnapshot;
  webUserBoot?: WebUserBootSnapshot;
  shellBoot?: ShellBootSnapshot;
}

export type BootstrapPinArchiveState = {
  pinnedSessionIds?: readonly string[];
  archivedSessionIds?: readonly string[];
} | null | undefined;

export const BOOTSTRAP_PINNED_HEADER_HEIGHT = 28;
export const BOOTSTRAP_RECENTS_HEADER_HEIGHT = 34;

function extractUniqueIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of raw) {
    const candidate = typeof entry === "string"
      ? entry
      : entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
        ? (entry as { id: string }).id
        : "";
    const trimmed = candidate.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    ids.push(trimmed);
  }
  return ids;
}

/** Extract deduplicated pinned & archived session IDs from persisted models/member UI config. */
export function extractBootstrapPinArchiveIds(
  source: { pinnedSessions?: unknown; archivedSessions?: unknown } | null | undefined,
): { pinnedSessionIds: string[]; archivedSessionIds: string[] } {
  return {
    pinnedSessionIds: extractUniqueIdList(source?.pinnedSessions),
    archivedSessionIds: extractUniqueIdList(source?.archivedSessions),
  };
}

function isBootstrapRootPinned(
  root: { id?: string; pinned?: boolean } | null | undefined,
  pinnedSet: ReadonlySet<string>,
): boolean {
  const id = root?.id;
  if (!id) return false;
  if (id.startsWith("codex:") || typeof root?.pinned === "boolean") {
    return root?.pinned === true;
  }
  return pinnedSet.has(id);
}

/** Filter archived sessions and stable-sort pinned sessions first during SSR / pre-runtime hydration. */
export function applyBootstrapSessionPinArchive<T extends { root: { id: string; pinned?: boolean } }>(
  groups: T[],
  state: BootstrapPinArchiveState,
): T[] {
  if (!Array.isArray(groups) || groups.length === 0 || !state) return groups;
  const archivedSet = new Set(state.archivedSessionIds ?? []);
  const pinnedSet = new Set(state.pinnedSessionIds ?? []);
  if (archivedSet.size === 0 && pinnedSet.size === 0 && !groups.some((group) => typeof group?.root?.pinned === "boolean")) {
    return groups;
  }

  const filtered = archivedSet.size > 0
    ? groups.filter((group) => {
        const rootId = group?.root?.id;
        return typeof rootId === "string" && rootId.length > 0 && !archivedSet.has(rootId);
      })
    : groups.slice();

  return filtered.sort((left, right) => (
    Number(isBootstrapRootPinned(right?.root, pinnedSet))
    - Number(isBootstrapRootPinned(left?.root, pinnedSet))
  ));
}

/** Compute exact Pinned/Recents section headers and row Y offsets matching the runtime metadata engine. */
export function computeBootstrapSessionLayout<
  T extends { root: { id: string; pinned?: boolean }; visibleWorkgroupChildren?: Array<{ root: { id: string } }> },
>(
  families: readonly T[],
  state: BootstrapPinArchiveState,
  rowHeight: (id: string) => number,
): {
  sectionLayout: { pinnedCount: number; pinnedHeaderHeight: number; recentsTop: number | null; recentsHeaderHeight: number };
  itemTops: number[];
} {
  const pinnedHeaderHeight = BOOTSTRAP_PINNED_HEADER_HEIGHT;
  const recentsHeaderHeight = BOOTSTRAP_RECENTS_HEADER_HEIGHT;
  if (!Array.isArray(families) || families.length === 0) {
    return {
      sectionLayout: { pinnedCount: 0, pinnedHeaderHeight, recentsTop: null, recentsHeaderHeight },
      itemTops: [0],
    };
  }

  const pinnedSet = new Set(state?.pinnedSessionIds ?? []);
  let pinnedCount = 0;
  for (const family of families) {
    if (isBootstrapRootPinned(family?.root, pinnedSet)) pinnedCount += 1;
    else break;
  }

  let currentTop = pinnedCount > 0 ? pinnedHeaderHeight : 0;
  const itemTops = [currentTop];
  let recentsTop: number | null = null;

  for (let i = 0; i < families.length; i += 1) {
    const family = families[i];
    let familyHeight = rowHeight(family.root.id);
    if (Array.isArray(family.visibleWorkgroupChildren)) {
      for (const child of family.visibleWorkgroupChildren) {
        familyHeight += rowHeight(child.root.id);
      }
    }
    currentTop += familyHeight;
    if (pinnedCount > 0 && i === pinnedCount - 1 && pinnedCount < families.length) {
      recentsTop = currentTop;
      currentTop += recentsHeaderHeight;
    }
    itemTops.push(currentTop);
  }

  return {
    sectionLayout: { pinnedCount, pinnedHeaderHeight, recentsTop, recentsHeaderHeight },
    itemTops,
  };
}
