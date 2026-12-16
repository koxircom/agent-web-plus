import { codexWorkspaceKeyOf } from "./project-groups";
import { workspaceKeyOf } from "./workspace-memory";
import type { SessionSearchResult } from "./session-search";
import type { EnhancementSearchResultFields } from "./sidebar-decorations-store";

/** Classify the current search snapshot without changing result order or storage. */
export function classifyNativeSearchResults(
  results: readonly SessionSearchResult[],
  options: { engine: "pi" | "codex" | "acp"; currentProjectKey: string | null; foldingEnabled: boolean; archivedIds: ReadonlySet<string>; archiveKnown?: boolean },
): Array<SessionSearchResult & EnhancementSearchResultFields> {
  return results.map((item) => {
    const { session } = item;
    const base = { ...item, isArchived: false, searchProjectKey: undefined, searchProjectTitle: undefined, isFirstArchived: false, archivedSearchCount: undefined };
    if (options.archivedIds.has(session.id)) return { ...base, isArchived: true, searchGroup: "archived" };
    if (options.archiveKnown === false) return { ...base, searchGroup: "unknown" };
    if (!options.foldingEnabled || !options.currentProjectKey) return { ...base, searchGroup: "current" };
    const key = options.engine === "codex" ? codexWorkspaceKeyOf(session) : workspaceKeyOf(session);
    if (!key) return { ...base, searchGroup: "unknown" };
    if (key === options.currentProjectKey) return { ...base, searchGroup: "current" };
    return { ...base, searchGroup: "other", searchProjectKey: key, searchProjectTitle: session.projectRoot || session.cwd || "其他项目" };
  });
}
