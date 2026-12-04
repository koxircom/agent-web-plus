import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolveSessionPath } from "./session-reader";
import { getDurableWorkerClient, type DurableWorkerClient } from "./durable-worker-client.ts";
import { summarizeDurableEntriesUsage } from "./swarm-durable-tools-core.mjs";
import type { SwarmAggregatedUsage, SwarmBoard, SwarmWorkerUsageSummary } from "./swarm-types.ts";

export async function collectWorkerSessionUsageImpl(
  sessionId: string,
  getDurableClient?: () => DurableWorkerClient,
): Promise<SwarmWorkerUsageSummary | null> {
  try {
    const filePath = await resolveSessionPath(sessionId);
    if (!filePath || !existsSync(filePath)) {
      if (sessionId.startsWith("swarm:")) {
        try {
          const client = (getDurableClient ?? (() => getDurableWorkerClient()))();
          const state = await client.getConversationState(sessionId, 0);
          if (state?.ok) {
            return summarizeDurableEntriesUsage(state.entries);
          }
        } catch {}
      }
      return null;
    }
    const raw = await readFile(filePath, "utf8");
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let totalTokens = 0;
    let costSum = 0;
    let hasCost = false;
    let steps = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line || !line.includes('"usage"')) continue;
      try {
        const entry = JSON.parse(line) as {
          type?: string;
          message?: { role?: string; usage?: Record<string, unknown> };
        };
        const msg = entry.message;
        if (!msg || msg.role !== "assistant" || !msg.usage || typeof msg.usage !== "object") continue;
        const u = msg.usage;
        const uIn = typeof u.input === "number" && Number.isFinite(u.input) ? u.input : 0;
        const uOut = typeof u.output === "number" && Number.isFinite(u.output) ? u.output : 0;
        const uCr = typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) ? u.cacheRead : 0;
        const uCw = typeof u.cacheWrite === "number" && Number.isFinite(u.cacheWrite) ? u.cacheWrite : 0;
        const uTot = typeof u.totalTokens === "number" && Number.isFinite(u.totalTokens)
          ? u.totalTokens
          : uIn + uOut + uCr + uCw;
        input += uIn;
        output += uOut;
        cacheRead += uCr;
        cacheWrite += uCw;
        totalTokens += uTot;
        steps += 1;
        const cObj = u.cost && typeof u.cost === "object" ? (u.cost as { total?: unknown }) : null;
        if (cObj && typeof cObj.total === "number" && Number.isFinite(cObj.total) && cObj.total >= 0) {
          costSum += cObj.total;
          hasCost = true;
        }
      } catch {
        // skip malformed line
      }
    }
    if (steps === 0 && totalTokens === 0) return null;
    return {
      input,
      output,
      cacheRead,
      cacheWrite,
      totalTokens: totalTokens || input + output + cacheRead + cacheWrite,
      cost: hasCost ? costSum : null,
      steps,
    };
  } catch {
    return null;
  }
}

export async function collectSwarmUsageSummaryImpl(
  board: SwarmBoard,
  getDurableClient?: () => DurableWorkerClient,
): Promise<SwarmAggregatedUsage> {
  const byWorker: Record<string, SwarmWorkerUsageSummary> = {};
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalTokens = 0;
  let totalCost = 0;
  let hasAllOrAnyCost = false;
  let workerCountWithUsage = 0;

  await Promise.all(
    board.workers.map(async (worker) => {
      let usage = worker.usage ?? null;
      const sid = worker.subagentSessionId || worker.durableSessionId;
      if (!usage && sid) {
        usage = await collectWorkerSessionUsageImpl(sid, getDurableClient);
      }
      if (!usage || usage.totalTokens <= 0) return;
      byWorker[worker.id] = usage;
      workerCountWithUsage += 1;
      totalInput += usage.input;
      totalOutput += usage.output;
      totalCacheRead += usage.cacheRead;
      totalCacheWrite += usage.cacheWrite;
      totalTokens += usage.totalTokens;
      if (typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) {
        totalCost += usage.cost;
        hasAllOrAnyCost = true;
      }
    }),
  );

  return {
    totalInput,
    totalOutput,
    totalCacheRead,
    totalCacheWrite,
    totalTokens,
    totalCost: hasAllOrAnyCost ? totalCost : null,
    workerCountWithUsage,
    byWorker,
  };
}
