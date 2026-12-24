import {
  warmSessionSearchIndex,
  type SessionSearchIndexWarmResult,
} from "./session-search-index.ts";
import type { SessionInfo } from "./types";

const WARMUP_COOLDOWN_MS = 30_000;

export type SessionSearchIndexWarmupSource = "startup" | "route" | "search" | "manual";

export interface SessionSearchIndexWarmupOptions {
  /** When omitted the full listAllSessions() catalog is loaded before warming. */
  sessions?: readonly SessionInfo[];
  source?: SessionSearchIndexWarmupSource;
  /**
   * Remove index rows for paths missing from this catalog. Callers must only
   * enable this when `sessions` is the authoritative listAllSessions() catalog;
   * subset calls (search/route member views) must leave it false.
   */
  reconcile?: boolean;
  /** Bypass environment/test guards (used by explicit operational scripts/tests). */
  force?: boolean;
  listSessions?: () => Promise<readonly SessionInfo[]>;
  warm?: (
    sessions: readonly SessionInfo[],
    options?: { prune?: boolean },
  ) => Promise<SessionSearchIndexWarmResult>;
}

export interface SessionSearchIndexWarmupHandle {
  started: boolean;
  reason: string;
  completion: Promise<SessionSearchIndexWarmResult | null>;
}

let activeWarmup: Promise<SessionSearchIndexWarmResult | null> | null = null;
let lastCompletedAt = 0;
let lastCompletedFiles = 0;

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test"
    || Boolean(process.env.NODE_TEST_CONTEXT)
    || process.argv.includes("--test")
    || process.execArgv.some((arg) => arg === "--test" || arg.startsWith("--test="))
  );
}

function warmupGuard(options: SessionSearchIndexWarmupOptions): { allowed: boolean; reason: string } {
  if (options.force) return { allowed: true, reason: "forced" };
  if (
    process.env.PI_WEB_SESSION_SEARCH_INDEX_WARMUP_DISABLED === "1"
    || process.env.PI_WEB_SESSION_SEARCH_INDEX_DISABLED === "1"
  ) {
    return { allowed: false, reason: "disabled_by_env" };
  }
  if (isTestRuntime() && !process.env.PI_WEB_SESSION_SEARCH_INDEX_PATH?.trim()) {
    // Test runs must never write the default production index path.
    return { allowed: false, reason: "test_environment" };
  }
  const source = options.source ?? "manual";
  if (
    source !== "manual"
    && lastCompletedAt > 0
    && lastCompletedFiles > 0
    && Date.now() - lastCompletedAt < WARMUP_COOLDOWN_MS
  ) {
    return { allowed: false, reason: "recently_warmed" };
  }
  return { allowed: true, reason: "allowed" };
}

function logWarmupError(error: unknown): void {
  console.error(
    "[session-search-index-warmup] background warmup failed:",
    error instanceof Error ? error.message : String(error),
  );
}

/**
 * Starts background warming without blocking the caller. The returned promise
 * never rejects; failures are logged and resolve to null.
 */
export function startSessionSearchIndexWarmup(
  options: SessionSearchIndexWarmupOptions = {},
): SessionSearchIndexWarmupHandle {
  const guard = warmupGuard(options);
  if (!guard.allowed) {
    return { started: false, reason: guard.reason, completion: Promise.resolve(null) };
  }
  if (activeWarmup) {
    return { started: false, reason: "in_progress", completion: activeWarmup };
  }
  const explicitSessions = options.sessions;
  const run = async (): Promise<SessionSearchIndexWarmResult | null> => {
    try {
      let sessions: readonly SessionInfo[];
      let reconcile: boolean;
      if (explicitSessions) {
        sessions = explicitSessions;
        reconcile = options.reconcile ?? false;
      } else {
        if (!options.listSessions) {
          throw new Error("session search index warmup requires sessions or listSessions");
        }
        sessions = await options.listSessions();
        reconcile = options.reconcile ?? true;
      }
      const warm = options.warm ?? warmSessionSearchIndex;
      const result = await warm(sessions, { prune: reconcile });
      if (result.files > 0) {
        lastCompletedAt = Date.now();
        lastCompletedFiles = result.files;
      }
      return result;
    } catch (error) {
      logWarmupError(error);
      return null;
    }
  };
  let completion: Promise<SessionSearchIndexWarmResult | null>;
  completion = run()
    .catch((error) => {
      logWarmupError(error);
      return null;
    })
    .finally(() => {
      if (activeWarmup === completion) activeWarmup = null;
    });
  activeWarmup = completion;
  return { started: true, reason: "started", completion };
}

export function waitForActiveSessionSearchIndexWarmup(): Promise<SessionSearchIndexWarmResult | null> {
  return activeWarmup ?? Promise.resolve(null);
}

export function resetSessionSearchIndexWarmupStateForTests(): void {
  lastCompletedAt = 0;
  lastCompletedFiles = 0;
}
