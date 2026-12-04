function getBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
export type StorageLike = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

export type SidebarListMode = "projects" | "recent";
export type RecentSection = "today" | "yesterday" | "week" | "earlier";
export const RECENT_SECTIONS: readonly RecentSection[] = ["today", "yesterday", "week", "earlier"];

const LIST_MODE_STORAGE_KEY = "pi-web:sidebar-list-mode";
const RECENT_COLLAPSED_STORAGE_KEY = "pi-web:sidebar-recent-collapsed";

export function startOfLocalDay(now: number = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function recentSectionFor(timestampMs: number, todayStartMs: number): RecentSection {
  if (!Number.isFinite(timestampMs) || timestampMs >= todayStartMs) return "today";
  const dayMs = 86_400_000;
  if (timestampMs >= todayStartMs - dayMs) return "yesterday";
  if (timestampMs >= todayStartMs - 7 * dayMs) return "week";
  return "earlier";
}

/**
 * Freeze running sessions at the timestamp when they were first seen running,
 * so live token updates never reorder active rows under the user's cursor (#1822).
 */
export function noteRunStarts<T extends { root: { id: string }; latestModified: string }>(
  starts: Map<string, number>,
  families: readonly T[],
  runningIds: ReadonlySet<string>,
  now: number = Date.now(),
): void {
  const stillRunning = new Set<string>();
  for (const family of families) {
    if (!runningIds.has(family.root.id)) continue;
    stillRunning.add(family.root.id);
    if (!starts.has(family.root.id)) {
      const parsed = Date.parse(family.latestModified);
      starts.set(family.root.id, Number.isFinite(parsed) ? Math.max(parsed, now) : now);
    }
  }
  for (const id of [...starts.keys()]) {
    if (!stillRunning.has(id)) starts.delete(id);
  }
}

export function sortAndGroupRecentFamilies<T extends { root: { id: string; modified: string }; latestModified: string }>(
  families: readonly T[],
  runningStarts: ReadonlyMap<string, number>,
  todayStartMs: number = startOfLocalDay(),
): Array<{ section: RecentSection; families: T[] }> {
  const sortTs = (f: T): number => {
    const pinnedRun = runningStarts.get(f.root.id);
    if (pinnedRun !== undefined) return pinnedRun;
    const ms = Date.parse(f.latestModified || f.root.modified);
    return Number.isFinite(ms) ? ms : 0;
  };
  const ordered = [...families].sort((a, b) => sortTs(b) - sortTs(a));
  const buckets = new Map<RecentSection, T[]>();
  for (const section of RECENT_SECTIONS) buckets.set(section, []);
  for (const family of ordered) {
    const ts = sortTs(family);
    const sec = runningStarts.has(family.root.id) ? "today" : recentSectionFor(ts, todayStartMs);
    buckets.get(sec)!.push(family);
  }
  return RECENT_SECTIONS
    .map((section) => ({ section, families: buckets.get(section)! }))
    .filter((entry) => entry.families.length > 0);
}

export function loadListMode(storage: StorageLike | null = getBrowserStorage()): SidebarListMode {
  if (!storage) return "projects";
  try {
    return storage.getItem(LIST_MODE_STORAGE_KEY) === "recent" ? "recent" : "projects";
  } catch {
    return "projects";
  }
}

export function saveListMode(mode: SidebarListMode, storage: StorageLike | null = getBrowserStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(LIST_MODE_STORAGE_KEY, mode);
  } catch {
    // best-effort
  }
}

export function loadRecentCollapsed(storage: StorageLike | null = getBrowserStorage()): RecentSection[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_COLLAPSED_STORAGE_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return RECENT_SECTIONS.filter((sec) => parsed.includes(sec));
  } catch {
    return [];
  }
}

export function saveRecentCollapsed(sections: readonly RecentSection[], storage: StorageLike | null = getBrowserStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(RECENT_COLLAPSED_STORAGE_KEY, JSON.stringify(RECENT_SECTIONS.filter((sec) => sections.includes(sec))));
  } catch {
    // best-effort
  }
}
