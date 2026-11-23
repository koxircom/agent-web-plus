import type { SessionInfo } from "./types";

export function reconcileSessionSearchResults<T extends {
  session: Pick<SessionInfo, "id" | "modified">;
  searchTimestamp?: number | null;
}>(results: readonly T[], catalog: ReadonlyMap<string, T["session"]>): T[] {
  return results.map((item, index) => {
    const catalogSession = catalog.get(item.session.id);
    // A search response is newer evidence than the sidebar catalog. Keep its
    // timestamp and fields while retaining catalog-only metadata as a fallback.
    const session = catalogSession ? { ...catalogSession, ...item.session } as T["session"] : item.session;
    const timestamp = item.searchTimestamp === undefined ? Date.parse(session.modified) : item.searchTimestamp;
    return { item: { ...item, session } as T, index, timestamp: Number.isFinite(timestamp) ? timestamp : null };
  }).sort((a, b) => {
    if (a.timestamp === null) return b.timestamp === null ? a.index - b.index : 1;
    if (b.timestamp === null) return -1;
    return b.timestamp - a.timestamp || a.index - b.index;
  }).map(({ item }) => item);
}
