import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { formatPostCompactionContextReason, formatPostCompactionEstimateNote } from "@/lib/post-compaction-context";
import { mergeSessionStats, type PricingRateResolver } from "@/lib/session-stats";
import { bumpSessionEpoch, isSessionMemoryCacheEnabled, viewMatchesBaseline } from "@/lib/session-sync-client";
import { clearSessionViewCache, getSessionViewSnapshot, getSessionWireBaseline, setSessionViewSnapshot } from "@/lib/session-view-cache";
import type { AgentMessage } from "@/lib/types";
import type { QueuedMessages, SessionData } from "./session-types-and-utils";

export function computeSessionStats(params: {
  sessionId: string;
  sessionName?: string;
  executionEngine: "pi" | "codex" | "acp";
  data: SessionData | null;
  messages: AgentMessage[];
  sessionStatsOverride: SessionStatsInfo | null;
  contextUsage: ContextUsage | null;
  contextUsageUnavailable: { sessionId: string; engine: "pi" | "codex" | "acp"; reason: string } | null;
  resolveRate?: PricingRateResolver;
}): SessionStatsInfo | null {
  const {
    sessionId,
    sessionName,
    executionEngine,
    data,
    messages,
    sessionStatsOverride,
    contextUsage,
    contextUsageUnavailable,
    resolveRate,
  } = params;
  const contextUsageUnavailableReason = contextUsageUnavailable?.sessionId === sessionId
    && contextUsageUnavailable.engine === executionEngine
    ? contextUsageUnavailable.reason : undefined;
  const effectiveContextUsage = contextUsage ?? data?.usage?.contextUsage ?? null;
  const fileStats = data?.stats;
  const stats = mergeSessionStats(fileStats, data?.context.messages ?? [], messages, { resolveRate });
  const dataUsageTokens = data?.usage?.tokens && data.usage.tokens.total > 0 ? data.usage.tokens : null;
  const effectiveTokens = dataUsageTokens && dataUsageTokens.total >= stats.tokens.total
    ? dataUsageTokens
    : stats.tokens.total > 0
      ? stats.tokens
      : null;
  const usageStats = data?.usage
    ? effectiveTokens
      ? {
          tokens: effectiveTokens,
          tokenUsageAvailable: true,
          messageCountsScope: "loaded" as const,
        }
      : {
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          tokenUsageAvailable: data.usage.tokens !== null,
          messageCountsScope: "loaded" as const,
        }
    : {};
  const resolveContextUnavailableReason = (hasLoadedTokens: boolean): string | undefined => {
    if (effectiveContextUsage?.tokens != null) {
      if (effectiveContextUsage.postCompaction && effectiveContextUsage.isEstimate) {
        return formatPostCompactionEstimateNote(effectiveContextUsage.compactedFromTokens);
      }
      return undefined;
    }
    if (effectiveContextUsage?.postCompaction) return formatPostCompactionContextReason(effectiveContextUsage.compactedFromTokens);
    if (contextUsageUnavailableReason) return contextUsageUnavailableReason;
    if (!hasLoadedTokens || executionEngine === "codex") return undefined;
    return executionEngine === "acp"
      ? "Antigravity 暂未提供实时上下文窗口占用。"
      : "当前会话未返回实时上下文占用；下一次模型调用后才能显示实时值。";
  };
  if (sessionStatsOverride) {
    const overrideTokens = sessionStatsOverride.tokenUsageAvailable !== false && sessionStatsOverride.tokens.total > 0
      ? sessionStatsOverride.tokens
      : null;
    const overrideUsageStats = data?.usage && !dataUsageTokens && overrideTokens
      ? {
          tokens: overrideTokens,
          tokenUsageAvailable: true,
          messageCountsScope: "loaded" as const,
        }
      : usageStats;
    const overrideHasTokens = Boolean(overrideTokens) || (Boolean(data?.usage) && data?.usage?.tokens !== null);
    return {
      ...sessionStatsOverride,
      ...overrideUsageStats,
      ...(sessionStatsOverride.cost <= 0 && stats.cost > 0 ? { cost: stats.cost } : {}),
      contextUsage: effectiveContextUsage ?? undefined,
      contextUsageUnavailableReason: resolveContextUnavailableReason(overrideHasTokens),
      totalActiveMs: data?.totalActiveMs,
      ...(effectiveContextUsage ? { contextUsage: effectiveContextUsage } : {}),
    };
  }
  if (stats.tokens.total === 0 && messages.length === 0 && !fileStats && !data?.usage) return null;
  const hasLoadedTokens = Boolean(effectiveTokens) || (data?.usage ? data.usage.tokens !== null : Boolean(fileStats));
  return {
    sessionFile: data?.filePath || undefined,
    sessionId,
    sessionName,
    ...stats,
    ...usageStats,
    totalActiveMs: data?.totalActiveMs,
    contextUsageUnavailableReason: resolveContextUnavailableReason(hasLoadedTokens),
    ...(effectiveContextUsage ? { contextUsage: effectiveContextUsage } : {}),
  } satisfies SessionStatsInfo;
}

