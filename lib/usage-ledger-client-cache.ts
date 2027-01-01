import usageLedgerCore from "@/enhancements/usage-ledger-core";
import { isSettingsPluginEnabled } from "@/lib/settings-extensions";

export type UsageLedgerModeHint = "native-local" | "legacy-central";

export interface CachedUsageLedgerRecord<TLedger = Record<string, unknown>> {
  ledger: TLedger;
  mode: UsageLedgerModeHint | null;
  fetchedAt: number;
}

const LEDGER_CACHE_KEY = "pi-enh-usage-ledger-cache";
const MODE_CACHE_KEY = "pi-enh-usage-ledger-mode";
const TIMELINE_RETENTION_DAYS = 3;

export const USAGE_LEDGER_CLIENT_FRESH_MS = 15_000;
export const USAGE_LEDGER_SNAPSHOT_TIMEOUT_MS = 15_000;

type UsageWindow = Window & {
  __PI_ENH_USAGE_LEDGER__?: unknown;
  requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

let memoryRecord: CachedUsageLedgerRecord | null = null;
let inFlightFetch: Promise<CachedUsageLedgerRecord> | null = null;
let pendingPersistTimer: number | null = null;
let pendingPersistUsingIdle = false;
const listeners = new Set<(record: CachedUsageLedgerRecord) => void>();

function isUsageMode(value: unknown): value is UsageLedgerModeHint {
  return value === "native-local" || value === "legacy-central";
}

function isStructurallyUsableLedger(raw: unknown): raw is Record<string, unknown> & { version: 2; buckets: unknown[] } {
  return Boolean(
    raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      (raw as { version?: unknown }).version === 2 &&
      Array.isArray((raw as { buckets?: unknown }).buckets),
  );
}

export function validateAndNormalizeUsageLedger<TLedger extends object = Record<string, unknown>>(
  raw: unknown,
): TLedger {
  if (!isStructurallyUsableLedger(raw)) {
    throw new Error("账本快照格式或版本无效");
  }
  const ledger = raw as unknown as TLedger & {
    totals?: { costNano?: number; unpricedTokens?: number };
  };
  try {
    usageLedgerCore.validate(ledger);
  } catch (valErr) {
    const msg = valErr instanceof Error ? valErr.message : String(valErr);
    if (msg.includes("Snapshot mismatch: costNano") || msg.includes("Snapshot mismatch: unpricedTokens")) {
      const agg = usageLedgerCore.aggregate(ledger) as { costNano?: number; unpricedTokens?: number } | null;
      if (!agg || !ledger.totals) throw valErr;
      ledger.totals.costNano = agg.costNano;
      ledger.totals.unpricedTokens = agg.unpricedTokens;
      usageLedgerCore.validate(ledger);
    } else {
      throw valErr;
    }
  }
  return ledger;
}

function stripOldTimelinesForStorage(ledger: object): Record<string, unknown> {
  const ledgerObj = ledger as Record<string, unknown>;
  const buckets = (ledgerObj as { buckets?: unknown[] }).buckets;
  if (!Array.isArray(buckets) || buckets.length === 0) return ledgerObj;
  const cutoffDay = usageLedgerCore.day(Date.now() - TIMELINE_RETENTION_DAYS * 86_400_000);
  let changed = false;
  const slimmed = buckets.map((entry) => {
    if (!entry || typeof entry !== "object") return entry;
    const b = entry as Record<string, unknown>;
    if (
      Array.isArray(b.timeline) &&
      typeof b.day === "string" &&
      b.day !== "unknown" &&
      b.day < cutoffDay
    ) {
      changed = true;
      const copy = { ...b };
      delete copy.timeline;
      return copy;
    }
    return entry;
  });
  return changed ? { ...ledgerObj, buckets: slimmed } : ledgerObj;
}

function scheduleStoragePersist(ledger: object, mode: UsageLedgerModeHint | null): void {
  if (typeof window === "undefined") return;
  const win = window as UsageWindow;
  if (pendingPersistTimer !== null) {
    if (pendingPersistUsingIdle && typeof win.cancelIdleCallback === "function") {
      win.cancelIdleCallback(pendingPersistTimer);
    } else {
      window.clearTimeout(pendingPersistTimer);
    }
    pendingPersistTimer = null;
  }

  const flush = () => {
    pendingPersistTimer = null;
    const compact = stripOldTimelinesForStorage(ledger);
    let serialized: string | null = null;
    const storages: Storage[] = [];
    try { if (window.sessionStorage) storages.push(window.sessionStorage); } catch {}
    try { if (window.localStorage && !storages.includes(window.localStorage)) storages.push(window.localStorage); } catch {}

    for (const storage of storages) {
      try {
        serialized ??= JSON.stringify(compact);
        storage.setItem(LEDGER_CACHE_KEY, serialized);
        if (mode) storage.setItem(MODE_CACHE_KEY, mode);
        break;
      } catch {
        // Ignore quota errors on constrained browsers; memoryRecord still serves instant reads.
      }
    }
  };

  if (typeof win.requestIdleCallback === "function") {
    pendingPersistUsingIdle = true;
    pendingPersistTimer = win.requestIdleCallback(flush, { timeout: 1500 });
  } else {
    pendingPersistUsingIdle = false;
    pendingPersistTimer = window.setTimeout(flush, 0);
  }
}

export function commitUsageLedgerSnapshot<TLedger extends object = Record<string, unknown>>(
  rawLedger: unknown,
  modeHint?: string | null,
): CachedUsageLedgerRecord<TLedger> {
  const validated = validateAndNormalizeUsageLedger<TLedger>(rawLedger);
  const nextMode: UsageLedgerModeHint | null = isUsageMode(modeHint)
    ? modeHint
    : memoryRecord?.mode ?? null;
  const record: CachedUsageLedgerRecord<TLedger> = {
    ledger: validated,
    mode: nextMode,
    fetchedAt: Date.now(),
  };
  memoryRecord = record as unknown as CachedUsageLedgerRecord;
  if (typeof window !== "undefined") {
    (window as UsageWindow).__PI_ENH_USAGE_LEDGER__ = validated;
    scheduleStoragePersist(validated, nextMode);
  }
  for (const listener of listeners) {
    try { listener(memoryRecord); } catch {}
  }
  return record;
}

export function readInitialUsageSnapshot<TLedger extends object = Record<string, unknown>>(): CachedUsageLedgerRecord<TLedger> | null {
  if (memoryRecord) {
    return memoryRecord as unknown as CachedUsageLedgerRecord<TLedger>;
  }
  if (typeof window === "undefined") return null;

  const win = window as UsageWindow;
  if (isStructurallyUsableLedger(win.__PI_ENH_USAGE_LEDGER__)) {
    try {
      const validated = validateAndNormalizeUsageLedger<TLedger>(win.__PI_ENH_USAGE_LEDGER__);
      const record: CachedUsageLedgerRecord<TLedger> = {
        ledger: validated,
        mode: null,
        fetchedAt: Date.now(),
      };
      memoryRecord = record as unknown as CachedUsageLedgerRecord;
      return record;
    } catch {
      win.__PI_ENH_USAGE_LEDGER__ = null;
    }
  }

  let mode: UsageLedgerModeHint | null = null;
  const storages: Storage[] = [];
  try { if (window.sessionStorage) storages.push(window.sessionStorage); } catch {}
  try { if (window.localStorage && !storages.includes(window.localStorage)) storages.push(window.localStorage); } catch {}

  for (const storage of storages) {
    try {
      const m = storage.getItem(MODE_CACHE_KEY);
      if (isUsageMode(m)) mode = m;
      const cached = storage.getItem(LEDGER_CACHE_KEY);
      if (!cached) continue;
      const parsed = JSON.parse(cached) as unknown;
      if (!isStructurallyUsableLedger(parsed)) {
        try { storage.removeItem(LEDGER_CACHE_KEY); } catch {}
        continue;
      }
      // Fast structural hydration for instant first-frame paint; fetchedAt=0 triggers SWR background verification.
      const record: CachedUsageLedgerRecord<TLedger> = {
        ledger: parsed as unknown as TLedger,
        mode,
        fetchedAt: 0,
      };
      memoryRecord = record as unknown as CachedUsageLedgerRecord;
      win.__PI_ENH_USAGE_LEDGER__ = parsed;
      return record;
    } catch {
      try { storage.removeItem(LEDGER_CACHE_KEY); } catch {}
    }
  }

  return null;
}

export function subscribeUsageLedgerSnapshot(
  listener: (record: CachedUsageLedgerRecord) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function fetchUsageLedgerSnapshot<TLedger extends object = Record<string, unknown>>(
  options: { force?: boolean; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<CachedUsageLedgerRecord<TLedger>> {
  const { force = false, signal, timeoutMs = USAGE_LEDGER_SNAPSHOT_TIMEOUT_MS } = options;
  if (!force && memoryRecord && memoryRecord.fetchedAt > 0 && Date.now() - memoryRecord.fetchedAt < USAGE_LEDGER_CLIENT_FRESH_MS) {
    return memoryRecord as unknown as CachedUsageLedgerRecord<TLedger>;
  }

  if (!force && inFlightFetch) {
    if (!signal) return inFlightFetch as unknown as Promise<CachedUsageLedgerRecord<TLedger>>;
    return new Promise<CachedUsageLedgerRecord<TLedger>>((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      inFlightFetch!
        .then((res) => {
          signal.removeEventListener("abort", onAbort);
          resolve(res as unknown as CachedUsageLedgerRecord<TLedger>);
        })
        .catch((err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        });
    });
  }

  const runFetch = async (): Promise<CachedUsageLedgerRecord> => {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = typeof window !== "undefined"
      ? window.setTimeout(() => controller?.abort(), timeoutMs)
      : setTimeout(() => controller?.abort(), timeoutMs);
    try {
      const response = await fetch(`/api/usage/ledger?usageSnapshot=${Date.now()}`, {
        cache: "no-store",
        signal: controller?.signal,
      });
      const text = (await response.text()).trimStart();
      let body: Record<string, unknown> | null = null;
      try {
        body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {}
      if (!response.ok) {
        throw new Error(typeof body?.error === "string" ? body.error : `账本快照请求失败: HTTP ${response.status}`);
      }
      const rawLedger = body?.ledger && typeof body.ledger === "object" ? body.ledger : body;
      const modeHeader = response.headers?.get?.("X-Pi-Usage-Mode") || response.headers?.get?.("x-pi-usage-mode");
      return commitUsageLedgerSnapshot(rawLedger, modeHeader);
    } catch (err) {
      if (controller?.signal.aborted) {
        throw new Error("用量快照请求超时，请重试");
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  const shared = runFetch().finally(() => {
    if (inFlightFetch === shared) {
      inFlightFetch = null;
    }
  });
  inFlightFetch = shared;

  if (!signal) {
    return shared as unknown as Promise<CachedUsageLedgerRecord<TLedger>>;
  }
  return new Promise<CachedUsageLedgerRecord<TLedger>>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    shared
      .then((res) => {
        signal.removeEventListener("abort", onAbort);
        resolve(res as unknown as CachedUsageLedgerRecord<TLedger>);
      })
      .catch((err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      });
  });
}

export function prefetchUsageLedgerSnapshot(): void {
  if (typeof window === "undefined") return;
  if (!isSettingsPluginEnabled("usage-cost-dashboard")) return;
  if (memoryRecord && memoryRecord.fetchedAt > 0 && Date.now() - memoryRecord.fetchedAt < USAGE_LEDGER_CLIENT_FRESH_MS) {
    return;
  }
  void fetchUsageLedgerSnapshot().catch(() => {});
}

export function scheduleIdleUsageLedgerPrefetch(): () => void {
  if (typeof window === "undefined") return () => {};
  const win = window as UsageWindow;
  let idleId: number | null = null;
  let cancelled = false;

  const delayTimer = window.setTimeout(() => {
    if (cancelled) return;
    const run = () => {
      if (cancelled) return;
      if (win.location?.pathname?.startsWith("/login") || win.location?.pathname?.startsWith("/share")) {
        return;
      }
      prefetchUsageLedgerSnapshot();
    };
    if (typeof win.requestIdleCallback === "function") {
      idleId = win.requestIdleCallback(run, { timeout: 1200 });
    } else {
      run();
    }
  }, 350);

  return () => {
    cancelled = true;
    window.clearTimeout(delayTimer);
    if (idleId !== null && typeof win.cancelIdleCallback === "function") {
      win.cancelIdleCallback(idleId);
    }
  };
}

export function resetUsageLedgerClientCacheForTests(): void {
  memoryRecord = null;
  inFlightFetch = null;
  listeners.clear();
}
