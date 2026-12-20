import { validateHistoryPageContext } from "./session-history-page-cache.ts";

/** Marks a page read whose final identity and scroll state belong to React. */
export const NATIVE_HISTORY_HEADER = "X-Pi-Native-History";

/** Filter only against committed IDs, without recording speculative responses. */
export function selectUnloadedHistoryPage<T extends { messages: unknown[]; entryIds: string[] }>(
  page: T, loadedIds: readonly string[], before: string,
): T {
  if (!validateHistoryPageContext(page, before)) throw new SyntaxError("Invalid history page context");
  const loaded = new Set(loadedIds);
  const indexes = page.entryIds.flatMap((id, index) => loaded.has(id) ? [] : [index]);
  return { ...page, messages: indexes.map((index) => page.messages[index]), entryIds: indexes.map((index) => page.entryIds[index]) } as T;
}
