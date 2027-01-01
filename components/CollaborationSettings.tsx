"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  readCachedSettingsJson,
  writeCachedSettingsJson,
} from "@/lib/settings-tab-prefetch";
import { ConfigButton } from "./SettingsUi";

export interface CollaborationQueueItem {
  title: string;
  node?: string;
  reason: string;
  resumeTask: string;
}

export interface CollaborationResourceItem {
  key: string;
  label: string;
  status: "held" | "handoff" | "unknown";
  owner?: {
    title: string;
    node?: string;
  } | null;
  queue: CollaborationQueueItem[];
  acquiredAt?: string;
  expiresAt?: string;
  lastHeartbeatAt?: string;
  remainingSeconds?: number;
  autoReleaseOnIdle?: boolean;
  ownerActive?: boolean;
  expired?: boolean;
  transportMode?: "ssh" | "http" | "shared-dir";
}

export interface CollaborationCapabilities {
  piAutoResume: boolean;
  codexAutoResume: boolean;
  scope: string;
  enforcement: string;
  leaseTtlSeconds?: number;
  idleAutoReleaseSeconds?: number;
  odooTransport?: "ssh" | "http" | "shared-dir" | "unconfigured";
  manualReleaseSupported?: boolean;
}

export interface CollaborationResponse {
  capabilities: CollaborationCapabilities;
  resources: CollaborationResourceItem[];
  updatedAt: string;
  instanceLabel: string;
}

/**
 * 格式化会话标题，严格杜绝内部 sessionID / UUID / S编号泄露。
 * 契约要求：不得用内部 sessionID/编号 fallback，使用“未命名会话（标题尚未生成）”等明确占位。
 */
export function formatSessionTitle(title: unknown): string {
  if (typeof title !== "string") return "未命名会话（标题尚未生成）";
  const trimmed = title.trim();
  if (!trimmed) return "未命名会话（标题尚未生成）";
  const isUuid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(trimmed);
  const isHexId = /^[0-9a-fA-F]{16,}$/.test(trimmed);
  const isInternalShortId = /^S\d+$/i.test(trimmed);
  if (isUuid || isHexId || isInternalShortId) {
    return "未命名会话（标题尚未生成）";
  }
  return trimmed;
}

