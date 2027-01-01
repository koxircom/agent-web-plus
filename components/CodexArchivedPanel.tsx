"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import { TrashConfirmIconButton } from "./TrashConfirmIconButton";
import { requestSessionListRefresh } from "@/lib/sidebar-decorations-store";

const PAGE_SIZE = 100;

const NATIVE_CONNECTION_ID = "native";

type Connection = { id: string; name: string; enabled: boolean };
type RegistrySnapshot = {
  revision: number;
  selectedConnectionId: string | null;
  connections: Connection[];
  migrationRequired: boolean;
  preferNative?: boolean;
};
type Source = { connectionId: string; registryRevision: number; name: string };
type ArchivedSession = {
  id: string;
  name?: string;
  firstMessage?: string;
  cwd?: string;
  modified?: string;
  created?: string;
  archived: true;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readRegistry(signal?: AbortSignal): Promise<RegistrySnapshot> {
  const response = await fetch("/api/execution-engines/connections", { cache: "no-store", signal });
  if (!response.ok) throw new Error("无法读取 Codex 连接身份，请刷新重试");
  const body: unknown = await response.json();
  const registry = record(body) && record(body.registry) ? body.registry : null;
  if (!registry || !Number.isSafeInteger(registry.revision) || !Array.isArray(registry.connections)
      || (registry.selectedConnectionId !== null && typeof registry.selectedConnectionId !== "string")) {
    throw new Error("Codex 连接身份返回格式异常");
  }
  const connections: Connection[] = [];
  for (const value of registry.connections) {
    if (!record(value) || typeof value.id !== "string" || !value.id || typeof value.name !== "string"
        || typeof value.enabled !== "boolean") throw new Error("Codex 连接身份返回格式异常");
    connections.push({ id: value.id, name: value.name, enabled: value.enabled });
  }
  const nativeMeta = record(body) && record(body.codexNative) ? body.codexNative : null;
  const nativeEnabled = Boolean(nativeMeta && nativeMeta.enabled === true);
  const preferNative = Boolean(nativeEnabled && nativeMeta?.mode === "native");
  if (nativeEnabled && !connections.some((c) => c.id === NATIVE_CONNECTION_ID)) {
    connections.unshift({
      id: NATIVE_CONNECTION_ID,
      name: "内置原生 Codex（本地）",
      enabled: true,
    });
  }
  return {
    revision: registry.revision as number,
    selectedConnectionId: registry.selectedConnectionId as string | null,
    connections,
    migrationRequired: record(body) && body.migrationRequired === true,
    preferNative,
  };
}

function chooseConnection(snapshot: RegistrySnapshot, currentId?: string | null): Connection | null {
  const enabled = snapshot.connections.filter((connection) => connection.enabled);
  if (currentId && enabled.some((connection) => connection.id === currentId)) {
    return enabled.find((connection) => connection.id === currentId) ?? null;
  }
  if (snapshot.preferNative) {
    const nativeConn = enabled.find((connection) => connection.id === NATIVE_CONNECTION_ID);
    if (nativeConn) return nativeConn;
  }
  if (snapshot.selectedConnectionId) {
    return enabled.find((connection) => connection.id === snapshot.selectedConnectionId) ?? null;
  }
  return enabled.length === 1 ? enabled[0] : null;
}

function belongsToConnection(id: string, connectionId: string): boolean {
  if (connectionId === "legacy") return /^codex:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  return id.startsWith("codex:" + connectionId + ":");
}

async function readArchivedPage(source: Source, offset: number, signal: AbortSignal): Promise<ArchivedSession[]> {
  const query = new URLSearchParams({
    engine: "codex",
    connectionId: source.connectionId,
    archived: "true",
    offset: String(offset),
    limit: String(PAGE_SIZE),
    force: "1",
  });
  const response = await fetch("/api/sessions?" + query.toString(), { cache: "no-store", signal });
  if (!response.ok) throw new Error("读取 Codex 原生归档失败（HTTP " + response.status + "）");
  const body: unknown = await response.json();
  if (!record(body) || !Array.isArray(body.sessions)
      || (Array.isArray(body.unavailableHosts) && body.unavailableHosts.length > 0)) {
    throw new Error("Codex 原生归档列表不完整或格式异常");
  }
  const seen = new Set<string>();
  return body.sessions.map((value): ArchivedSession => {
    if (!record(value) || typeof value.id !== "string" || !belongsToConnection(value.id, source.connectionId)
        || value.archived !== true || seen.has(value.id)) {
      throw new Error("Codex 原生归档列表包含不匹配或重复的会话");
    }
    seen.add(value.id);
    return {
      id: value.id,
      name: typeof value.name === "string" ? value.name : undefined,
      firstMessage: typeof value.firstMessage === "string" ? value.firstMessage : undefined,
      cwd: typeof value.cwd === "string" ? value.cwd : undefined,
      modified: typeof value.modified === "string" ? value.modified : undefined,
      created: typeof value.created === "string" ? value.created : undefined,
      archived: true,
    };
  });
}

function responseError(body: unknown, fallback: string): string {
  return record(body) && typeof body.error === "string" ? body.error : fallback;
}

export function CodexArchivedPanel() {
  const [registry, setRegistry] = useState<RegistrySnapshot | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [sessions, setSessions] = useState<ArchivedSession[]>([]);
  const [fetchedCount, setFetchedCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [search, setSearch] = useState("");
  const [busyAction, setBusyAction] = useState<{ id: string; kind: "restore" | "delete" } | null>(null);
  const busyId = busyAction?.id ?? null;
  const deleteConfirm = useInlineConfirm({ disabled: busyId !== null });
  const resetDeleteConfirm = deleteConfirm.reset;
  const [unknownIds, setUnknownIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const sourceRef = useRef<Source | null>(null);
  const mounted = useRef(false);
  sourceRef.current = source;

  const startRequest = useCallback(() => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    requestId.current += 1;
    return { id: requestId.current, signal: next.signal };
  }, []);

  const commitPage = useCallback(async (
    request: { id: number; signal: AbortSignal },
    nextSource: Source,
    offset: number,
    replace: boolean,
  ) => {
    const page = await readArchivedPage(nextSource, offset, request.signal);
    const latest = await readRegistry(request.signal);
    if (latest.revision !== nextSource.registryRevision
        || !latest.connections.some((row) => row.id === nextSource.connectionId && row.enabled)) {
      throw new Error("Codex 连接已变化，归档列表未更新；请刷新后重试");
    }
    if (request.id !== requestId.current || request.signal.aborted) return;
    const combined = replace ? page : [...sessions, ...page];
    if (!replace) {
      const ids = new Set(sessions.map((row) => row.id));
      if (page.some((row) => ids.has(row.id))) throw new Error("Codex 分页返回了重复会话，已保留当前列表");
    }
    setRegistry(latest);
    setSource(nextSource);
    setSessions(combined);
    setFetchedCount(offset + page.length);
    setHasMore(page.length === PAGE_SIZE);
    setUnknownIds((current) => {
      const next = new Set(current);
      for (const row of page) next.delete(row.id);
      if (page.length < PAGE_SIZE) {
        for (const id of next) {
          if (!combined.some((row) => row.id === id)) next.delete(id);
        }
      }
      return next;
    });
    setError("");
  }, [sessions]);

  const refresh = useCallback(async () => {
    resetDeleteConfirm();
    const request = startRequest();
    setLoading(true);
    setError("");
    try {
      const latest = await readRegistry(request.signal);
      const connection = chooseConnection(latest, sourceRef.current?.connectionId);
      setRegistry(latest);
      if (!connection) {
        setSource(null);
        setSessions([]);
        setFetchedCount(0);
        setHasMore(false);
        setError(latest.migrationRequired
          ? "旧版 Codex 配置尚未迁移，无法安全读取原生归档。"
          : latest.connections.filter((row) => row.enabled).length > 1
            ? "请选择要查看的 Codex 连接。"
            : "没有可用的已启用 Codex 连接。");
        return;
      }
      const nextSource = { connectionId: connection.id, registryRevision: latest.revision, name: connection.name };
      const page = await readArchivedPage(nextSource, 0, request.signal);
      const verified = await readRegistry(request.signal);
      if (verified.revision !== nextSource.registryRevision
          || !verified.connections.some((row) => row.id === nextSource.connectionId && row.enabled)) {
        throw new Error("Codex 连接已变化，归档列表未更新；请刷新后重试");
      }
      if (request.id !== requestId.current || request.signal.aborted) return;
      setRegistry(verified);
      setSource(nextSource);
      setSessions(page);
      setFetchedCount(page.length);
      setHasMore(page.length === PAGE_SIZE);
      setError("");
      setUnknownIds((current) => {
        const next = new Set(current);
        for (const row of page) next.delete(row.id);
        if (page.length < PAGE_SIZE) {
          for (const id of next) {
            if (!page.some((row) => row.id === id)) next.delete(id);
          }
        }
        return next;
      });
    } catch (cause) {
      if (!request.signal.aborted && request.id === requestId.current) {
        setError(cause instanceof Error ? cause.message : "读取 Codex 原生归档失败");
      }
    } finally {
      if (request.id === requestId.current) setLoading(false);
    }
  }, [startRequest]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      controller.current?.abort();
      requestId.current += 1;
    };
  }, [refresh]);

  const selectConnection = useCallback(async (connectionId: string) => {
    if (!registry) return;
    resetDeleteConfirm();
    const connection = registry.connections.find((row) => row.id === connectionId && row.enabled);
    if (!connection) return;
    const request = startRequest();
    const nextSource = { connectionId, registryRevision: registry.revision, name: connection.name };
    setSource(nextSource);
    setSessions([]);
    setFetchedCount(0);
    setHasMore(false);
    setLoading(true);
    setError("");
    try {
      await commitPage(request, nextSource, 0, true);
    } catch (cause) {
      if (!request.signal.aborted && request.id === requestId.current) {
        setError(cause instanceof Error ? cause.message : "读取 Codex 原生归档失败");
      }
    } finally {
      if (request.id === requestId.current) setLoading(false);
    }
  }, [commitPage, registry, startRequest]);

  const loadMore = useCallback(async () => {
    const activeSource = sourceRef.current;
    if (!activeSource || loading || !hasMore) return;
    const request = startRequest();
    setLoading(true);
    setError("");
    try {
      await commitPage(request, activeSource, fetchedCount, false);
    } catch (cause) {
      if (!request.signal.aborted && request.id === requestId.current) {
        setError(cause instanceof Error ? cause.message : "读取下一页失败");
      }
    } finally {
      if (request.id === requestId.current) setLoading(false);
    }
  }, [commitPage, fetchedCount, hasMore, loading, startRequest]);

  const restore = useCallback(async (session: ArchivedSession) => {
    const activeSource = sourceRef.current;
    if (!activeSource || busyId || unknownIds.has(session.id)) return;
    const actionRequestId = requestId.current;
    setBusyAction({ id: session.id, kind: "restore" });
    setError("");
    let dispatched = false;
    try {
      const latest = await readRegistry();
      if (!mounted.current || requestId.current !== actionRequestId
          || sourceRef.current?.connectionId !== activeSource.connectionId
          || sourceRef.current?.registryRevision !== activeSource.registryRevision) return;
      if (latest.revision !== activeSource.registryRevision
          || !latest.connections.some((row) => row.id === activeSource.connectionId && row.enabled)) {
        setError("Codex 连接身份已变化，还原未发送。请刷新列表后重新确认。");
        return;
      }
      dispatched = true;
      const response = await fetch("/api/sessions/" + encodeURIComponent(session.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "unarchive",
          expectedSource: {
            connectionId: activeSource.connectionId,
            registryRevision: activeSource.registryRevision,
          },
        }),
      });
      let body: unknown = null;
      try { body = await response.json(); } catch { /* a missing receipt is an unknown outcome */ }
      if (!mounted.current || requestId.current !== actionRequestId
          || sourceRef.current?.connectionId !== activeSource.connectionId
          || sourceRef.current?.registryRevision !== activeSource.registryRevision) {
        return;
      }
      if (!response.ok) {
        if (record(body) && body.accepted === false) {
          setError(responseError(body, "Codex 未接受还原操作，会话仍保留在归档列表。"));
          return;
        }
        throw new Error("还原结果未确认；已保留会话且不会自动重发，请刷新原生归档列表核对。");
      }
      if (!record(body) || body.ok !== true || body.accepted !== true || !record(body.session)
          || body.session.id !== session.id || body.session.archived !== false || !record(body.source)
          || body.source.connectionId !== activeSource.connectionId
          || body.source.registryRevision !== activeSource.registryRevision) {
        throw new Error("Codex 还原回执无法核验；已保留会话且不会自动重发，请刷新原生归档列表核对。");
      }
      setSessions((current) => current.filter((row) => row.id !== session.id));
      // The server-side list shrank, so its next offset shrinks too.
      setFetchedCount((count) => Math.max(0, count - 1));
      setUnknownIds((current) => {
        const next = new Set(current);
        next.delete(session.id);
        return next;
      });
      try {
        requestSessionListRefresh(false, true);
      } catch { /* ignore when sidebar host is absent */ }
    } catch (cause) {
      if (mounted.current && requestId.current === actionRequestId
          && sourceRef.current?.connectionId === activeSource.connectionId
          && sourceRef.current?.registryRevision === activeSource.registryRevision) {
        if (dispatched) setUnknownIds((current) => new Set(current).add(session.id));
        setError(cause instanceof Error ? cause.message : "还原结果未确认；不会自动重发。");
      }
    } finally {
      if (mounted.current && sourceRef.current?.connectionId === activeSource.connectionId
          && sourceRef.current?.registryRevision === activeSource.registryRevision) setBusyAction(null);
    }
  }, [busyId, unknownIds]);

  const removeArchived = useCallback(async (session: ArchivedSession) => {
    const activeSource = sourceRef.current;
    if (!activeSource || busyId || unknownIds.has(session.id)) return;
    const actionRequestId = requestId.current;
    setBusyAction({ id: session.id, kind: "delete" });
    setError("");
    let dispatched = false;
    try {
      const latest = await readRegistry();
      if (!mounted.current || requestId.current !== actionRequestId
          || sourceRef.current?.connectionId !== activeSource.connectionId
          || sourceRef.current?.registryRevision !== activeSource.registryRevision) return;
      if (latest.revision !== activeSource.registryRevision
          || !latest.connections.some((row) => row.id === activeSource.connectionId && row.enabled)) {
        setError("Codex 连接身份已变化，删除未发送。请刷新列表后重新确认。");
        return;
      }
      dispatched = true;
      const response = await fetch("/api/sessions/" + encodeURIComponent(session.id), {
        method: "DELETE",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!mounted.current || requestId.current !== actionRequestId
          || sourceRef.current?.connectionId !== activeSource.connectionId
          || sourceRef.current?.registryRevision !== activeSource.registryRevision) {
        return;
      }
      if (!response.ok && response.status !== 404) {
        throw new Error(responseError(body, "永久删除结果未确认；已保留会话且不会自动重发。"));
      }
      setSessions((current) => current.filter((row) => row.id !== session.id));
      setFetchedCount((count) => Math.max(0, count - 1));
    } catch (cause) {
      if (mounted.current && requestId.current === actionRequestId
          && sourceRef.current?.connectionId === activeSource.connectionId
          && sourceRef.current?.registryRevision === activeSource.registryRevision) {
        if (dispatched) setUnknownIds((current) => new Set(current).add(session.id));
        setError(cause instanceof Error ? cause.message : "删除结果未确认；不会自动重发。");
      }
    } finally {
      if (mounted.current && sourceRef.current?.connectionId === activeSource.connectionId
          && sourceRef.current?.registryRevision === activeSource.registryRevision) setBusyAction(null);
    }
  }, [busyId, unknownIds]);

  const enabledConnections = registry?.connections.filter((row) => row.enabled) ?? [];
  const visibleSessions = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return sessions;
    return sessions.filter((row) => [row.name, row.firstMessage, row.id, row.cwd]
      .some((value) => value?.toLocaleLowerCase().includes(query)));
  }, [search, sessions]);

  return (
    <div className="codex-archived-panel" style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, overflow: "auto", padding: 16, gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <label htmlFor="codex-archived-connection" style={{ fontSize: 13 }}>Codex 连接</label>
        <select
          id="codex-archived-connection"
          aria-label="Codex 连接"
          value={source?.connectionId ?? ""}
          disabled={!enabledConnections.length || loading}
          onChange={(event) => void selectConnection(event.target.value)}
          style={{ maxWidth: 320 }}
        >
          <option value="" disabled>选择已启用的 Codex 连接</option>
          {enabledConnections.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
        </select>
        <button type="button" data-action="refresh-archived" disabled={loading} onClick={() => void refresh()}>
          {loading ? "读取中…" : "刷新"}
        </button>
        {source && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>来源：{source.name}</span>}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input
          type="search"
          data-archived-search
          aria-label="搜索 Codex 已归档会话"
          placeholder="搜索标题、ID 或工作目录"
          value={search}
          onChange={(event) => { resetDeleteConfirm(); setSearch(event.target.value); }}
          style={{ flex: "1 1 220px", minWidth: 0 }}
        />
        <span data-archived-count style={{ fontSize: 12, color: "var(--text-muted)" }}>
      {search.trim() ? "显示 " + visibleSessions.length + " / " + sessions.length + " 个" : hasMore ? "已加载 " + sessions.length + " 个+" : "共 " + sessions.length + " 个"}
        </span>
      </div>

      {error && <div role="alert" style={{ color: "var(--danger, #c33)", fontSize: 13 }}>{error}</div>}
      {source && !error && sessions.length === 0 && !loading && <div>暂无 Codex 已归档的会话</div>}
      {visibleSessions.map((session) => {
        const title = session.name || session.firstMessage || session.id;
        const uncertain = unknownIds.has(session.id);
        return (
          <article key={session.id} className="pi-enh-archived-item" data-session-id={session.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 8 }}>
            <div style={{ minWidth: 0 }}>
              <div title={title} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600 }}>{title}</div>
              <div style={{ color: "var(--text-muted)", fontSize: 12, overflowWrap: "anywhere" }}>{session.cwd || session.id}</div>
              {uncertain && <div role="status" style={{ color: "var(--text-muted)", fontSize: 12 }}>上次还原结果未知；不会自动重发。</div>}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {(() => {
                const isRestoring = busyAction?.id === session.id && busyAction.kind === "restore";
                const isDeleting = busyAction?.id === session.id && busyAction.kind === "delete";
                const isConfirmingDelete = deleteConfirm.isConfirming(session.id);
                return (
                  <>
                    <button
                      type="button"
                      data-action="restore-archived-session"
                      data-session-id={encodeURIComponent(session.id)}
                      disabled={busyId !== null || uncertain}
                      onClick={() => { resetDeleteConfirm(); void restore(session); }}
                    >
                      {isRestoring ? "还原中…" : uncertain ? "待刷新核对" : "还原"}
                    </button>
                    <TrashConfirmIconButton
                      data-action="delete-archived-session"
                      data-session-id={encodeURIComponent(session.id)}
                      data-inline-confirm-id={session.id}
                      confirming={isConfirmingDelete}
                      busy={isDeleting}
                      idleLabel={`删除归档会话「${title}」`}
                      confirmLabel={`再次点击确认删除「${title}」`}
                      busyLabel="正在删除…"
                      disabled={busyId !== null || uncertain}
                      onClick={() => deleteConfirm.armOrConfirm(session.id, () => { void removeArchived(session); })}
                    />
                  </>
                );
              })()}
            </div>
          </article>
        );
      })}
      {hasMore && <button type="button" data-action="load-more-codex" disabled={loading} onClick={() => void loadMore()}>{loading ? "读取中…" : "加载更多"}</button>}
    </div>
  );
}
