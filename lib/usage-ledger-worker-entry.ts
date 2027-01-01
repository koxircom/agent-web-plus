import { parentPort } from "node:worker_threads";
import { getUsageLedger, refreshUsageLedger, type UsageLedger, type UsageLedgerMode } from "./usage-ledger-service";
import { readUsageByEngine } from "./usage-ledger-engines";
import { getUsagePricing, type UsagePricingSnapshot } from "./usage-pricing";
import { readAcpUsageSnapshot, type AcpUsageSnapshot } from "./execution-engines/acp-usage-ledger";

if (!parentPort) throw new Error("Usage ledger worker requires a parent port");
const port = parentPort;

const ENCODED_RESPONSE_TTL_MS = 5_000;
const ACP_SNAPSHOT_TTL_MS = 5_000;
const TIMELINE_RETENTION_DAYS = 3;

interface CachedEncodedSnapshot {
  sourceLedger: UsageLedger;
  mode: UsageLedgerMode;
  refreshStatus: "loading" | "error" | undefined;
  cutoffDay: string;
  expiresAt: number;
  bytes: Uint8Array<ArrayBuffer>;
}

let cachedEncoded: CachedEncodedSnapshot | null = null;
let cachedAcpSnapshot: { value: AcpUsageSnapshot | undefined; expiresAt: number } | null = null;
let getFlight: Promise<{ mode: UsageLedgerMode; bytes: Uint8Array<ArrayBuffer>; status: 200 | 503 }> | null = null;
let refreshFlight: Promise<{ mode: UsageLedgerMode; bytes: Uint8Array<ArrayBuffer>; status: 200 | 503 }> | null = null;

