import { createHash } from "node:crypto";
export class ScopedUsageError extends Error {
  constructor(message: string, public readonly status = 503) { super(message); }
}
export function parseCodexUsageScope(url: string): string | null {
  const query = new URL(url).searchParams;
  if (!query.has("engine") && !query.has("connectionId")) return null;
  if (query.getAll("engine").length !== 1 || query.getAll("connectionId").length !== 1 || query.get("engine") !== "codex") {
    throw new ScopedUsageError("请明确指定唯一 Codex 连接", 400);
  }
  const id = query.get("connectionId")!;
  if (!/^cc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new ScopedUsageError("Codex 连接标识格式不正确", 400);
  return id;
}
type Core = { validate: (ledger: any) => unknown; aggregate: (ledger: any) => Record<string, unknown> };
type Dependencies = Core & { read: (path: string, options: {connectionId: string; timeout: number; signal?: AbortSignal}) => Promise<any> };
/** Stateless by design: a scoped response never consumes/defaults to the shared worker cache. */
export function createScopedCodexUsageReader(deps: Dependencies) {
  return async (connectionId: string, refresh = false, signal?: AbortSignal) => {
    // Validate again for callers other than the HTTP route.
    parseCodexUsageScope("http://local/?engine=codex&connectionId=" + encodeURIComponent(connectionId));
    const upstream = await deps.read("/api/usage/ledger" + (refresh ? "?refresh=1" : ""), {connectionId, timeout: 10000, signal});
    if (!upstream || upstream.version !== 2 || !Array.isArray(upstream.buckets) || upstream.error || upstream.loading || upstream.sources?.codex?.complete !== true) {
      throw new ScopedUsageError("指定 Codex 连接用量暂未完整核验，请稍后重试");
    }
    if (upstream.buckets.some((b: any) => b.engine !== "codex" || typeof b.sessionId !== "string" || !b.sessionId.startsWith("codex:"))) {
      throw new ScopedUsageError("指定连接返回了不匹配的用量范围");
    }
    const ledger = structuredClone(upstream);
    deps.validate(ledger);
    ledger.scope = {engine: "codex", connectionId};
    ledger.snapshotId = createHash("sha256").update(JSON.stringify([connectionId, upstream.snapshotId, upstream.buckets])).digest("hex").slice(0, 24);
    const totals = deps.aggregate(ledger);
    const fields = ["inputTokens","outputTokens","cacheReadTokens","cacheWriteTokens","totalTokens","messageCount","calls","records","costNano","unpricedTokens","missingUsage"];
    ledger.totals = Object.fromEntries(fields.map(key => [key,totals[key]]));
    ledger.engineStatus = {codex:{status:"ready"}};
    deps.validate(ledger);
    return ledger;
  };
}
export async function readScopedCodexUsage(_connectionId: string, _refresh = false, _signal?: AbortSignal): Promise<never> {
  throw new ScopedUsageError("Codex 统计已停用，请使用官方账号统计", 410);
}
