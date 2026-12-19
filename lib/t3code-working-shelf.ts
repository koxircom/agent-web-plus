/**
 * Faithfully adapted from `pingdotgg/t3code` (`main`):
 *   - `packages/client-runtime/src/state/threadInbox.ts`:
 *       `isThreadWorking`, `WORKING_EXIT_GRACE_MS`, `createInboxReturnTracker`,
 *       `sortWorkingThreadsBySend`
 *   - `packages/client-runtime/src/state/threadList.ts`:
 *       `partitionThreadList`, `deriveThreadListShelves`
 *   - `apps/web/src/components/Sidebar.tsx`:
 *       `WORKING_SHELF_EXPANDED_KEY` (collapsed by default, persisted per device)
 *
 * Keeps unpinned, ungrouped, actively running session families in a collapsible
 * `Working` shelf below `Recents` (`mt-auto`), returning them to the top of
 * `Recents` after a 2s exit grace window (or immediately if waiting for user input).
 */

export const WORKING_SHELF_EXPANDED_KEY = "awp:sidebar:working-expanded";
export const WORKING_EXIT_GRACE_MS = 2_000;

export interface WorkingShelfWaitingInfo {
  status: "waiting" | "handoff";
  ownerNode: string;
  ownerTitle: string;
  addon: string;
}

export interface WorkingShelfFamilyLike {
  root: {
    id: string;
    modified?: string;
    pinned?: boolean;
  };
  subagents: Array<{ id: string }>;
  allWorkgroupChildren: Array<{
    root: { id: string };
    subagents: Array<{ id: string }>;
  }>;
  hasWorkgroupChildren?: boolean;
  latestModified: string;
}

export type WorkingShelfSection = "pinned" | "active" | "working";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function getBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadWorkingShelfExpanded(storage: StorageLike | null = getBrowserStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(WORKING_SHELF_EXPANDED_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveWorkingShelfExpanded(
  expanded: boolean,
  storage: StorageLike | null = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(WORKING_SHELF_EXPANDED_KEY, expanded ? "true" : "false");
  } catch {
    // best-effort
  }
}

function memberSessionIds(family: WorkingShelfFamilyLike): string[] {
  const ids = [family.root.id];
  for (const sub of family.subagents) ids.push(sub.id);
  for (const child of family.allWorkgroupChildren) {
    ids.push(child.root.id);
    for (const sub of child.subagents) ids.push(sub.id);
  }
  return ids;
}

function familyTimestampMs(family: WorkingShelfFamilyLike): number {
  const ms = Date.parse(family.latestModified || family.root.modified || "");
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Port of T3 Code's `isThreadWorking`:
 * Returns `false` if any member is waiting for user input/handoff (so actionable
 * threads immediately leave `Working` and surface in `Recents` / `Active`).
 */
export function isFamilyWorking(
  family: WorkingShelfFamilyLike,
  runningSessionIds: ReadonlySet<string>,
  waitingSessions: Readonly<Record<string, WorkingShelfWaitingInfo>>,
): boolean {
  const ids = memberSessionIds(family);
  if (ids.some((id) => Boolean(waitingSessions[id]))) return false;
  return ids.some((id) => runningSessionIds.has(id));
}

/**
 * Port of T3 Code's `sortWorkingThreadsBySend`: newest activity first,
 * deterministic tie-break by root session ID.
 */
export function sortWorkingFamiliesBySend<T extends WorkingShelfFamilyLike>(families: readonly T[]): T[] {
  return [...families].sort((left, right) => {
    const diff = familyTimestampMs(right) - familyTimestampMs(left);
    if (diff !== 0) return diff;
    return left.root.id.localeCompare(right.root.id);
  });
}

interface TrackState {
  working: boolean;
  pendingDeadline: number | null;
  epoch: number;
}

/**
 * Simplified module-scope port of T3 Code's `createInboxReturnTracker()`:
 * Applies `WORKING_EXIT_GRACE_MS` (2s) before removing a finished family from
 * `Working`, and records its `returnedAt` timestamp so it surfaces at the top
 * of `Recents` / `Active`.
 */
export function createWorkingReturnTracker() {
  const states = new Map<string, TrackState>();
  const returns = new Map<string, number>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let version = 0;
  let epoch = 0;

  const schedule = (nextDeadline: number) => {
    if (nextDeadline === Infinity) {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      return;
    }
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      const at = Date.now();
      let changed = false;
      let upcoming = Infinity;
      for (const [key, state] of states) {
        if (state.pendingDeadline !== null && state.pendingDeadline <= at) {
          state.working = false;
          state.pendingDeadline = null;
          returns.set(key, at);
          changed = true;
        } else if (state.pendingDeadline !== null && state.pendingDeadline < upcoming) {
          upcoming = state.pendingDeadline;
        }
      }
      timer = undefined;
      if (upcoming !== Infinity) schedule(upcoming);
      if (changed) {
        version += 1;
        for (const listener of listeners) listener();
      }
    }, Math.max(0, nextDeadline - Date.now()));
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => version,
    observe<T extends WorkingShelfFamilyLike>(
      families: readonly T[] | null,
      runningSessionIds: ReadonlySet<string>,
      waitingSessions: Readonly<Record<string, WorkingShelfWaitingInfo>>,
    ): {
      isWorking: (family: T) => boolean;
      returnedAt: (family: T) => number | undefined;
    } {
      if (families === null) {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        states.clear();
        returns.clear();
        return {
          isWorking: (family) => isFamilyWorking(family, runningSessionIds, waitingSessions),
          returnedAt: () => undefined,
        };
      }

      epoch += 1;
      const currentEpoch = epoch;
      const at = Date.now();
      let nextDeadline = Infinity;
      const workingMap = new Map<string, boolean>();

      for (const family of families) {
        const key = family.root.id;
        const previous = states.get(key);
        const actual = isFamilyWorking(family, runningSessionIds, waitingSessions);
        const actionable = memberSessionIds(family).some((id) => Boolean(waitingSessions[id]));
        const pinned = family.root.pinned === true;

        let pendingDeadline: number | null = null;
        if (!actual && previous?.working && !actionable && !pinned) {
          pendingDeadline = previous.pendingDeadline ?? at + WORKING_EXIT_GRACE_MS;
        }
        const working = actual || (pendingDeadline !== null && pendingDeadline > at);
        if (previous?.working && !working) {
          returns.set(key, at);
        }
        if (pendingDeadline !== null && pendingDeadline < nextDeadline) {
          nextDeadline = pendingDeadline;
        }

        states.set(key, {
          working,
          pendingDeadline: working ? pendingDeadline : null,
          epoch: currentEpoch,
        });
        workingMap.set(key, working);
      }

      for (const [key, state] of states) {
        if (state.epoch !== currentEpoch) {
          states.delete(key);
          returns.delete(key);
        }
      }
      schedule(nextDeadline);

      return {
        isWorking: (family) => workingMap.get(family.root.id) ?? isFamilyWorking(family, runningSessionIds, waitingSessions),
        returnedAt: (family) => returns.get(family.root.id),
      };
    },
  };
}

