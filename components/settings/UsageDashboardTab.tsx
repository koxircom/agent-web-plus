"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import usageLedgerCore from "@/enhancements/usage-ledger-core";
import styles from "./UsageDashboardTab.module.css";

interface Props {
  active?: boolean;
  onClose: () => void;
}

type TimeRange = "today" | "yesterday" | "24h" | "7d" | "30d" | "all" | "custom";
type RoleFilter = "all" | "main" | "subagent" | "system";
type EngineFilter = "pi";

interface UsageBucket {
  engine?: string;
  sessionId?: string;
  model?: string;
  role?: string;
  day?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  messageCount?: number;
  calls?: number;
  records?: number;
  costNano?: number;
  unpricedTokens?: number;
  missingUsage?: number;
}

interface UsageCostSummary {
  costNano?: number;
  estimatedCostNano?: number;
  unpricedTokens?: number;
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  messageCount?: number;
  calls?: number;
  records?: number;
  codexTokens?: number;
  missingUsage?: number;
  isExplicitFree?: boolean;
  hasEstimated?: boolean;
  dispatchedSubagents?: {
    tokens?: number;
    codexTokens?: number;
    calls?: number;
    savedCost?: number;
    actualCost?: number;
    hypotheticalCost?: number;
    allMainTotalCost?: number;
    subSavedRatio?: string;
    overallSavedRatio?: string;
    isEstimated?: boolean;
  };
}

interface ModelBreakdown extends UsageCostSummary {
  key: string;
  name: string;
  provider?: string;
  sessionCount?: number;
  percentage?: number;
  roles?: Record<string, UsageCostSummary>;
  workerSubagents?: { tokens?: number; calls?: number; messages?: number };
}

interface SubtaskEntry extends UsageCostSummary {
  name?: string;
  sessionId?: string;
  day?: string;
}

interface TopSessionEntry extends UsageCostSummary {
  id: string;
  title?: string;
  subagentCount?: number;
  subagentTokens?: number;
  subtasks?: SubtaskEntry[];
}

interface AggregatedStats extends UsageCostSummary {
  sessionCount?: number;
  physicalSessionCount?: number;
  roles: Record<string, UsageCostSummary>;
  modelBreakdowns: ModelBreakdown[];
  allModels: Array<[string, string]>;
  topSessions: TopSessionEntry[];
  timeCoverage?: { excludedTokens?: number; excludedRecords?: number };
}

interface UsageLedgerSnapshot {
  version: number;
  snapshotId?: string;
  generatedAt?: string;
  buckets: UsageBucket[];
  sessions?: Record<string, Record<string, unknown>>;
  sources?: Record<string, {
    engine?: string;
    frozen?: boolean;
    fileCount?: number;
    scannedAt?: string;
    audit?: {
      unaccountedNestedUsage?: { count?: number; tokens?: number };
      pendingSubagentCalls?: number;
    };
  }>;
  engineStatus?: Record<string, { status?: string; message?: string }>;
  pricing?: {
    updatedAt?: string;
    models?: Record<string, { source?: string }>;
    refresh?: { state?: string; message?: string };
  };
  totals?: { costNano?: number; unpricedTokens?: number };
  unverifiedLegacy?: unknown[];
}

const FILTER_STORAGE_KEY = "pi-enh-usage-filters";
const LEDGER_CACHE_KEY = "pi-enh-usage-ledger-cache";
const MODE_CACHE_KEY = "pi-enh-usage-ledger-mode";
const SNAPSHOT_TIMEOUT_MS = 15000;
const RESCAN_TIMEOUT_MS = 40000;
const AUTO_REFRESH_INTERVAL_MS = 15000;
const ENGINE_POLL_INTERVAL_MS = 2000;

const VALID_TIME_RANGES = new Set<TimeRange>(["today", "yesterday", "24h", "7d", "30d", "all", "custom"]);
const VALID_ROLES = new Set<RoleFilter>(["all", "main", "subagent", "system"]);
const ROLE_LABELS: Record<Exclude<RoleFilter, "all">, string> = {
  main: "主会话直接用量",
  subagent: "子代理独立用量",
  system: "工具 / 压缩摘要用量",
};

