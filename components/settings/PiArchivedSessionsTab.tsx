"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearDraft } from "@/lib/draft-store";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import { TrashConfirmIconButton } from "../TrashConfirmIconButton";
import {
  formatArchiveDate,
  formatCwdShort,
  getDefaultArchivedDateCutoff,
  getSessionIdsBeforeDate,
} from "@/lib/settings-archive-helpers";
import { discardPromptSubmissionsForSession } from "@/lib/prompt-submissions";
import { deleteSessionViewSnapshot } from "@/lib/session-view-cache";
import { readCachedSettingsJson, writeCachedSettingsJson } from "@/lib/settings-tab-prefetch";
import { fetchSharedModelsConfig, invalidateSharedModelsConfigCache } from "@/lib/shared-models-config-fetch";
import { requestSessionListRefresh, rerenderSessions } from "@/lib/sidebar-decorations-store";
import { clearTabOpenSession } from "@/lib/tab-session";
import { isRestrictedMemberClient } from "@/lib/web-user-client";
import { clearLastOpen } from "@/lib/workspace-memory";
import styles from "./PiArchivedSessionsTab.module.css";

interface Props {
  active?: boolean;
  sessionId: string | null;
  onSessionReloaded: () => void;
}

interface ArchivedRecord {
  id: string;
  name?: string;
  cwd?: string;
  archivedAt?: number;
  raw: unknown;
}

interface SessionSummaryMeta {
  id: string;
  name?: string;
  firstMessage?: string;
  cwd?: string;
  modified?: string;
}

const BATCH_DELETE_LIMIT = 100;

function normalizeRecord(raw: unknown): ArchivedRecord | null {
  if (typeof raw === "string") {
    const id = raw.trim();
    return id ? { id, raw } : null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!id) return null;
  return {
    id,
    name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : undefined,
    cwd: typeof obj.cwd === "string" && obj.cwd.trim() ? obj.cwd.trim() : undefined,
    archivedAt: typeof obj.archivedAt === "number" && Number.isFinite(obj.archivedAt) && obj.archivedAt > 0 ? obj.archivedAt : undefined,
    raw,
  };
}

function cleanupLocalSessionArtifacts(sessionId: string): void {
  if (!sessionId) return;
  try { discardPromptSubmissionsForSession(sessionId); } catch {}
  try { clearDraft(sessionId); } catch {}
  try { deleteSessionViewSnapshot(sessionId); } catch {}
  try { clearTabOpenSession(sessionId); } catch {}
  try {
    const raw = window.localStorage.getItem("pi-web:last-open-by-workspace");
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [workspaceKey, rememberedId] of Object.entries(parsed as Record<string, unknown>)) {
          if (rememberedId === sessionId) clearLastOpen(workspaceKey);
        }
      }
    }
  } catch {}
}

function syncLocalArchiveMirror(_remaining: ArchivedRecord[], action: "restore" | "delete", ids: string[]): void {
  try {
    window.dispatchEvent(new CustomEvent("pi-enh-archive-state-changed", { detail: { action, ids } }));
    window.dispatchEvent(new Event("pi-enh-durable-state-mutated"));
  } catch {}
  try {
    requestSessionListRefresh(false, true);
    rerenderSessions();
  } catch {}
}