export interface PartitionWorkingShelfInput<T extends WorkingShelfFamilyLike> {
  families: readonly T[];
  runningSessionIds: ReadonlySet<string>;
  waitingSessions: Readonly<Record<string, WorkingShelfWaitingInfo>>;
  workingShelfEnabled: boolean;
  isWorking?: (family: T) => boolean;
  returnedAt?: (family: T) => number | undefined;
  isPinned?: (family: T) => boolean;
}

export interface WorkingShelfPartition<T> {
  /** Families remaining in the main Pinned/Recents virtualized list. */
  mainFamilies: T[];
  /** Unpinned, ungrouped running families moved into the collapsible `Working` shelf. */
  workingFamilies: T[];
}

/**
 * Port of T3 Code's `partitionThreadList`:
 *   - Pinned families stay in `mainFamilies` (never enter `Working`).
 *   - Workgroup families stay in place (never enter `Working`).
 *   - Waiting/needs-input families stay in `mainFamilies` (never enter `Working`).
 *   - Remaining running families move into `workingFamilies`, sorted newest first.
 *   - Families that recently returned from `Working` float to the top of unpinned `Recents`.
 */
export function partitionWorkingShelf<T extends WorkingShelfFamilyLike>(
  input: PartitionWorkingShelfInput<T>,
): WorkingShelfPartition<T> {
  if (!input.workingShelfEnabled) {
    return { mainFamilies: [...input.families], workingFamilies: [] };
  }

  const checkWorking =
    input.isWorking ??
    ((family: T) => isFamilyWorking(family, input.runningSessionIds, input.waitingSessions));
  const checkPinned = input.isPinned ?? ((family: T) => family.root.pinned === true);

  const pinned: T[] = [];
  const active: T[] = [];
  const working: T[] = [];

  for (const family of input.families) {
    const pinnedFlag = checkPinned(family);
    const groupedFlag = Boolean(family.hasWorkgroupChildren) || family.allWorkgroupChildren.length > 0;
    const isWorkingNow = !pinnedFlag && !groupedFlag && checkWorking(family);
    if (pinnedFlag) {
      pinned.push(family);
    } else if (isWorkingNow) {
      working.push(family);
    } else {
      active.push(family);
    }
  }

  // Float recently returned families to the top of unpinned Recents, preserving
  // existing order among all other families (T3 Code `sortInboxThreadsByReturn`).
  if (input.returnedAt && active.length > 1) {
    const returned = input.returnedAt;
    const indexed = active.map((family, index) => ({
      family,
      index,
      returnTs: returned(family) ?? 0,
    }));
    indexed.sort((left, right) => {
      if (left.returnTs !== right.returnTs) return right.returnTs - left.returnTs;
      return left.index - right.index;
    });
    for (let i = 0; i < active.length; i += 1) {
      active[i] = indexed[i].family;
    }
  }

  return {
    mainFamilies: [...pinned, ...active],
    workingFamilies: sortWorkingFamiliesBySend(working),
  };
}

/**
 * Port of T3 Code's `deriveThreadListShelves` for the `Working` shelf:
 * When collapsed, keeps only the currently selected/open running family visible
 * so the user always sees where they are.
 */
export function deriveWorkingShelfRows<T extends WorkingShelfFamilyLike>(input: {
  workingFamilies: readonly T[];
  workingShelfExpanded: boolean;
  selectedSessionId: string | null;
}): T[] {
  if (input.workingShelfExpanded) return [...input.workingFamilies];
  if (!input.selectedSessionId) return [];
  const selected = input.workingFamilies.find((family) =>
    memberSessionIds(family).includes(input.selectedSessionId!),
  );
  return selected ? [selected] : [];
}