function formatTokens(num: number | undefined): string {
  const n = typeof num === "number" && Number.isFinite(num) ? num : 0;
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatCostText(
  summary: UsageCostSummary,
  selectedEngine: string = "all",
  pricing: UsageLedgerSnapshot["pricing"] = undefined,
): string {
  const codexTokens = (summary.codexTokens || 0) + (summary.dispatchedSubagents?.codexTokens || 0);
  const costNano = summary.costNano || 0;
  const estNano = summary.estimatedCostNano || 0;
  const unpriced = summary.unpricedTokens || 0;
  const total = summary.totalTokens || 0;
  const isPriced = Boolean(summary.isExplicitFree || summary.hasEstimated || estNano > 0);

  if (costNano > 0) {
    const usd = costNano / 1e9;
    let valStr: string;
    if (usd >= 1) {
      valStr = usd % 0.001 === 0 ? usd.toFixed(3) : usd.toFixed(4).replace(/0+$/, "");
    } else {
      valStr = usd % 0.001 === 0 ? usd.toFixed(3) : usd.toFixed(5).replace(/0+$/, "");
    }
    if (!valStr.includes(".")) valStr += ".000";
    else {
      const parts = valStr.split(".");
      if (parts[1].length < 3) valStr = `${parts[0]}.${parts[1].padEnd(3, "0")}`;
    }
    const unpricedHint = unpriced > 0 ? " + 未定价" : "";
    if (!pricing && !estNano && codexTokens > 0) {
      return `$${valStr}${unpricedHint} + Codex 未提供费用`;
    }
    return `$${valStr}${unpricedHint}`;
  }

  if (total > 0) {
    if (unpriced === 0 && (summary.isExplicitFree || isPriced)) return "$0.000";
    if (!pricing && !estNano && (codexTokens > 0 || selectedEngine === "codex")) {
      return "Codex 未提供费用";
    }
    return unpriced > 0 || selectedEngine === "codex" ? "未定价" : "$0.000";
  }

  return "$0.000";
}

function getCostEstimateBadge(summary: UsageCostSummary): string | null {
  const costNano = summary.costNano || 0;
  const estNano = summary.estimatedCostNano || 0;
  const total = summary.totalTokens || 0;
  const unpriced = summary.unpricedTokens || 0;
  const isEstimated = estNano > 0 || summary.isExplicitFree || (summary.hasEstimated && unpriced === 0);
  if (costNano > 0 && estNano > 0) {
    return estNano >= costNano ? "参考估算" : "部分估算";
  }
  if (total > 0 && unpriced === 0 && (summary.isExplicitFree || isEstimated)) {
    return "参考估算";
  }
  return null;
}

function formatBeijingDateTime(ts: number): string {
  const d = new Date(ts + 8 * 3600000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function formatLocalDateTime(value: string | undefined): string {
  if (!value) return "未知时间";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function validateAndNormalizeLedger(raw: unknown): UsageLedgerSnapshot {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("账本快照格式或版本无效");
  }
  const ledger = raw as UsageLedgerSnapshot;
  if (ledger.version !== 2 || !Array.isArray(ledger.buckets)) {
    throw new Error("账本快照格式或版本无效");
  }
  try {
    usageLedgerCore.validate(ledger);
  } catch (valErr) {
    const msg = valErr instanceof Error ? valErr.message : String(valErr);
    if (msg.includes("Snapshot mismatch: costNano") || msg.includes("Snapshot mismatch: unpricedTokens")) {
      const agg = usageLedgerCore.aggregate(ledger) as unknown as AggregatedStats;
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

function readCachedLedger(): { ledger: UsageLedgerSnapshot | null; mode: string | null } {
  let mode: string | null = null;
  const storages: Storage[] = [];
  try { if (window.sessionStorage) storages.push(window.sessionStorage); } catch {}
  try { if (window.localStorage && !storages.includes(window.localStorage)) storages.push(window.localStorage); } catch {}

  for (const storage of storages) {
    try {
      const m = storage.getItem(MODE_CACHE_KEY);
      if (m === "native-local" || m === "legacy-central") mode = m;
      const cached = storage.getItem(LEDGER_CACHE_KEY);
      if (cached) {
        const validated = validateAndNormalizeLedger(JSON.parse(cached));
        return { ledger: validated, mode };
      }
    } catch {
      try { storage.removeItem(LEDGER_CACHE_KEY); } catch {}
    }
  }
  return { ledger: null, mode };
}

function persistCachedLedger(ledger: UsageLedgerSnapshot, mode: string | null): void {
  const storages: Storage[] = [];
  try { if (window.sessionStorage) storages.push(window.sessionStorage); } catch {}
  try { if (window.localStorage && !storages.includes(window.localStorage)) storages.push(window.localStorage); } catch {}
  for (const storage of storages) {
    try {
      storage.setItem(LEDGER_CACHE_KEY, JSON.stringify(ledger));
      if (mode === "native-local" || mode === "legacy-central") {
        storage.setItem(MODE_CACHE_KEY, mode);
      }
      break;
    } catch {}
  }
}

function readSavedFilters(): {
  timeRange: TimeRange;
  role: RoleFilter;
  engine: EngineFilter;
  model: string;
  startDate: string;
  endDate: string;
} {
  const today = usageLedgerCore.day(Date.now());
  const weekAgo = usageLedgerCore.day(Date.now() - 6 * 86400000);
  try {
    const raw = window.localStorage.getItem(FILTER_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    return {
      timeRange: VALID_TIME_RANGES.has(parsed.timeRange as TimeRange) ? (parsed.timeRange as TimeRange) : "all",
      role: VALID_ROLES.has(parsed.role as RoleFilter) ? (parsed.role as RoleFilter) : "all",
      engine: "pi",
      model: typeof parsed.model === "string" && parsed.model ? parsed.model : "all",
      startDate: typeof parsed.startDate === "string" && parsed.startDate ? parsed.startDate : weekAgo,
      endDate: typeof parsed.endDate === "string" && parsed.endDate ? parsed.endDate : today,
    };
  } catch {
    return {
      timeRange: "all",
      role: "all",
      engine: "pi",
      model: "all",
      startDate: weekAgo,
      endDate: today,
    };
  }
}

export function UsageDashboardTab({ active = true, onClose }: Props) {
  const initialFilters = useMemo(() => (typeof window !== "undefined" ? readSavedFilters() : {
    timeRange: "all" as TimeRange,
    role: "all" as RoleFilter,
    engine: "pi" as EngineFilter,
    model: "all",
    startDate: "",
    endDate: "",
  }), []);

  const [ledger, setLedger] = useState<UsageLedgerSnapshot | null>(() => {
    if (typeof window === "undefined") return null;
    return readCachedLedger().ledger;
  });
  const [usageMode, setUsageMode] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return readCachedLedger().mode;
  });
  const [loading, setLoading] = useState(() => ledger === null);
  const [rescanning, setRescanning] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [refreshStatus, setRefreshStatus] = useState<string>("");
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const [timeRange, setTimeRange] = useState<TimeRange>(initialFilters.timeRange);
  const [role, setRole] = useState<RoleFilter>(initialFilters.role);
  const [engine] = useState<EngineFilter>("pi");
  const [model, setModel] = useState<string>(initialFilters.model);
  const [startDate, setStartDate] = useState<string>(initialFilters.startDate);
  const [endDate, setEndDate] = useState<string>(initialFilters.endDate);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const lastAutoRefreshAtRef = useRef<number>(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        FILTER_STORAGE_KEY,
        JSON.stringify({ timeRange, role, model, startDate, endDate, engine }),
      );
    } catch {}
  }, [engine, endDate, model, role, startDate, timeRange]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (dropdownRef.current?.contains(event.target as Node)) return;
      setMoreMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMoreMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [moreMenuOpen]);

  const fetchSnapshot = useCallback(async (signal?: AbortSignal): Promise<UsageLedgerSnapshot> => {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const onParentAbort = () => controller?.abort();
    signal?.addEventListener("abort", onParentAbort, { once: true });
    const timer = window.setTimeout(() => controller?.abort(), SNAPSHOT_TIMEOUT_MS);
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
      const validated = validateAndNormalizeLedger(rawLedger);
      const modeHeader = response.headers?.get?.("X-Pi-Usage-Mode") || response.headers?.get?.("x-pi-usage-mode");
      const nextMode = modeHeader === "native-local" || modeHeader === "legacy-central" ? modeHeader : usageMode;
      if (nextMode) setUsageMode(nextMode);
      persistCachedLedger(validated, nextMode);
      lastAutoRefreshAtRef.current = Date.now();
      return validated;
    } catch (err) {
      if (controller?.signal.aborted && !signal?.aborted) {
        throw new Error("用量快照请求超时，请重试");
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
    }
  }, [usageMode]);

  useEffect(() => {
    if (!active) return;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const now = Date.now();
    if (!ledger) {
      setLoading(true);
      setErrorText(null);
      void fetchSnapshot(controller?.signal)
        .then((fresh) => {
          if (controller?.signal.aborted) return;
          setLedger(fresh);
          setErrorText(null);
        })
        .catch((err) => {
          if (controller?.signal.aborted) return;
          setErrorText(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!controller?.signal.aborted) setLoading(false);
        });
    } else if (now - lastAutoRefreshAtRef.current > AUTO_REFRESH_INTERVAL_MS) {
      lastAutoRefreshAtRef.current = now;
      void fetchSnapshot(controller?.signal)
        .then((fresh) => {
          if (controller?.signal.aborted) return;
          setLedger(fresh);
          const pad = (n: number) => String(n).padStart(2, "0");
          const d = new Date();
          setRefreshStatus(`已自动同步最新数据 (${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())})`);
        })
        .catch(() => {});
    }
    return () => controller?.abort();
  }, [active, fetchSnapshot, ledger]);

  const enginePollState = ledger?.engineStatus?.[engine]?.status;
  useEffect(() => {
    if (!active || enginePollState !== "loading") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void fetchSnapshot()
        .then((fresh) => {
          if (!cancelled) setLedger(fresh);
        })
        .catch(() => {});
    }, ENGINE_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, enginePollState, fetchSnapshot]);

  const triggerFullRescan = async () => {
    if (rescanning) return;
    setRescanning(true);
    setErrorText(null);
    setRefreshStatus("正在触发服务端全量扫描会话并统计…");
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = window.setTimeout(() => controller?.abort(), RESCAN_TIMEOUT_MS);
    try {
      const prevSnapshotId = ledger?.snapshotId;
      const response = await fetch("/api/usage/ledger", {
        method: "POST",
        cache: "no-store",
        signal: controller?.signal,
      });
      const text = (await response.text()).trimStart();
      let body: Record<string, unknown> | null = null;
      try {
        body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {}
      if (!response.ok) {
        throw new Error(typeof body?.error === "string" ? body.error : `全量刷新失败: HTTP ${response.status}`);
      }
      const rawLedger = body?.ledger && typeof body.ledger === "object" ? body.ledger : body;
      const fresh = validateAndNormalizeLedger(rawLedger);
      const modeHeader = response.headers?.get?.("X-Pi-Usage-Mode") || response.headers?.get?.("x-pi-usage-mode");
      const nextMode = modeHeader === "native-local" || modeHeader === "legacy-central" ? modeHeader : usageMode;
      if (nextMode) setUsageMode(nextMode);
      persistCachedLedger(fresh, nextMode);
      setLedger(fresh);
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      if (nextMode === "legacy-central") {
        setRefreshStatus(
          fresh.snapshotId === prevSnapshotId
            ? `已同步账本与参考价格（快照未变化，${timeStr}）`
            : `已同步账本与参考价格 (${timeStr})`,
        );
      } else {
        setRefreshStatus(
          fresh.snapshotId === prevSnapshotId
            ? `快照未变化，已是最新 (${timeStr})`
            : `已完成全量扫描与统计 (${timeStr})`,
        );
      }
    } catch (err) {
      const msg = controller?.signal.aborted
        ? "请求 40 秒超时：未在 40 秒内收到服务端扫描响应，请稍后重试"
        : err instanceof Error
          ? err.message
          : String(err);
      setRefreshStatus(`刷新失败，保留已有快照：${msg}`);
    } finally {
      window.clearTimeout(timer);
      setRescanning(false);
    }
  };

  const stats = useMemo<AggregatedStats | null>(() => {
    if (!ledger) return null;
    try {
      const result = (usageLedgerCore.aggregate as (ledger: unknown, opts?: Record<string, unknown>) => unknown)(ledger, {
        engine,
        timeRange,
        model,
        role,
        startDate,
        endDate,
        pricing: ledger.pricing,
      }) as AggregatedStats | null;
      return result;
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [endDate, engine, ledger, model, role, startDate, timeRange]);

  useEffect(() => {
    if (!stats || model === "all") return;
    if (!stats.allModels.some(([key]) => key === model)) {
      setModel("all");
    }
  }, [model, stats]);

  const handleOpenSession = async (sid: string) => {
    setSessionNotice(null);
    if (!sid || sid.startsWith("codex:")) {
      setSessionNotice("该会话属于其他实例或已删除；用量仍保留");
      return;
    }
    try {
      const selector = `[data-pi-enh-session-id="${CSS.escape(sid)}"], [data-session-id="${CSS.escape(sid)}"], a[href*="session=${CSS.escape(sid)}"]`;
      const directEl = document.querySelector<HTMLElement>(selector);
      if (directEl) {
        onClose();
        directEl.click();
        return;
      }
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}?lookup=1`, { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as { exists?: boolean } | null;
      if (!res.ok || data?.exists !== true) {
        setSessionNotice("该会话属于其他实例或已删除；用量仍保留");
        return;
      }
      onClose();
      window.location.assign(`/?session=${encodeURIComponent(sid)}`);
    } catch {
      setSessionNotice("该会话属于其他实例或已删除；用量仍保留");
    }
  };

  const now = Date.now();
  const todayStr = usageLedgerCore.day(now);
  const yesterdayStr = usageLedgerCore.day(now - 86400000);
  const mToday = todayStr.slice(5).replace(/^0/, "").replace(/-0?/, "/");
  const mYesterday = yesterdayStr.slice(5).replace(/^0/, "").replace(/-0?/, "/");
  const beijingHours = new Date(now + 8 * 3600000).getUTCHours();
  const isEarlyMorning = beijingHours >= 0 && beijingHours < 6;

  const rangeDescription = useMemo(() => {
    if (timeRange === "today") return `${todayStr}（今天 · 北京时间）`;
    if (timeRange === "yesterday") return `${yesterdayStr}（昨天 · 北京时间）`;
    if (timeRange === "24h") return `${formatBeijingDateTime(now - 86400000)} ~ ${formatBeijingDateTime(now)}（最近24小时）`;
    if (timeRange === "7d") return `${usageLedgerCore.day(now - 6 * 86400000)} ~ ${todayStr}（近7天）`;
    if (timeRange === "30d") return `${usageLedgerCore.day(now - 29 * 86400000)} ~ ${todayStr}（近30天）`;
    if (timeRange === "custom") return `${startDate || "起"} ~ ${endDate || "止"}（自定义区间）`;
    return "全部历史记录";
  }, [endDate, now, startDate, timeRange, todayStr, yesterdayStr]);

  const dropdownItems: Array<{ key: TimeRange; label: string }> = [
    { key: "24h", label: "最近24小时" },
    { key: "7d", label: "近7天" },
    { key: "30d", label: "近30天" },
    { key: "custom", label: "自定义" },
  ];
  const activeDropdownItem = dropdownItems.find((item) => item.key === timeRange);

  if (loading && !ledger) {
    return (
      <div className={styles.emptyCard} role="status">
        <span>正在读取用量统计账本…</span>
      </div>
    );
  }

  if (errorText && !ledger) {
    return (
      <div className={styles.emptyCard} role="alert">
        <strong>用量统计加载失败</strong>
        <span>{errorText}</span>
        <button
          type="button"
          className={styles.syncBtn}
          onClick={() => {
            setLoading(true);
            setErrorText(null);
            void fetchSnapshot()
              .then((fresh) => setLedger(fresh))
              .catch((err) => setErrorText(err instanceof Error ? err.message : String(err)))
              .finally(() => setLoading(false));
          }}
        >
          重试
        </button>
      </div>
    );
  }

  if (!ledger || !stats) {
    return null;
  }

  const globalDenom = (stats.inputTokens || 0) + (stats.cacheReadTokens || 0);
  const globalHitRate = globalDenom > 0 ? `${(((stats.cacheReadTokens || 0) / globalDenom) * 100).toFixed(1)}%` : "0.0%";
  const globalWriteHint = (stats.cacheWriteTokens || 0) > 0 ? ` · 写 ${formatTokens(stats.cacheWriteTokens)}` : "";
  const costBadge = getCostEstimateBadge(stats) ?? (stats.costNano ? "原生费用" : (stats.totalTokens ? "未定价" : null));
  const costHint = stats.unpricedTokens
    ? `含未定价用量 ${formatTokens(stats.unpricedTokens)}`
    : "按当前标准档参考价估算，非账单";

  const sourcesEntries = Object.entries(ledger.sources || {}).filter(([key, val]) => {
    const sourceEngine = val?.engine || (key === "codex" ? "codex" : "pi");
    return sourceEngine === engine;
  });

  let hasAuditIssue = false;
  const auditDetails: string[] = [];
  const sourcesDesc = sourcesEntries.length > 0
    ? sourcesEntries.map(([key, val]) => {
        const flags: string[] = [];
        if (val?.frozen) flags.push("历史冻结");
        const unacc = val?.audit?.unaccountedNestedUsage;
        if (unacc && (unacc.count || unacc.tokens)) {
          hasAuditIssue = true;
          flags.push(`未计入嵌套 ${unacc.count ?? 0} 处`);
          auditDetails.push(`${key}: 未计入嵌套用量 ${unacc.count ?? 0} 处 (${formatTokens(unacc.tokens ?? 0)} Token)`);
        }
        if (val?.audit?.pendingSubagentCalls) {
          hasAuditIssue = true;
          flags.push(`待回传子任务 ${val.audit.pendingSubagentCalls} 个`);
          auditDetails.push(`${key}: 待回传子任务 ${val.audit.pendingSubagentCalls} 个`);
        }
        const badgeText = flags.length ? ` [${flags.join(" · ")}]` : "";
        return `${key}${badgeText} ${val?.fileCount ?? 0} 个文件（${val?.scannedAt ?? "近期"}）`;
      }).join("；")
    : "本地持久账本";

  const unknownLegacy = Array.isArray(ledger.unverifiedLegacy) ? ledger.unverifiedLegacy : [];

  return (
    <div
      className={styles.root}
      data-usage-snapshot={ledger.snapshotId || "local"}
      data-total-tokens={stats.totalTokens || 0}
      data-usage-time-range={timeRange}
      data-usage-role={role}
      data-usage-model={model}
      data-usage-engine={engine}
    >
      <section className={styles.headerCard}>
        <div className={styles.controlsGrid}>
          <div className={styles.titleBlock}>
            <div className={styles.titleRow}>
              <h2 className={styles.title}>用量统计</h2>
              <button
                type="button"
                className={styles.syncBtn}
                disabled={rescanning}
                data-pi-usage-sync-btn
                onClick={() => void triggerFullRescan()}
              >
                {rescanning ? "扫描中…" : "刷新"}
              </button>
              {refreshStatus ? (
                <span className={styles.refreshStatus} data-usage-refresh-status role="status">
                  {refreshStatus}
                </span>
              ) : null}
            </div>
            <div className={styles.rangeLabel}>当前范围：{rangeDescription}</div>
          </div>

          <div className={styles.timeControls}>
            <div className={styles.segmented} role="tablist" aria-label="时间筛选">
              {(
                [
                  ["today", `今天 (${mToday})`],
                  ["yesterday", `昨天 (${mYesterday})`],
                  ["all", "全部历史"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`${styles.segmentBtn} ${timeRange === key ? styles.segmentBtnActive : ""}`}
                  data-usage-time={key}
                  onClick={() => setTimeRange(key)}
                >
                  {label}
                </button>
              ))}
              <div className={styles.dropdownWrap} ref={dropdownRef}>
                <button
                  type="button"
                  className={`${styles.segmentBtn} ${activeDropdownItem ? styles.segmentBtnActive : ""}`}
                  aria-expanded={moreMenuOpen}
                  onClick={() => setMoreMenuOpen((open) => !open)}
                >
                  {activeDropdownItem ? activeDropdownItem.label : "更多"} ▾
                </button>
                {moreMenuOpen ? (
                  <div className={styles.dropdownMenu}>
                    {dropdownItems.map((item, idx) => (
                      <div key={item.key}>
                        {idx === dropdownItems.length - 1 ? <div className={styles.dropdownDivider} /> : null}
                        <button
                          type="button"
                          className={`${styles.dropdownItem} ${timeRange === item.key ? styles.dropdownItemActive : ""}`}
                          data-usage-time={item.key}
                          onClick={() => {
                            setTimeRange(item.key);
                            setMoreMenuOpen(false);
                          }}
                        >
                          <span>{item.label}</span>
                          {timeRange === item.key ? <span>✓</span> : null}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {timeRange === "custom" ? (
              <div className={styles.customDates}>
                <input
                  type="date"
                  className={styles.dateInput}
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
                <span className={styles.rangeLabel}>至</span>
                <input
                  type="date"
                  className={styles.dateInput}
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
            ) : null}
          </div>

          <div className={styles.filterGroup}>
            <label className={styles.filterLabel}>
              <span>执行引擎</span>
              <select className={styles.select} data-usage-engine-select value={engine} disabled>
                <option value="pi">Pi Agent</option>
              </select>
            </label>
            <label className={styles.filterLabel}>
              <span>执行角色</span>
              <select
                className={styles.select}
                data-usage-role-select
                value={role}
                onChange={(e) => setRole(e.target.value as RoleFilter)}
              >
                <option value="all">全部角色</option>
                <option value="main">主会话直接用量</option>
                <option value="subagent">子代理独立用量</option>
                <option value="system">工具 / 压缩摘要用量</option>
              </select>
            </label>
          </div>

          <div className={styles.filterGroup}>
            <label className={styles.filterLabel}>
              <span>筛选模型</span>
              <select
                className={styles.select}
                data-usage-model-select
                value={model}
                onChange={(e) => setModel(e.target.value)}
              >
                {stats.allModels.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {timeRange === "today" && isEarlyMorning ? (
            <div className={styles.bannerInfo}>
              <span>
                当前已进入北京时间 {todayStr}。如需查看昨天 ({mYesterday}) 白天及夜晚累计消耗，可切换至“昨天”或“最近24小时”。
              </span>
            </div>
          ) : null}

          {timeRange === "24h" && stats.timeCoverage && ((stats.timeCoverage.excludedTokens || 0) > 0 || (stats.timeCoverage.excludedRecords || 0) > 0) ? (
            <div className={styles.bannerWarn}>
              <span>
                24小时统计提示：有 {formatTokens(stats.timeCoverage.excludedTokens)} Token（{stats.timeCoverage.excludedRecords} 条记录）因按天聚合缺少精确时间戳而未计入 24 小时精确窗口。
              </span>
            </div>
          ) : null}

          {ledger.engineStatus?.[engine]?.status && ledger.engineStatus[engine].status !== "ready" ? (
            <div className={ledger.engineStatus[engine].status === "loading" ? styles.bannerInfo : styles.bannerWarn} data-usage-engine-status>
              <span>Pi Agent：{ledger.engineStatus[engine].message || "正在更新用量状态"}</span>
            </div>
          ) : null}
        </div>

        <details className={`pi-enh-usage-provenance ${styles.provenance}`}>
          <summary>统计口径与数据来源</summary>
          <p className={styles.provenanceBody} data-usage-provenance>
            服务端快照 {ledger.snapshotId || "local"} · 生成于 {formatLocalDateTime(ledger.generatedAt)}
            <br />
            来源：{sourcesDesc}
            <br />
            按调用发生日期（北京时间）统计；运行中子任务完成回传后入账。
            {ledger.pricing ? (
              <>
                <br />
                <span data-usage-pricing-provenance>
                  价格参考：{(ledger.pricing.models && Object.values(ledger.pricing.models)[0]?.source) || "Pi SDK / 参考价"}
                  {" · 更新于 "}
                  {ledger.pricing.updatedAt ? formatLocalDateTime(ledger.pricing.updatedAt) : "内置目录"}
                </span>
              </>
            ) : null}
          </p>
        </details>

        {hasAuditIssue ? (
          <div className={styles.bannerWarn}>
            <span>当前账本存在未计完嵌套用量或待回传子任务（{auditDetails.join("；")}）。</span>
            <button type="button" className={styles.syncBtn} disabled={rescanning} onClick={() => void triggerFullRescan()}>
              立即核对统计
            </button>
          </div>
        ) : null}
      </section>

      <div className={styles.kpiGrid}>
        <div className={styles.kpiCard}>
          <div className={styles.kpiLabel}>涉及会话</div>
          <div className={styles.kpiValue}>{stats.sessionCount || 0}</div>
          <div className={styles.kpiHint}>
            {stats.messageCount || 0} 条模型回复 · {stats.calls || 0} 个子任务
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiLabel}>非缓存输入 Token</div>
          <div className={styles.kpiValue}>{formatTokens(stats.inputTokens)}</div>
          <div className={styles.kpiHint}>输出 {formatTokens(stats.outputTokens)}</div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiLabel}>总 Token（含缓存）</div>
          <div className={styles.kpiValue}>{formatTokens(stats.totalTokens)}</div>
          <div className={styles.kpiHint}>
            缓存读 {formatTokens(stats.cacheReadTokens)} · 命中率 {globalHitRate}
            {globalWriteHint}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiLabel}>
            <span>预估费用</span>
            {costBadge ? (
              <span className={styles.pillBadge} data-usage-kpi-badge>
                {costBadge}
              </span>
            ) : null}
          </div>
          <div className={`${styles.kpiValue} ${formatCostText(stats, engine, ledger.pricing).length > 8 ? styles.kpiValueCompact : ""}`}>
            {formatCostText(stats, engine, ledger.pricing)}
          </div>
          <div className={styles.kpiHint}>{costHint}</div>
        </div>
      </div>

      <p className={styles.costNote}>
        费用核算说明：优先采用 Pi Agent 原生记录费用；未上报价格模型按当前标准档参考价估算，非账单承诺。
      </p>

      <div className={styles.cardsGrid} data-usage-roles>
        {(Object.entries(ROLE_LABELS) as Array<[Exclude<RoleFilter, "all">, string]>).map(([key, label]) => {
          const r = stats.roles[key] || {};
          const badge = getCostEstimateBadge(r);
          return (
            <div key={key} className={styles.roleCard} data-usage-role={key}>
              <div className={styles.kpiLabel}>{label}</div>
              <div className={styles.roleValue}>{formatTokens(r.totalTokens)} Token</div>
              <div className={styles.roleCost}>
                <span>{formatCostText(r, engine, ledger.pricing)}</span>
                {badge ? (
                  <span className={styles.pillBadge} data-usage-cost-badge>
                    {badge}
                  </span>
                ) : null}
              </div>
              <div className={styles.kpiHint}>
                {r.messageCount || 0} 条模型回复 · {r.calls || 0} 个子任务 · {r.records || 0} 条记录
              </div>
            </div>
          );
        })}
      </div>

      <h3 className={styles.sectionHeading}>分模型消耗明细</h3>
      <div className={styles.cardsGrid} data-usage-models>
        {stats.modelBreakdowns.length === 0 ? (
          <div className={styles.emptyCard}>当前筛选范围内无模型消耗记录</div>
        ) : (
          stats.modelBreakdowns.map((m) => {
            const mRoles = m.roles || {};
            const mainTokens = mRoles.main?.totalTokens || 0;
            const workerTokens = m.workerSubagents?.tokens || mRoles.subagent?.totalTokens || 0;
            const workerCalls = m.workerSubagents?.calls || 0;
            const workerMessages = m.workerSubagents?.messages || mRoles.subagent?.messageCount || 0;
            const dispatchedTokens = m.dispatchedSubagents?.tokens || 0;
            const dispatchedCalls = m.dispatchedSubagents?.calls || 0;
            const systemTokens = mRoles.system?.totalTokens || 0;

            const base = m.totalTokens || 1;
            const mainRatio = Math.round((mainTokens / base) * 100);
            const workerRatio = Math.round((workerTokens / base) * 100);
            const systemRatio = Math.max(0, 100 - mainRatio - workerRatio);

            const inTok = m.inputTokens || 0;
            const crTok = m.cacheReadTokens || 0;
            const denom = inTok + crTok;
            const hitRate = denom > 0 ? `${((crTok / denom) * 100).toFixed(1)}%` : "0.0%";
            const badge = getCostEstimateBadge(m);

            const showDeepseek = m.key !== "system-summaries" && (m.totalTokens || 0) > 0 && !(m.codexTokens && m.codexTokens > 0);
            const flashUsd = ((inTok * 0.15 + (m.outputTokens || 0) * 0.6 + crTok * 0.003 + (m.cacheWriteTokens || 0) * 0.003) / 1e6);
            const flashCny = ((inTok * 1.0 + (m.outputTokens || 0) * 4.0 + crTok * 0.02 + (m.cacheWriteTokens || 0) * 0.02) / 1e6);

            return (
              <div key={m.key} className={styles.modelCard} data-model-key={m.key}>
                <div className={styles.modelHeader}>
                  <div className={styles.modelTitle}>
                    <span className={styles.modelDot} />
                    <span>{m.name}</span>
                  </div>
                  <span className={styles.pillBadge}>{(m.percentage || 0).toFixed(1)}%</span>
                </div>
                <div className={styles.modelMeta}>渠道：{m.provider || "未记录渠道"}</div>

                <div className={styles.modelMetrics}>
                  <div className={styles.metricItem}>
                    <span className={styles.metricLabel}>涉及会话 / 回复</span>
                    <span className={styles.metricVal}>{m.sessionCount || 0} / {m.messageCount || 0}</span>
                  </div>
                  <div className={styles.metricItem}>
                    <span className={styles.metricLabel}>预估费用</span>
                    <span className={styles.metricVal}>
                      {formatCostText(m, engine, ledger.pricing)}
                      {badge ? (
                        <span className={styles.pillBadge} data-usage-cost-badge style={{ marginLeft: 4 }}>
                          {badge}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className={styles.metricItem}>
                    <span className={styles.metricLabel}>输入 / 输出</span>
                    <span className={styles.metricVal}>{formatTokens(inTok)} / {formatTokens(m.outputTokens)}</span>
                  </div>
                  <div className={styles.metricItem}>
                    <span className={styles.metricLabel}>缓存读 · 命中率</span>
                    <span className={styles.metricVal}>{formatTokens(crTok)} · {hitRate}</span>
                  </div>
                  <div className={styles.metricItem}>
                    <span className={styles.metricLabel}>总计消耗</span>
                    <span className={styles.metricVal}>{formatTokens(m.totalTokens)}</span>
                  </div>
                </div>

                {m.dispatchedSubagents && (m.dispatchedSubagents.savedCost || 0) > 0 ? (
                  <div className={styles.savingsBox}>
                    <div className={styles.savingsTitle}>
                      {m.dispatchedSubagents.isEstimated ? "委派 Sub agent 降本参考测算" : "委派 Sub agent 降本分析"} · 节省 $
                      {(m.dispatchedSubagents.savedCost || 0).toFixed(3)} ({m.dispatchedSubagents.overallSavedRatio}%)
                    </div>
                    <div className={styles.kpiHint}>
                      主模型直接: ${((mRoles.main?.costNano || 0) / 1e9).toFixed(4)} · 子代理实际: ${(m.dispatchedSubagents.actualCost || 0).toFixed(4)} · 假设全主模型: $
                      {(m.dispatchedSubagents.allMainTotalCost || m.dispatchedSubagents.hypotheticalCost || 0).toFixed(4)}
                    </div>
                  </div>
                ) : null}

                <div className={styles.subBox}>
                  <div className={styles.subRow}>
                    <span className={styles.metricLabel}>主会话直接</span>
                    <span className={styles.metricVal}>{formatTokens(mainTokens)}</span>
                  </div>
                  <div className={styles.subRow}>
                    <span className={styles.metricLabel}>执行 Sub agent</span>
                    <span className={styles.metricVal}>
                      {formatTokens(workerTokens)}
                      {workerCalls > 0 || workerMessages > 0 ? ` (${workerCalls}个任务 · ${workerMessages}条回复)` : ""}
                    </span>
                  </div>
                  {dispatchedTokens > 0 ? (
                    <div className={styles.subRow}>
                      <span className={styles.metricLabel}>调度 Sub agent</span>
                      <span className={styles.metricVal}>
                        {formatTokens(dispatchedTokens)} ({dispatchedCalls}个任务)
                      </span>
                    </div>
                  ) : null}
                  {systemTokens > 0 ? (
                    <div className={styles.subRow}>
                      <span className={styles.metricLabel}>系统工具 / 摘要</span>
                      <span className={styles.metricVal}>{formatTokens(systemTokens)}</span>
                    </div>
                  ) : null}
                  <div className={styles.ratioBar} title="主会话 vs 执行Sub vs 系统工具">
                    <div style={{ width: `${mainRatio}%`, background: "var(--accent)" }} />
                    <div style={{ width: `${workerRatio}%`, background: "#38bdf8" }} />
                    <div style={{ width: `${systemRatio}%`, background: "#f59e0b" }} />
                  </div>
                </div>

                {showDeepseek ? (
                  <div className={styles.deepseekBox} data-usage-deepseek-estimate>
                    <div className={styles.subRow}>
                      <span className={styles.metricVal}>
                        折算 DeepSeek-V4.1 Flash 低谷期: ${flashUsd.toFixed(3)}
                      </span>
                      <span className={styles.pillBadge}>约 ¥{flashCny.toFixed(2)}</span>
                    </div>
                    <span className={styles.kpiHint}>
                      按低谷单价（输入 $0.15/M、输出 $0.60/M、缓存 $0.003/M）基准测算。
                    </span>
                  </div>
                ) : null}

                <div className={styles.progressTrack}>
                  <div className={styles.progressFill} style={{ width: `${m.percentage || 0}%` }} />
                </div>
              </div>
            );
          })
        )}
      </div>

      <h3 className={styles.sectionHeading}>高消耗会话 Top 10</h3>
      {sessionNotice ? (
        <div className={styles.bannerWarn} role="status" data-usage-session-notice>
          <span>{sessionNotice}</span>
        </div>
      ) : null}

      <div className={styles.topSessions}>
        {stats.topSessions.length === 0 ? (
          <div className={styles.emptyCard}>暂无会话消耗记录</div>
        ) : (
          stats.topSessions.map((s, index) => {
            const subtasks = Array.isArray(s.subtasks) ? s.subtasks : [];
            return (
              <div key={s.id} className={styles.sessionEntry}>
                <button
                  type="button"
                  className={styles.sessionRow}
                  data-goto-session={s.id}
                  onClick={() => void handleOpenSession(s.id)}
                >
                  <span className={styles.rankBadge}>#{index + 1}</span>
                  <span className={styles.sessionTitle}>
                    {s.title || s.id}
                    {s.subagentCount ? (
                      <small className={styles.sessionSub} data-usage-subagent-summary>
                        含 {s.subagentCount} 个自动子任务 · 子任务 {formatTokens(s.subagentTokens)} Token
                      </small>
                    ) : null}
                  </span>
                  <span className={styles.sessionTokens}>
                    {formatTokens(s.totalTokens)} · {formatCostText(s, engine, ledger.pricing)}
                  </span>
                </button>
                {subtasks.length > 0 ? (
                  <details className={styles.subtaskDetails} data-usage-subtask-details>
                    <summary>展开自动子任务明细 · {subtasks.length} 行（已计入父会话总量）</summary>
                    <div className={styles.subtaskTableWrap}>
                      <table className={styles.subtaskTable}>
                        <thead>
                          <tr>
                            <th>自动子任务</th>
                            <th>调用日期（北京时间）</th>
                            <th>Token 消耗</th>
                            <th>费用</th>
                          </tr>
                        </thead>
                        <tbody>
                          {subtasks.map((task, tIdx) => {
                            const taskBadge = getCostEstimateBadge(task);
                            return (
                              <tr key={`${task.sessionId || task.name || "task"}-${tIdx}`} data-usage-subtask-row>
                                <td>{task.name || task.sessionId || "未命名自动子任务"}</td>
                                <td>{task.day && task.day !== "unknown" ? task.day : "日期未知"}</td>
                                <td>{formatTokens(task.totalTokens)}</td>
                                <td>
                                  {formatCostText(task, "codex", ledger.pricing)}
                                  {taskBadge ? (
                                    <span className={styles.pillBadge} data-usage-cost-badge style={{ marginLeft: 4 }}>
                                      {taskBadge}
                                    </span>
                                  ) : null}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </details>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {unknownLegacy.length > 0 ? (
        <p className={styles.costNote}>
          另保留 {unknownLegacy.length} 个旧账本会话，原始记录不可核验，未混入以上合计。
        </p>
      ) : null}
      {(stats.missingUsage || 0) > 0 ? (
        <p className={styles.costNote}>
          {stats.missingUsage} 条回复缺 usage，未按消息数编造 Token。
        </p>
      ) : null}
    </div>
  );
}
