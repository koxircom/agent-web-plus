import { enrichAcpUsageWithCost } from "./acp-history-usage";
import { readAllAcpSessionJournals } from "./acp-session-journal";

export interface AcpUsageBucket {
  sessions: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface AcpUsageSnapshot {
  engine: "acp";
  status: {
    status: "ready";
    updatedAt: string;
  };
  totals: AcpUsageBucket;
  byModel: Record<string, AcpUsageBucket>;
  byDay: Record<string, AcpUsageBucket>;
}

function emptyBucket(): AcpUsageBucket {
  return {
    sessions: 0,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
}

export async function readAcpUsageSnapshot(): Promise<AcpUsageSnapshot> {
  const journals = await readAllAcpSessionJournals().catch(() => new Map());
  const totals = emptyBucket();
  const byModel: Record<string, AcpUsageBucket> = {};
  const byDay: Record<string, AcpUsageBucket> = {};
  const modelSessions = new Map<string, Set<string>>();
  const daySessions = new Map<string, Set<string>>();

  for (const journal of journals.values()) {
    let countedSession = false;
    for (const metric of journal.turnMetrics) {
      if (metric.inherited) continue;
      countedSession = true;
      const u = metric.usage;
      const input = u?.input ?? 0;
      const output = u?.output ?? 0;
      const cacheRead = u?.cacheRead ?? 0;
      const cacheWrite = u?.cacheWrite ?? 0;
      const total = input + output + cacheRead + cacheWrite;
      const modelKey = metric.modelId || journal.modelId || "unknown";
      const cost = u ? (enrichAcpUsageWithCost(u, modelKey).cost?.total ?? 0) : 0;
      const rawDate = new Date(metric.completedAt || metric.startedAt || journal.updatedAt);
      const dayKey = Number.isFinite(rawDate.getTime())
        ? rawDate.toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10);

      totals.turns += 1;
      totals.inputTokens += input;
      totals.outputTokens += output;
      totals.cacheReadTokens += cacheRead;
      totals.cacheWriteTokens += cacheWrite;
      totals.totalTokens += total;
      totals.costUsd += cost;

      const mBucket = (byModel[modelKey] ??= emptyBucket());
      mBucket.turns += 1;
      mBucket.inputTokens += input;
      mBucket.outputTokens += output;
      mBucket.cacheReadTokens += cacheRead;
      mBucket.cacheWriteTokens += cacheWrite;
      mBucket.totalTokens += total;
      mBucket.costUsd += cost;
      const mSet = modelSessions.get(modelKey) ?? new Set<string>();
      mSet.add(journal.rawSessionId);
      modelSessions.set(modelKey, mSet);

      const dBucket = (byDay[dayKey] ??= emptyBucket());
      dBucket.turns += 1;
      dBucket.inputTokens += input;
      dBucket.outputTokens += output;
      dBucket.cacheReadTokens += cacheRead;
      dBucket.cacheWriteTokens += cacheWrite;
      dBucket.totalTokens += total;
      dBucket.costUsd += cost;
      const dSet = daySessions.get(dayKey) ?? new Set<string>();
      dSet.add(journal.rawSessionId);
      daySessions.set(dayKey, dSet);
    }
    if (countedSession) {
      totals.sessions += 1;
    }
  }

  for (const [k, s] of modelSessions.entries()) {
    byModel[k]!.sessions = s.size;
  }
  for (const [k, s] of daySessions.entries()) {
    byDay[k]!.sessions = s.size;
  }

  return {
    engine: "acp",
    status: {
      status: "ready",
      updatedAt: new Date().toISOString(),
    },
    totals,
    byModel,
    byDay,
  };
}