export function formatTimestamp(isoString: unknown): string {
  if (typeof isoString !== "string" || !isoString) return "-";
  try {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return isoString;
    return date.toLocaleString("zh-CN", {
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return isoString;
  }
}

export function formatTransportLabel(transport: unknown): string {
  if (transport === "http") return "HTTP 免 SSH";
  if (transport === "shared-dir") return "共享卷免 SSH";
  if (transport === "ssh") return "SSH 通道";
  return "未配置";
}

export function formatRemainingLease(
  resource: Pick<CollaborationResourceItem, "expiresAt" | "remainingSeconds" | "expired">,
  referenceTimeMs?: number,
): string {
  if (resource.expired === true || resource.remainingSeconds === 0) {
    return "已过期（可清理或释放）";
  }

  let seconds: number | undefined;
  if (typeof resource.remainingSeconds === "number" && Number.isFinite(resource.remainingSeconds)) {
    seconds = Math.max(0, Math.floor(resource.remainingSeconds));
  } else if (typeof resource.expiresAt === "string" && resource.expiresAt) {
    const expiresMs = Date.parse(resource.expiresAt);
    if (Number.isFinite(expiresMs) && typeof referenceTimeMs === "number" && Number.isFinite(referenceTimeMs)) {
      seconds = Math.max(0, Math.floor((expiresMs - referenceTimeMs) / 1000));
    }
  }

  if (seconds === undefined) return "未设置租约";
  if (seconds <= 0) return "已过期（可清理或释放）";
  const mins = Math.floor(seconds / 60);
  const remSecs = seconds % 60;
  return mins > 0 ? `剩余 ${mins} 分 ${remSecs} 秒` : `剩余 ${remSecs} 秒`;
}

function normalizeTransportMode(value: unknown): "ssh" | "http" | "shared-dir" | undefined {
  if (value === "ssh" || value === "http" || value === "shared-dir") return value;
  return undefined;
}

function normalizeTransportCapability(
  value: unknown,
): "ssh" | "http" | "shared-dir" | "unconfigured" | undefined {
  if (value === "ssh" || value === "http" || value === "shared-dir" || value === "unconfigured") {
    return value;
  }
  return undefined;
}

function parseCollaborationData(data: unknown): CollaborationResponse {
  if (!data || typeof data !== "object") {
    throw new Error("协作服务返回的数据格式无效。");
  }
  const obj = data as Partial<CollaborationResponse>;
  const caps = obj.capabilities;
  if (!caps || typeof caps !== "object") {
    throw new Error("缺少 capabilities 声明。");
  }
  if (!Array.isArray(obj.resources)) {
    throw new Error("缺少 resources 列表。");
  }
  const odooTransport = normalizeTransportCapability(caps.odooTransport);
  return {
    capabilities: {
      piAutoResume: Boolean(caps.piAutoResume),
      codexAutoResume: Boolean(caps.codexAutoResume),
      scope: typeof caps.scope === "string" ? caps.scope : "instance",
      enforcement: typeof caps.enforcement === "string" ? caps.enforcement : "cooperative",
      leaseTtlSeconds:
        typeof caps.leaseTtlSeconds === "number" && Number.isFinite(caps.leaseTtlSeconds)
          ? caps.leaseTtlSeconds
          : undefined,
      idleAutoReleaseSeconds:
        typeof caps.idleAutoReleaseSeconds === "number" && Number.isFinite(caps.idleAutoReleaseSeconds)
          ? caps.idleAutoReleaseSeconds
          : undefined,
      ...(odooTransport ? { odooTransport } : {}),
      manualReleaseSupported:
        typeof caps.manualReleaseSupported === "boolean" ? caps.manualReleaseSupported : true,
    },
    resources: obj.resources.map((item) => {
      const res = (item ?? {}) as Partial<CollaborationResourceItem>;
      const ownerObj = res.owner && typeof res.owner === "object" ? res.owner : null;
      const resStatus = res.status === "handoff" ? "handoff" : res.status === "unknown" ? "unknown" : "held";
      const transportMode = normalizeTransportMode(res.transportMode);
      return {
        key: typeof res.key === "string" ? res.key : "",
        label: typeof res.label === "string" ? res.label : (typeof res.key === "string" ? res.key : "未命名资源"),
        status: resStatus,
        owner: ownerObj
          ? {
              title: typeof ownerObj.title === "string" ? ownerObj.title : "",
              node: typeof ownerObj.node === "string" ? ownerObj.node : undefined,
            }
          : null,
        queue: Array.isArray(res.queue)
          ? res.queue.map((q) => {
              const queueItem = (q ?? {}) as Partial<CollaborationQueueItem>;
              return {
                title: typeof queueItem.title === "string" ? queueItem.title : "",
                node: typeof queueItem.node === "string" ? queueItem.node : undefined,
                reason: typeof queueItem.reason === "string" ? queueItem.reason : "",
                resumeTask: typeof queueItem.resumeTask === "string" ? queueItem.resumeTask : "",
              };
            })
          : [],
        acquiredAt: typeof res.acquiredAt === "string" ? res.acquiredAt : undefined,
        expiresAt: typeof res.expiresAt === "string" ? res.expiresAt : undefined,
        lastHeartbeatAt: typeof res.lastHeartbeatAt === "string" ? res.lastHeartbeatAt : undefined,
        remainingSeconds:
          typeof res.remainingSeconds === "number" && Number.isFinite(res.remainingSeconds)
            ? res.remainingSeconds
            : undefined,
        autoReleaseOnIdle: typeof res.autoReleaseOnIdle === "boolean" ? res.autoReleaseOnIdle : undefined,
        ownerActive: typeof res.ownerActive === "boolean" ? res.ownerActive : undefined,
        expired: typeof res.expired === "boolean" ? res.expired : undefined,
        ...(transportMode ? { transportMode } : {}),
      };
    }),
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString(),
    instanceLabel: typeof obj.instanceLabel === "string" ? obj.instanceLabel : "当前实例",
  };
}

export function CollaborationSettings() {
  const [initialCachedCollab] = useState(() => {
    const raw = readCachedSettingsJson<unknown>("/api/collaboration");
    if (!raw) return null;
    try {
      return parseCollaborationData(raw);
    } catch {
      return null;
    }
  });
  const [data, setData] = useState<CollaborationResponse | null>(() => initialCachedCollab);
  const [fetchedAtMs, setFetchedAtMs] = useState<number>(() => (initialCachedCollab ? Date.now() : 0));
  const [loading, setLoading] = useState(() => !initialCachedCollab);
  const [error, setError] = useState<string | null>(null);
  const [refreshIndex, setRefreshIndex] = useState(0);
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const mountedRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const actionAbortRef = useRef<AbortController | null>(null);

  const loadData = useCallback(() => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setError(null);
    setActionError(null);
    setActionNotice(null);
    setConfirmingKey(null);

    void fetch("/api/collaboration", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const errDetail = body && typeof body === "object" && "error" in body && typeof body.error === "string"
            ? body.error
            : `读取协作接力状态失败（HTTP ${response.status}）。`;
          throw new Error(errDetail);
        }
        return parseCollaborationData(body);
      })
      .then((parsed) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        writeCachedSettingsJson("/api/collaboration", parsed);
        setData(parsed);
        setFetchedAtMs(Date.now());
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setError(err instanceof Error ? err.message : "读取协作接力状态失败。");
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadData();

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      actionAbortRef.current?.abort();
      actionAbortRef.current = null;
    };
  }, [loadData, refreshIndex]);

  const handleRefresh = useCallback(() => {
    setRefreshIndex((idx) => idx + 1);
  }, []);

  const runMutation = useCallback(
    async (pendingKey: string, payload: Record<string, unknown>, successFormatter: (freedCount: number) => string) => {
      actionAbortRef.current?.abort();
      const controller = new AbortController();
      actionAbortRef.current = controller;

      setActionPending(pendingKey);
      setActionError(null);
      setActionNotice(null);

      try {
        const response = await fetch("/api/collaboration", {
          method: "POST",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const errDetail =
            body && typeof body === "object" && "error" in body && typeof body.error === "string"
              ? body.error
              : `协作锁操作失败（HTTP ${response.status}）。`;
          throw new Error(errDetail);
        }
        const record = body as { freedResources?: unknown; status?: unknown };
        const parsedStatus = parseCollaborationData(record?.status);
        if (controller.signal.aborted || !mountedRef.current) return;
        const freedCount = Array.isArray(record?.freedResources) ? record.freedResources.length : 0;
        setData(parsedStatus);
        setFetchedAtMs(Date.now());
        setError(null);
        setConfirmingKey(null);
        setActionNotice(successFormatter(freedCount));
      } catch (err: unknown) {
        if (controller.signal.aborted || !mountedRef.current) return;
        setActionError(err instanceof Error ? err.message : "执行协作锁操作失败。");
      } finally {
        if (!controller.signal.aborted && mountedRef.current) {
          setActionPending(null);
        }
      }
    },
    [],
  );

  const handleReapExpired = useCallback(() => {
    void runMutation(
      "reap_expired",
      { action: "reap_expired" },
      (freedCount) => (freedCount > 0 ? `已清理 ${freedCount} 项过期锁并刷新队列状态。` : "当前没有已过期的协作锁需要清理。"),
    );
  }, [runMutation]);

  const handleForceRelease = useCallback(
    (resourceKey: string) => {
      void runMutation(
        resourceKey,
        { action: "force_release", key: resourceKey, reason: "管理员在协作面板确认强制释放" },
        (freedCount) => (freedCount > 0 ? `已强制释放资源锁（${freedCount} 项）并通知等待会话。` : "资源锁已释放或当前已空闲。"),
      );
    },
    [runMutation],
  );

  const leaseMinutes = Math.max(1, Math.round((data?.capabilities.leaseTtlSeconds ?? 900) / 60));
  const idleMinutes = Math.max(1, Math.round((data?.capabilities.idleAutoReleaseSeconds ?? 120) / 60));
  const odooTransport = data?.capabilities.odooTransport;

  return (
    <section className="settings-general settings-general-section settings-collaboration-panel" aria-labelledby="collaboration-title">
      <div className="settings-collaboration-header">
        <div>
          <h2 id="collaboration-title" className="settings-collaboration-title">协作接力</h2>
          <p className="settings-collaboration-subtitle">
            查看通用资源及已配置的 Odoo 共享资源持有状态、短租约剩余时长、等待队列与安全解锁操作。
          </p>
        </div>
        <div className="settings-collaboration-actions">
          <ConfigButton
            variant="secondary"
            disabled={loading || actionPending !== null}
            onClick={handleReapExpired}
          >
            {actionPending === "reap_expired" ? "清理中..." : "清理过期锁"}
          </ConfigButton>
          <ConfigButton
            variant="secondary"
            disabled={loading || actionPending !== null}
            onClick={handleRefresh}
          >
            {loading ? "刷新中..." : "刷新状态"}
          </ConfigButton>
        </div>
      </div>

      {/* 机制提示卡片：合作型互斥、短租约自动回收、Worktree 并行建议、Pi自动续做、Codex支持与传输模式 */}
      <div className="settings-collaboration-banner" role="region" aria-label="协作机制提示">
        <div className="settings-collaboration-banner-title">
          <span>协作方式</span>
          <div className="settings-collaboration-banner-pills">
            {odooTransport && (
              <span className="settings-collaboration-pill is-transport">
                Odoo 传输: {formatTransportLabel(odooTransport)}
              </span>
            )}
            {data?.instanceLabel && (
              <span className="settings-collaboration-pill">实例: {data.instanceLabel}</span>
            )}
          </div>
        </div>
        <ul className="settings-collaboration-banner-list">
          <li>
            <strong>合作型互斥：</strong>按资源互斥协作；未接入协议的外部脚本不在保护范围。
          </li>
          <li>
            <strong>短租约与自动回收：</strong>默认租约 TTL 为 {leaseMinutes} 分钟，会话运行期间自动心跳续租；进入闲置（约 {idleMinutes} 分钟宽限）或超时后会自动回收释放。
          </li>
          <li>
            <strong>并行开发建议：</strong>多会话并行改码请优先使用 Git Worktree 隔离工作目录，仅在共享环境部署窗口使用短租约自动回收锁。
          </li>
          <li>
            <strong>Pi 自动接力：</strong>仅唤醒已获授且配置了续做目标的原会话。等待不调用模型；实际续做会消耗模型 Token。
          </li>
          <li>
            <strong>边界与限制：</strong>Codex 执行端暂不支持自动唤醒；通用锁仅限本实例，Odoo 插件锁按局域网配置共享。
          </li>
        </ul>
      </div>

      {actionError && (
        <div className="settings-collaboration-feedback is-error" role="status">
          {actionError}
        </div>
      )}

      {actionNotice && !actionError && (
        <div className="settings-collaboration-feedback is-success" role="status">
          {actionNotice}
        </div>
      )}

      {/* 状态分流展示：错误态、加载态、空态、成功内容态 */}
      {error && (
        <div className="settings-collaboration-alert" role="alert">
          <div className="settings-collaboration-alert-title">状态加载受阻</div>
          <p className="settings-collaboration-alert-message">{error}</p>
          <ConfigButton variant="secondary" onClick={handleRefresh}>
            重试加载
          </ConfigButton>
        </div>
      )}

      {loading && !data && (
        <div className="settings-collaboration-loading" role="status" aria-busy="true">
          <div className="settings-loading-skeleton" aria-hidden="true">
            <div /><div /><div />
          </div>
          <p className="settings-collaboration-loading-text">正在查询协作资源与等待队列...</p>
        </div>
      )}

      {data && !error && !loading && data.resources.length === 0 && (
        <div className="settings-collaboration-empty" role="status">
          <div className="settings-collaboration-empty-badge">空闲就绪</div>
          <h3 className="settings-collaboration-empty-title">暂无已登记的资源占用</h3>
          <p className="settings-collaboration-empty-desc">
            当前没有已登记的占用或排队任务；未接入协作协议的外部操作不在此列表中。
          </p>
          <div className="settings-collaboration-meta">
            最后更新：{formatTimestamp(data.updatedAt)}
          </div>
        </div>
      )}

      {data && !error && !loading && data.resources.length > 0 && (
        <div className="settings-collaboration-list" role="feed" aria-label="协作资源列表">
          {data.resources.map((resource) => {
            const isHeld = resource.status === "held";
            const isHandoff = resource.status === "handoff";
            const ownerTitle = formatSessionTitle(resource.owner?.title);
            const ownerDisplay = resource.owner?.node
              ? `[${resource.owner.node}] ${ownerTitle}`
              : ownerTitle;
            const queueCount = resource.queue.length;
            const canForceRelease =
              resource.key !== "odoo:authority_status" &&
              data.capabilities.manualReleaseSupported !== false;
            const isConfirming = confirmingKey === resource.key;
            const remainingText = formatRemainingLease(resource, fetchedAtMs);

            return (
              <div key={resource.key} className="settings-collaboration-card">
                <div className="settings-collaboration-card-head">
                  <div className="settings-collaboration-card-label-row">
                    <strong className="settings-collaboration-resource-name">{resource.label}</strong>
                    <code className="settings-collaboration-resource-key">{resource.key}</code>
                    {resource.transportMode && (
                      <span className="settings-collaboration-pill is-transport">
                        {formatTransportLabel(resource.transportMode)}
                      </span>
                    )}
                  </div>
                  <div className="settings-collaboration-card-badges">
                    {resource.status !== "unknown" && (
                      <span
                        className={`settings-collaboration-owner-badge ${
                          resource.ownerActive === true
                            ? "is-active"
                            : resource.ownerActive === false
                              ? "is-idle"
                              : "is-unknown"
                        }`}
                      >
                        {resource.ownerActive === true
                          ? "运行中"
                          : resource.ownerActive === false
                            ? "已空闲"
                            : "状态待核验"}
                      </span>
                    )}
                    <span
                      className={`settings-collaboration-status-badge ${
                        isHeld ? "is-held" : isHandoff ? "is-handoff" : "is-unknown"
                      }`}
                    >
                      {isHeld ? "已持有独占锁" : isHandoff ? "接力交接中" : "状态待确认/异常"}
                    </span>
                  </div>
                </div>

                <div className="settings-collaboration-owner-box">
                  <div className="settings-collaboration-field-label">当前持有会话：</div>
                  <div className="settings-collaboration-field-value is-owner">
                    {ownerDisplay}
                  </div>
                </div>

                {resource.status !== "unknown" && (
                  <div className="settings-collaboration-lease-meta">
                    <span>租约剩余：{remainingText}</span>
                    {resource.lastHeartbeatAt && (
                      <span>最近心跳：{formatTimestamp(resource.lastHeartbeatAt)}</span>
                    )}
                    {resource.expiresAt && (
                      <span>到期时间：{formatTimestamp(resource.expiresAt)}</span>
                    )}
                    {resource.autoReleaseOnIdle !== undefined && (
                      <span>{resource.autoReleaseOnIdle ? "闲置自动回收" : "需显式释放"}</span>
                    )}
                  </div>
                )}

                {canForceRelease && (
                  <div className="settings-collaboration-card-actions">
                    {!isConfirming ? (
                      <ConfigButton
                        variant="secondary"
                        size="small"
                        disabled={actionPending !== null}
                        onClick={() => setConfirmingKey(resource.key)}
                      >
                        释放锁
                      </ConfigButton>
                    ) : (
                      <div
                        className="settings-collaboration-confirm-box"
                        role="region"
                        aria-label={`确认释放 ${resource.label}`}
                      >
                        <p
                          className={`settings-collaboration-confirm-warning ${
                            resource.ownerActive ? "is-active" : "is-idle"
                          }`}
                        >
                          {resource.ownerActive
                            ? "该会话仍在运行，强制释放可能导致并行冲突。请确认对方已卡死或确需接管后再操作。"
                            : "持有会话当前未在运行，安全可释放。"}
                        </p>
                        <div className="settings-collaboration-confirm-buttons">
                          <ConfigButton
                            variant="danger"
                            size="small"
                            disabled={actionPending !== null}
                            onClick={() => handleForceRelease(resource.key)}
                          >
                            {actionPending === resource.key ? "释放中..." : "确认强制释放"}
                          </ConfigButton>
                          <ConfigButton
                            variant="secondary"
                            size="small"
                            disabled={actionPending !== null}
                            onClick={() => setConfirmingKey(null)}
                          >
                            取消
                          </ConfigButton>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="settings-collaboration-queue-section">
                  <div className="settings-collaboration-queue-head">
                    <span className="settings-collaboration-queue-title">
                      等待接力队列（{queueCount} 个会话）
                    </span>
                  </div>

                  {queueCount === 0 ? (
                    <div className="settings-collaboration-queue-empty">
                      无排队会话，释放后直接就绪
                    </div>
                  ) : (
                    <ol className="settings-collaboration-queue-list">
                      {resource.queue.map((item, index) => {
                        const queueTitle = formatSessionTitle(item.title);
                        const queueDisplay = item.node
                          ? `[${item.node}] ${queueTitle}`
                          : queueTitle;
                        return (
                          <li key={index} className="settings-collaboration-queue-item">
                            <div className="settings-collaboration-queue-order">#{index + 1}</div>
                            <div className="settings-collaboration-queue-content">
                              <div className="settings-collaboration-queue-session">
                                <span className="settings-collaboration-queue-label">排队会话：</span>
                                <span className="settings-collaboration-queue-val font-semibold">{queueDisplay}</span>
                              </div>
                              <div className="settings-collaboration-queue-reason">
                                <span className="settings-collaboration-queue-label">等待原因：</span>
                                <span className="settings-collaboration-queue-val">{item.reason || "未注明"}</span>
                              </div>
                              <div className="settings-collaboration-queue-task">
                                <span className="settings-collaboration-queue-label">接力目标：</span>
                                <span className="settings-collaboration-queue-val">{item.resumeTask || "未注明"}</span>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
              </div>
            );
          })}

          <div className="settings-collaboration-footer-info">
            <span>实例标签: {data.instanceLabel}</span>
            <span>·</span>
            <span>更新时间: {formatTimestamp(data.updatedAt)}</span>
            {loading && <span>（正在刷新...）</span>}
          </div>
        </div>
      )}
    </section>
  );
}