export function persistResidentSessionView(params: {
  sessionIdRef: MutableRefObject<string | null>;
  dataRef: MutableRefObject<SessionData | null>;
  agentRunningRef: MutableRefObject<boolean>;
  messagesRef: MutableRefObject<AgentMessage[]>;
  entryIdsRef: MutableRefObject<string[]>;
  queuedMessagesRef: MutableRefObject<QueuedMessages>;
  activeLeafIdRef: MutableRefObject<string | null>;
  historyCursorRef: MutableRefObject<string | null>;
  hasEarlierMessagesRef: MutableRefObject<boolean>;
}) {
  const {
    sessionIdRef,
    dataRef,
    agentRunningRef,
    messagesRef,
    entryIdsRef,
    queuedMessagesRef,
    activeLeafIdRef,
    historyCursorRef,
    hasEarlierMessagesRef,
  } = params;
  const sid = sessionIdRef.current;
  const currentData = dataRef.current;
  const syncEnabled = isSessionMemoryCacheEnabled();
  if (
    syncEnabled
    && !agentRunningRef.current
    && sid
    && currentData
    && currentData.sessionId === sid
    && currentData.snapshotRevision
    && messagesRef.current.length === entryIdsRef.current.length
  ) {
    const existing = getSessionViewSnapshot(sid, false);
    const entryIds = entryIdsRef.current;
    if (existing?.messages === messagesRef.current && existing.entryIds === entryIds) return;
    const wire = getSessionWireBaseline(sid, false);
    const coverable = Boolean(wire && viewMatchesBaseline(wire, messagesRef.current, entryIds));
    if (coverable) {
      setSessionViewSnapshot({
        sessionId: sid,
        revision: currentData.snapshotRevision,
        queuePreview: queuedMessagesRef.current,
        messages: messagesRef.current,
        entryIds: entryIdsRef.current,
        leafId: activeLeafIdRef.current,
        oldestEntryId: historyCursorRef.current,
        hasMore: hasEarlierMessagesRef.current,
        summaryTree: currentData.tree,
        thinkingLevel: currentData.context.thinkingLevel,
        model: currentData.context.model,
        stats: currentData.stats,
        navigationTotalTurns: currentData.navigationTotalTurns,
        totalActiveMs: currentData.totalActiveMs,
        loadedEntryIds: entryIdsRef.current,
      });
    }
  }
}

export function useSessionCacheInvalidation(params: {
  sessionIdRef: MutableRefObject<string | null>;
  dataRef: MutableRefObject<SessionData | null>;
  messagesRef: MutableRefObject<AgentMessage[]>;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>;
}) {
  const { sessionIdRef, dataRef, messagesRef, loadSession } = params;
  useEffect(() => {
    let cacheEnabled = isSessionMemoryCacheEnabled();
    const invalidate = (event: Event) => {
      if (event instanceof StorageEvent) {
        if (event.key !== null && event.key !== "pi-enh-settings-v1" && event.key !== "pi-enh-plugin-session-memory-cache") return;
        const nextEnabled = isSessionMemoryCacheEnabled(window.localStorage);
        if (nextEnabled === cacheEnabled) return;
        cacheEnabled = nextEnabled;
      } else {
        cacheEnabled = isSessionMemoryCacheEnabled();
      }
      clearSessionViewCache();
      const sid = sessionIdRef.current;
      if (sid) {
        bumpSessionEpoch(sid);
        if (dataRef.current) dataRef.current = { ...dataRef.current, snapshotRevision: null };
        void loadSession(sid, messagesRef.current.length === 0, true);
      }
    };
    window.addEventListener("pi:session-cache-change", invalidate);
    window.addEventListener("storage", invalidate);
    return () => {
      window.removeEventListener("pi:session-cache-change", invalidate);
      window.removeEventListener("storage", invalidate);
    };
  }, [dataRef, loadSession, messagesRef, sessionIdRef]);
}