function beijingCutoffDay(nowMs: number): string {
  return new Date(nowMs - TIMELINE_RETENTION_DAYS * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Bucket-level `timeline` arrays are only consulted by `timeRange === "24h"`.
 * Trimming per-message timeline arrays on buckets older than 3 days reduces HTTP
 * payload size by ~90% (10.9 MB -> 1.1 MB / ~190 KB gzip) without mutating disk
 * ledgers or altering any 24h / daily / historical totals.
 */
function stripHistoricalBucketTimelines<T extends { buckets?: unknown[] }>(ledger: T, cutoffDay: string): T {
  if (!Array.isArray(ledger.buckets) || ledger.buckets.length === 0) return ledger;
  let strippedAny = false;
  const nextBuckets = ledger.buckets.map((rawBucket) => {
    if (!rawBucket || typeof rawBucket !== "object") return rawBucket;
    const b = rawBucket as Record<string, unknown>;
    if (
      Array.isArray(b.timeline) &&
      typeof b.day === "string" &&
      b.day !== "unknown" &&
      /^\d{4}-\d{2}-\d{2}$/.test(b.day) &&
      b.day < cutoffDay
    ) {
      strippedAny = true;
      const copy = { ...b };
      delete copy.timeline;
      return copy;
    }
    return rawBucket;
  });
  return strippedAny ? { ...ledger, buckets: nextBuckets } : ledger;
}

async function readCachedAcpUsage(): Promise<AcpUsageSnapshot | undefined> {
  const now = Date.now();
  if (cachedAcpSnapshot && cachedAcpSnapshot.expiresAt > now) {
    return cachedAcpSnapshot.value;
  }
  try {
    const value = await readAcpUsageSnapshot();
    cachedAcpSnapshot = { value, expiresAt: Date.now() + ACP_SNAPSHOT_TTL_MS };
    return value;
  } catch {
    console.warn("[usage-ledger] ACP usage snapshot unavailable");
    return cachedAcpSnapshot?.value;
  }
}

async function buildEncodedResponse(refresh: boolean): Promise<{
  mode: UsageLedgerMode;
  bytes: Uint8Array<ArrayBuffer>;
  status: 200 | 503;
}> {
  let mode: UsageLedgerMode = process.env.PI_USAGE_DATA_DIR?.trim() ? "legacy-central" : "native-local";
  try {
    const now = Date.now();
    const cutoffDay = beijingCutoffDay(now);

    if (!refresh) {
      const quickSource = await getUsageLedger();
      mode = quickSource.mode;
      if (
        cachedEncoded &&
        cachedEncoded.expiresAt > now &&
        cachedEncoded.sourceLedger === quickSource.ledger &&
        cachedEncoded.mode === quickSource.mode &&
        cachedEncoded.refreshStatus === quickSource.refreshStatus &&
        cachedEncoded.cutoffDay === cutoffDay
      ) {
        return { mode, bytes: cachedEncoded.bytes, status: 200 };
      }

      const slimSource = {
        ...quickSource,
        ledger: stripHistoricalBucketTimelines(quickSource.ledger, cutoffDay),
      };
      const [combined, pricing, acpUsage] = await Promise.all([
        readUsageByEngine(async () => slimSource, undefined, false),
        getUsagePricing().catch((): UsagePricingSnapshot | undefined => {
          console.warn("[usage-ledger] Pricing snapshot unavailable");
          return undefined;
        }),
        readCachedAcpUsage(),
      ]);
      mode = combined.mode;
      const existingEngineStatus = combined.ledger.engineStatus
        && typeof combined.ledger.engineStatus === "object"
        && !Array.isArray(combined.ledger.engineStatus)
        ? (combined.ledger.engineStatus as Record<string, unknown>)
        : {};
      const payload = {
        ...combined.ledger,
        ...(pricing ? { pricing } : {}),
        ...(acpUsage ? {
          acpUsage,
          engineStatus: {
            ...existingEngineStatus,
            acp: acpUsage.status,
          },
        } : {}),
      };
      const bytes = new TextEncoder().encode(JSON.stringify(payload)) as Uint8Array<ArrayBuffer>;
      cachedEncoded = {
        sourceLedger: quickSource.ledger,
        mode: quickSource.mode,
        refreshStatus: quickSource.refreshStatus,
        cutoffDay,
        expiresAt: Date.now() + ENCODED_RESPONSE_TTL_MS,
        bytes,
      };
      return { mode, bytes, status: 200 };
    }

    cachedEncoded = null;
    cachedAcpSnapshot = null;
    const freshSource = await refreshUsageLedger();
    mode = freshSource.mode;
    const slimFresh = {
      ...freshSource,
      ledger: stripHistoricalBucketTimelines(freshSource.ledger, cutoffDay),
    };
    const [combined, pricing, acpUsage] = await Promise.all([
      readUsageByEngine(async () => slimFresh, undefined, true),
      getUsagePricing().catch((): UsagePricingSnapshot | undefined => {
        console.warn("[usage-ledger] Pricing snapshot unavailable");
        return undefined;
      }),
      readCachedAcpUsage(),
    ]);
    mode = combined.mode;
    const existingEngineStatus = combined.ledger.engineStatus
      && typeof combined.ledger.engineStatus === "object"
      && !Array.isArray(combined.ledger.engineStatus)
      ? (combined.ledger.engineStatus as Record<string, unknown>)
      : {};
    const payload = {
      ...combined.ledger,
      ...(pricing ? { pricing } : {}),
      ...(acpUsage ? {
        acpUsage,
        engineStatus: {
          ...existingEngineStatus,
          acp: acpUsage.status,
        },
      } : {}),
    };
    const bytes = new TextEncoder().encode(JSON.stringify(payload)) as Uint8Array<ArrayBuffer>;
    cachedEncoded = {
      sourceLedger: freshSource.ledger,
      mode: freshSource.mode,
      refreshStatus: freshSource.refreshStatus,
      cutoffDay,
      expiresAt: Date.now() + ENCODED_RESPONSE_TTL_MS,
      bytes,
    };
    return { mode, bytes, status: 200 };
  } catch (error) {
    const markedMode = (error as { mode?: unknown } | null)?.mode;
    if (markedMode === "legacy-central" || markedMode === "native-local") mode = markedMode;
    console.warn("[usage-ledger] Snapshot computation failed:", error instanceof Error ? error.message : String(error));
    const bytes = new TextEncoder().encode(JSON.stringify({ error: "未能获取到有效的账本快照数据" })) as Uint8Array<ArrayBuffer>;
    return { mode, bytes, status: 503 };
  }
}

// Keep all large parsing, validation, aggregation and JSON encoding in this
// worker. GET and POST use independent singleflight promises so an in-flight
// full rescan never blocks instant cached GET reads.
port.on("message", (message: { id: number; refresh: boolean }) => {
  if (!message || !Number.isSafeInteger(message.id) || typeof message.refresh !== "boolean") return;
  const run = message.refresh
    ? (refreshFlight ??= buildEncodedResponse(true).finally(() => { refreshFlight = null; }))
    : (getFlight ??= buildEncodedResponse(false).finally(() => { getFlight = null; }));
  void run.then(({ mode, bytes, status }) => {
    const transferCopy = bytes.slice();
    port.postMessage({ id: message.id, mode, body: transferCopy, status }, [transferCopy.buffer]);
  });
});