export function PiArchivedSessionsTab({ active = true, sessionId, onSessionReloaded }: Props) {
  const [initialSeed] = useState(() => {
    const cachedCfg = readCachedSettingsJson<{ archivedSessions?: unknown[] }>("/api/models-config")
      ?? readCachedSettingsJson<{ archivedSessions?: unknown[] }>("/api/user-ui-state");
    const cachedSessions = readCachedSettingsJson<{ sessions?: SessionSummaryMeta[] }>("/api/sessions?engine=pi");
    if (!cachedCfg) return null;
    const rawList = Array.isArray(cachedCfg.archivedSessions) ? cachedCfg.archivedSessions : [];
    const normalized = rawList.map(normalizeRecord).filter((item): item is ArchivedRecord => Boolean(item));
    const metaMap = new Map<string, SessionSummaryMeta>();
    if (Array.isArray(cachedSessions?.sessions)) {
      for (const s of cachedSessions.sessions) {
        if (s && typeof s.id === "string") metaMap.set(s.id, s);
      }
    }
    return { normalized, metaMap };
  });
  const [entries, setEntries] = useState<ArchivedRecord[]>(() => initialSeed?.normalized ?? []);
  const [sessionMetaMap, setSessionMetaMap] = useState<Map<string, SessionSummaryMeta>>(() => initialSeed?.metaMap ?? new Map());
  const [loading, setLoading] = useState(() => !initialSeed);
  const hasEntriesRef = useRef(Boolean(initialSeed));
  const [busy, setBusy] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [expandedTitles, setExpandedTitles] = useState<Set<string>>(() => new Set());
  const [dateCleanOpen, setDateCleanOpen] = useState(false);
  const [dateCutoff, setDateCutoff] = useState(() => getDefaultArchivedDateCutoff());
  const [notice, setNotice] = useState<{ text: string; isError?: boolean } | null>(null);
  const lastCheckedIndexRef = useRef<number | null>(null);
  const confirmState = useInlineConfirm({ disabled: busy });

  const loadArchived = useCallback(async (signal?: AbortSignal, forceInvalidate = false) => {
    if (!hasEntriesRef.current) setLoading(true);
    try {
      const useMemberState = await isRestrictedMemberClient();
      const endpoint = useMemberState ? "/api/user-ui-state" : "/api/models-config";
      if (forceInvalidate) {
        invalidateSharedModelsConfigCache(endpoint);
      }
      const [{ resp, json }, sessionsRes] = await Promise.all([
        fetchSharedModelsConfig(endpoint, { cache: "no-store", signal }, fetch, forceInvalidate ? 0 : 8_000),
        fetch("/api/sessions?engine=pi", { cache: "no-store", signal }).catch(() => null),
      ]);
      if (signal?.aborted) return;
      if (!resp?.ok) throw new Error(`读取已归档列表失败 (HTTP ${resp?.status ?? "error"})`);
      writeCachedSettingsJson(endpoint, json);
      const rawList = Array.isArray((json as { archivedSessions?: unknown[] })?.archivedSessions)
        ? (json as { archivedSessions: unknown[] }).archivedSessions
        : [];
      const normalized = rawList.map(normalizeRecord).filter((item): item is ArchivedRecord => Boolean(item));

      const metaMap = new Map<string, SessionSummaryMeta>();
      if (sessionsRes?.ok) {
        const sData = (await sessionsRes.json().catch(() => null)) as { sessions?: SessionSummaryMeta[] } | null;
        if (sData) writeCachedSettingsJson("/api/sessions?engine=pi", sData);
        if (Array.isArray(sData?.sessions)) {
          for (const s of sData.sessions) {
            if (s && typeof s.id === "string") metaMap.set(s.id, s);
          }
        }
      }

      hasEntriesRef.current = true;
      setSessionMetaMap(metaMap);
      setEntries(normalized);
      setSelectedIds((prev) => {
        const valid = new Set(normalized.map((item) => item.id));
        const next = new Set<string>();
        for (const id of prev) {
          if (valid.has(id)) next.add(id);
        }
        return next;
      });
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      setNotice({ text: err instanceof Error ? err.message : "读取已归档会话失败", isError: true });
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    void loadArchived(controller?.signal);
    const onExternalArchiveChange = () => void loadArchived(undefined, true);
    window.addEventListener("pi-enh-archive-state-changed", onExternalArchiveChange);
    return () => {
      controller?.abort();
      window.removeEventListener("pi-enh-archive-state-changed", onExternalArchiveChange);
    };
  }, [active, loadArchived]);

  const resolveTitle = useCallback(
    (entry: ArchivedRecord): string => {
      const meta = sessionMetaMap.get(entry.id);
      if (meta?.name && meta.name !== entry.id) return meta.name;
      if (meta?.firstMessage) return meta.firstMessage;
      if (entry.name && entry.name !== entry.id) return entry.name;
      return entry.id.slice(0, 12);
    },
    [sessionMetaMap],
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => {
      const title = resolveTitle(entry).toLocaleLowerCase();
      const id = entry.id.toLocaleLowerCase();
      const cwd = (entry.cwd || sessionMetaMap.get(entry.id)?.cwd || "").toLocaleLowerCase();
      return title.includes(q) || id.includes(q) || cwd.includes(q);
    });
  }, [entries, resolveTitle, searchQuery, sessionMetaMap]);

  const knownSessionsForCutoff = useMemo(() => {
    const out = new Map<string, Record<string, unknown>>();
    for (const [id, meta] of sessionMetaMap.entries()) {
      out.set(id, { modified: meta.modified });
    }
    return out;
  }, [sessionMetaMap]);

  const beforeDateIds = useMemo(
    () => getSessionIdsBeforeDate(dateCutoff, entries, knownSessionsForCutoff),
    [dateCutoff, entries, knownSessionsForCutoff],
  );

  const isAllFilteredSelected =
    filteredEntries.length > 0 && filteredEntries.every((entry) => selectedIds.has(entry.id));

  const postArchiveRemoveOps = async (targets: ArchivedRecord[]): Promise<void> => {
    if (targets.length === 0) return;
    invalidateSharedModelsConfigCache();
    const res = await fetch("/api/archive-operations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operations: targets.map((entry) => ({
          id: entry.id,
          expected: entry.raw,
          desired: null,
        })),
      }),
    });
    invalidateSharedModelsConfigCache();
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `归档状态更新失败 (HTTP ${res.status})`);
    }
  };

  const handleRestore = async (targetIds: string[]) => {
    const idSet = new Set(targetIds);
    const targets = entries.filter((entry) => idSet.has(entry.id));
    if (targets.length === 0 || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await postArchiveRemoveOps(targets);
      const remaining = entries.filter((entry) => !idSet.has(entry.id));
      setEntries(remaining);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of targetIds) next.delete(id);
        return next;
      });
      lastCheckedIndexRef.current = null;
      syncLocalArchiveMirror(remaining, "restore", targetIds);
      setNotice({ text: targets.length === 1 ? "已还原该会话到侧边栏" : `已还原 ${targets.length} 个会话到侧边栏` });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : "还原失败，请刷新重试", isError: true });
      void loadArchived();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (targetIds: string[]) => {
    const idSet = new Set(targetIds);
    const targets = entries.filter((entry) => idSet.has(entry.id));
    if (targets.length === 0 || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const deletedIds = new Set<string>();
      if (targets.length === 1) {
        const sid = targets[0].id;
        const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}`, { method: "DELETE" });
        if (!res.ok && res.status !== 404) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || `删除失败 (HTTP ${res.status})`);
        }
        deletedIds.add(sid);
      } else {
        for (let i = 0; i < targets.length; i += BATCH_DELETE_LIMIT) {
          const batch = targets.slice(i, i + BATCH_DELETE_LIMIT).map((item) => item.id);
          const res = await fetch("/api/sessions/batch-delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: batch }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            error?: string;
            results?: Array<{ id?: string; ok?: boolean; status?: string }>;
          };
          if (!res.ok) {
            throw new Error(data.error || `批量删除失败 (HTTP ${res.status})`);
          }
          if (Array.isArray(data.results)) {
            for (const item of data.results) {
              if (item?.id && (item.ok || item.status === "deleted" || item.status === "not_found")) {
                deletedIds.add(item.id);
              }
            }
          } else {
            for (const id of batch) deletedIds.add(id);
          }
        }
      }

      const deletedTargets = targets.filter((t) => deletedIds.has(t.id));
      if (deletedTargets.length > 0) {
        await postArchiveRemoveOps(deletedTargets);
        for (const sid of deletedIds) cleanupLocalSessionArtifacts(sid);
        const remaining = entries.filter((entry) => !deletedIds.has(entry.id));
        setEntries(remaining);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of deletedIds) next.delete(id);
          return next;
        });
        lastCheckedIndexRef.current = null;
        syncLocalArchiveMirror(remaining, "delete", [...deletedIds]);
        if (sessionId && deletedIds.has(sessionId)) {
          onSessionReloaded();
        }
      }
      setNotice({
        text: deletedIds.size === targets.length
          ? `已彻底删除 ${deletedIds.size} 个会话`
          : `已删除 ${deletedIds.size} / ${targets.length} 个会话`,
        isError: deletedIds.size < targets.length,
      });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : "删除会话失败", isError: true });
      void loadArchived();
    } finally {
      setBusy(false);
    }
  };

  const toggleRowSelection = (id: string, index: number, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const willSelect = !next.has(id);
      if (shiftKey && lastCheckedIndexRef.current !== null && lastCheckedIndexRef.current < filteredEntries.length) {
        const start = Math.min(lastCheckedIndexRef.current, index);
        const end = Math.max(lastCheckedIndexRef.current, index);
        for (let i = start; i <= end; i += 1) {
          const entryId = filteredEntries[i]?.id;
          if (!entryId) continue;
          if (willSelect) next.add(entryId);
          else next.delete(entryId);
        }
      } else {
        if (willSelect) next.add(id);
        else next.delete(id);
      }
      lastCheckedIndexRef.current = index;
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (isAllFilteredSelected) {
        for (const entry of filteredEntries) next.delete(entry.id);
      } else {
        for (const entry of filteredEntries) next.add(entry.id);
      }
      lastCheckedIndexRef.current = null;
      return next;
    });
  };

  const applyQuickDatePreset = (days: number) => {
    const d = new Date(Date.now() - days * 86400000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    setDateCutoff(`${yyyy}-${mm}-${dd}`);
  };

  const countBadgeText = searchQuery.trim()
    ? `显示 ${filteredEntries.length} / ${entries.length} 个`
    : `共 ${entries.length} 个`;

  return (
    <div className={styles.root}>
      <section className={styles.toolbar}>
        <div className={styles.headerRow}>
          <div className={styles.titleGroup}>
            <h2 className={styles.title}>已归档</h2>
            <span className={styles.countBadge} data-archived-count>
              {countBadgeText}
            </span>
          </div>
          {entries.length > 0 ? (
            <button
              type="button"
              className={styles.btn}
              disabled={busy}
              onClick={() => void handleRestore(entries.map((entry) => entry.id))}
            >
              全部还原
            </button>
          ) : null}
        </div>
        <p className={styles.subtitle}>
          已归档会话会从侧边栏主列表隐藏。支持搜索、Shift 连续多选、批量还原或彻底删除，以及按日期清理。
        </p>

        {entries.length > 0 ? (
          <>
            <div className={styles.searchRow}>
              <label className={styles.searchWrap}>
                <svg className={styles.searchIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
                <input
                  type="search"
                  className={styles.searchInput}
                  data-archived-search
                  aria-label="搜索已归档会话"
                  placeholder="搜索已归档会话标题、ID 或工作目录…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </label>
            </div>

            <div className={styles.batchBar}>
              <label className={styles.selectAllLabel}>
                <input
                  type="checkbox"
                  className={styles.checkbox}
                  checked={isAllFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                />
                <span>全选</span>
              </label>
              <span className={styles.selectionInfo} data-archived-selection-info>
                {selectedIds.size > 0 ? `已勾选 ${selectedIds.size} 项` : `共 ${filteredEntries.length} 项`}
              </span>
              <div className={styles.batchActions}>
                {selectedIds.size > 0 ? (
                  <>
                    <button
                      type="button"
                      className={styles.btn}
                      disabled={busy}
                      onClick={() => void handleRestore([...selectedIds])}
                    >
                      批量还原 ({selectedIds.size})
                    </button>
                    <button
                      type="button"
                      className={`${styles.btn} ${confirmState.isConfirming("batch-delete") ? styles.btnDangerConfirm : styles.btnDanger}`}
                      data-inline-confirm-id="batch-delete"
                      disabled={busy}
                      onClick={() => confirmState.armOrConfirm("batch-delete", () => void handleDelete([...selectedIds]))}
                    >
                      {confirmState.isConfirming("batch-delete") ? `确认彻底删除 (${selectedIds.size})` : `批量删除 (${selectedIds.size})`}
                    </button>
                    <button
                      type="button"
                      className={styles.btn}
                      disabled={busy}
                      onClick={() => {
                        setSelectedIds(new Set());
                        lastCheckedIndexRef.current = null;
                      }}
                    >
                      取消选择
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  className={`${styles.btn} ${dateCleanOpen ? styles.btnActive : ""}`}
                  onClick={() => setDateCleanOpen((open) => !open)}
                >
                  按日期清理 {dateCleanOpen ? "▲" : "▼"}
                </button>
              </div>
            </div>

            {dateCleanOpen ? (
              <div className={styles.datePanel}>
                <div className={styles.dateControls}>
                  <label className={styles.selectAllLabel}>
                    <span>早于日期：</span>
                    <input
                      type="date"
                      className={styles.dateInput}
                      value={dateCutoff}
                      onChange={(e) => setDateCutoff(e.target.value || getDefaultArchivedDateCutoff())}
                    />
                  </label>
                  <button type="button" className={styles.btn} onClick={() => applyQuickDatePreset(30)}>
                    30 天前
                  </button>
                  <button type="button" className={styles.btn} onClick={() => applyQuickDatePreset(90)}>
                    90 天前
                  </button>
                  <button type="button" className={styles.btn} onClick={() => applyQuickDatePreset(180)}>
                    180 天前
                  </button>
                </div>
                <div className={styles.dateControls}>
                  <span className={styles.selectionInfo}>匹配 {beforeDateIds.length} 个会话</span>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={busy || beforeDateIds.length === 0}
                    onClick={() => {
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        for (const id of beforeDateIds) next.add(id);
                        return next;
                      });
                      setNotice({ text: `已勾选 ${beforeDateIds.length} 个早于 ${dateCutoff} 的会话` });
                    }}
                  >
                    勾选此日期前
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${confirmState.isConfirming("delete-before-date") ? styles.btnDangerConfirm : styles.btnDanger}`}
                    data-inline-confirm-id="delete-before-date"
                    disabled={busy || beforeDateIds.length === 0}
                    onClick={() => confirmState.armOrConfirm("delete-before-date", () => void handleDelete(beforeDateIds))}
                  >
                    {confirmState.isConfirming("delete-before-date")
                      ? `确认删除 ${beforeDateIds.length} 项`
                      : `删除该日期前 (${beforeDateIds.length})`}
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </section>

      {notice ? (
        <div role="status" className={`${styles.notice} ${notice.isError ? styles.noticeError : ""}`}>
          {notice.text}
        </div>
      ) : null}

      {loading && entries.length === 0 ? (
        <div className={styles.empty}>正在读取已归档会话…</div>
      ) : entries.length === 0 ? (
        <div className={styles.empty}>
          <strong>暂无已归档的 Pi 会话</strong>
          <span>在左侧会话列表点击“⋯”并选择“归档会话”，即可收纳至此处。</span>
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className={styles.empty}>
          <strong>未找到匹配“{searchQuery}”的已归档会话</strong>
          <span>请尝试缩短关键词或清空搜索框。</span>
        </div>
      ) : (
        <div className={styles.list}>
          {filteredEntries.map((entry, index) => {
            const title = resolveTitle(entry);
            const isSelected = selectedIds.has(entry.id);
            const isExpanded = expandedTitles.has(entry.id);
            const cwdText = entry.cwd || sessionMetaMap.get(entry.id)?.cwd || "";
            const shortCwd = formatCwdShort(cwdText);
            const shortDate = formatArchiveDate(entry.archivedAt);
            const deleteKey = `delete-row:${entry.id}`;
            return (
              <div key={entry.id} className={`${styles.item} ${isSelected ? styles.itemSelected : ""}`}>
                <div className={styles.itemMain}>
                  <input
                    type="checkbox"
                    className={styles.checkbox}
                    checked={isSelected}
                    aria-label={`选择会话 ${title}`}
                    onChange={(e) => toggleRowSelection(entry.id, index, (e.nativeEvent as MouseEvent).shiftKey === true)}
                  />
                  <button
                    type="button"
                    className={`${styles.itemTitleBtn} ${isExpanded ? styles.itemTitleExpanded : ""}`}
                    title={`${title}（点击展开或收起完整标题）`}
                    onClick={() => {
                      setExpandedTitles((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.id)) next.delete(entry.id);
                        else next.add(entry.id);
                        return next;
                      });
                    }}
                  >
                    {title}
                  </button>
                </div>
                <div className={styles.itemFooter}>
                  <div className={styles.metaRow}>
                    {cwdText ? (
                      <span className={styles.metaTag} title={`工作目录: ${cwdText}`}>
                        {shortCwd}
                      </span>
                    ) : null}
                    {shortDate ? (
                      <span className={styles.metaTag} title={entry.archivedAt ? new Date(entry.archivedAt).toLocaleString() : ""}>
                        {shortDate}
                      </span>
                    ) : null}
                    <span className={styles.metaTag} title={`完整会话 ID: ${entry.id}`}>
                      ID: {entry.id.slice(0, 8)}…
                    </span>
                  </div>
                  <div className={styles.itemActions}>
                    <button
                      type="button"
                      className={styles.btn}
                      disabled={busy}
                      onClick={() => void handleRestore([entry.id])}
                    >
                      还原
                    </button>
                    <TrashConfirmIconButton
                      confirmId={deleteKey}
                      confirming={confirmState.isConfirming(deleteKey)}
                      idleLabel={`删除已归档会话「${title}」`}
                      confirmLabel={`再次点击确认删除「${title}」`}
                      disabled={busy}
                      onClick={() => confirmState.armOrConfirm(deleteKey, () => void handleDelete([entry.id]))}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
