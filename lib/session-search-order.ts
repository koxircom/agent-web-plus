import type { SessionInfo } from "./types";
import { classifySessionId } from "./codex-connection-session-id.ts";

function searchSourceKey(id: string): string | null {
  const source = classifySessionId(id);
  if (source.kind === "pi") return "pi";
  if (source.kind === "codex") return `codex:${source.connectionId}`;
  return null;
}

function addCatalogSessionPath<TSession extends { id: string; path?: string }>(
  session: TSession,
  pathsBySource: Map<string, Set<string>>,
): void {
  const source = searchSourceKey(session.id);
  const path = session.path;
  if (source === null || typeof path !== "string" || path.trim().length === 0) return;

  let paths = pathsBySource.get(source);
  if (!paths) pathsBySource.set(source, paths = new Set());
  paths.add(path);
}

function hasConflictingSessionPath<TSession extends { id: string; path?: string }>(
  session: TSession,
  pathsBySource: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const source = searchSourceKey(session.id);
  const path = session.path;
  if (source === null || typeof path !== "string" || path.trim().length === 0) return false;
  // A file path is only comparable inside the same engine/connection scope.
  // Project roots and cwd are intentionally not identity keys: worktrees can share them.
  return pathsBySource.get(source)?.has(path) ?? false;
}

export function reconcileSessionSearchResults<T extends {
  session: Pick<SessionInfo, "id" | "modified"> & Partial<Pick<SessionInfo, "path">>;
  searchTimestamp?: number | null;
}>(
  results: readonly T[],
  catalog: ReadonlyMap<string, T["session"]>,
  options: { preferCatalogIfNotOlder?: boolean } = {},
): T[] {
  // The catalog can contain thousands of rows. Index exact paths by identity
  // source once so stale-result checks stay linear in catalog + result size.
  const catalogPathsBySource = new Map<string, Set<string>>();
  for (const session of catalog.values()) addCatalogSessionPath(session, catalogPathsBySource);

  return results.flatMap((item, index) => {
    const catalogSession = catalog.get(item.session.id);
    if (!catalogSession && hasConflictingSessionPath(item.session, catalogPathsBySource)) return [];
    const resultModified = Date.parse(item.session.modified);
    const catalogModified = catalogSession ? Date.parse(catalogSession.modified) : Number.NaN;
    const catalogNotOlder = options.preferCatalogIfNotOlder === true
      && Number.isFinite(resultModified) && Number.isFinite(catalogModified)
      && catalogModified >= resultModified;
    // The UI may prefer an equally/newer catalog row, but a demonstrably newer
    // search row stays authoritative. The default continues to trust search.
    const session = catalogSession
      ? (catalogNotOlder ? { ...item.session, ...catalogSession } : { ...catalogSession, ...item.session }) as T["session"]
      : item.session;
    const timestamp = item.searchTimestamp === undefined ? Date.parse(session.modified) : item.searchTimestamp;
    return [{ item: { ...item, session } as T, index, timestamp: Number.isFinite(timestamp) ? timestamp : null }];
  }).sort((a, b) => {
    if (a.timestamp === null) return b.timestamp === null ? a.index - b.index : 1;
    if (b.timestamp === null) return -1;
    return b.timestamp - a.timestamp || a.index - b.index;
  }).map(({ item }) => item);
}
