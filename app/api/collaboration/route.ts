import { NextResponse } from "next/server";
import { getCollaborationStore, sanitizeSessionTitle } from "@/lib/collaboration-store";
import { getCollaborationDispatcher, getCollaborationSessionConsumers } from "@/lib/collaboration-runtime";
import { resolveOdooLanClient } from "@/lib/odoo-lan-service";
import { getOdooLanDispatcher, getOdooLanSessionConsumers } from "@/lib/odoo-lan-runtime";
import { sanitizeError } from "@/lib/lock-handoff-dispatcher";
import { getRpcSession } from "@/lib/rpc-manager";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";
import type { OdooLanClient, OdooLanSnapshot } from "@/lib/odoo-lan-types";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_POST_BODY_BYTES = 16 * 1024;
const ALLOWED_POST_KEYS = new Set(["action", "key", "reason"]);
const DEFAULT_LEASE_TTL_SECONDS = 15 * 60;
const DEFAULT_IDLE_AUTO_RELEASE_SECONDS = 120;
const ODOO_STATUS_TIMEOUT_MS = 2000;

type OdooTransportMode = "ssh" | "http" | "shared-dir";
type OdooTransportCapability = OdooTransportMode | "unconfigured";

interface CollaborationQueueItemDto {
  title: string;
  node?: string;
  reason?: string;
  resumeTask?: string;
}

interface CollaborationResourceItemDto {
  key: string;
  label: string;
  status: "held" | "handoff" | "unknown";
  owner?: {
    title: string;
    node?: string;
  };
  queue: CollaborationQueueItemDto[];
  acquiredAt?: string;
  expiresAt?: string;
  lastHeartbeatAt?: string;
  remainingSeconds?: number;
  autoReleaseOnIdle?: boolean;
  ownerActive?: boolean;
  expired?: boolean;
  transportMode?: OdooTransportMode;
}

interface CollaborationCapabilitiesDto {
  piAutoResume: boolean;
  codexAutoResume: boolean;
  scope: string;
  enforcement: string;
  leaseTtlSeconds?: number;
  idleAutoReleaseSeconds?: number;
  odooTransport?: OdooTransportCapability;
  manualReleaseSupported?: boolean;
}

interface CollaborationPublicStatusDto {
  capabilities: CollaborationCapabilitiesDto;
  resources: CollaborationResourceItemDto[];
  updatedAt: string;
  instanceLabel: string;
}

interface PublicStatusOptions {
  isSessionActive?: (sessionId: string) => boolean;
  nowMs?: number;
}

interface StoreForceReleaseResult {
  status?: string;
  freedResources?: string[];
}

interface StoreReapExpiredResult {
  reapedResources?: string[];
}

interface StoreWithLeaseOps {
  stateFile: string;
  getPublicStatus: (instanceLabel: string, options?: PublicStatusOptions) => CollaborationPublicStatusDto;
  forceRelease?: (params: { resourceKey: string; reason?: string }) => Promise<StoreForceReleaseResult>;
  forceReleaseSync?: (params: { resourceKey: string; reason?: string }) => StoreForceReleaseResult;
  reapExpired?: (nowMs?: number) => Promise<StoreReapExpiredResult>;
  reapExpiredSync?: (nowMs?: number) => StoreReapExpiredResult;
}

interface OdooLanLeaseMetadata {
  acquiredAt?: string;
  expiresAt?: string;
  lastHeartbeatAt?: string;
  autoReleaseOnIdle?: boolean;
  ownerActive?: boolean;
}

interface OdooLanClientWithTransport extends Omit<OdooLanClient, "transportMode" | "request"> {
  readonly transportMode?: OdooTransportCapability;
  request: (command: Record<string, unknown>) => Promise<unknown>;
}

interface OdooServiceWithForceRelease {
  forceReleaseOdooLanResource?: (resource: string, reason?: string) => Promise<unknown>;
}

function jsonResponse(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function isLocalSessionActive(sessionId: string): boolean {
  if (!sessionId) return false;
  try {
    const session = getRpcSession(sessionId) as
      | { isAlive?: () => boolean; isRunning?: () => boolean }
      | undefined;
    return Boolean(session?.isAlive?.() && session?.isRunning?.());
  } catch {
    return false;
  }
}

function normalizeTransportMode(value: unknown): OdooTransportMode | undefined {
  if (value === "ssh" || value === "http" || value === "shared-dir") {
    return value;
  }
  return undefined;
}

function computeLeaseTiming(
  meta: OdooLanLeaseMetadata | undefined,
  nowMs: number,
): {
  acquiredAt?: string;
  expiresAt?: string;
  lastHeartbeatAt?: string;
  remainingSeconds?: number;
  autoReleaseOnIdle?: boolean;
  expired?: boolean;
} {
  const acquiredAt = typeof meta?.acquiredAt === "string" && meta.acquiredAt ? meta.acquiredAt : undefined;
  const expiresAt = typeof meta?.expiresAt === "string" && meta.expiresAt ? meta.expiresAt : undefined;
  const lastHeartbeatAt =
    typeof meta?.lastHeartbeatAt === "string" && meta.lastHeartbeatAt ? meta.lastHeartbeatAt : undefined;
  const autoReleaseOnIdle =
    typeof meta?.autoReleaseOnIdle === "boolean" ? meta.autoReleaseOnIdle : undefined;

  let remainingSeconds: number | undefined;
  let expired: boolean | undefined;
  if (expiresAt) {
    const expiresMs = Date.parse(expiresAt);
    if (Number.isFinite(expiresMs)) {
      remainingSeconds = Math.max(0, Math.floor((expiresMs - nowMs) / 1000));
      expired = expiresMs <= nowMs;
    }
  }

  return {
    ...(acquiredAt ? { acquiredAt } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    ...(lastHeartbeatAt ? { lastHeartbeatAt } : {}),
    ...(remainingSeconds !== undefined ? { remainingSeconds } : {}),
    ...(autoReleaseOnIdle !== undefined ? { autoReleaseOnIdle } : {}),
    ...(expired !== undefined ? { expired } : {}),
  };
}

function sanitizePublicResource(raw: CollaborationResourceItemDto): CollaborationResourceItemDto {
  const cleanQueue: CollaborationQueueItemDto[] = Array.isArray(raw.queue)
    ? raw.queue.map((q) => ({
        title: sanitizeSessionTitle(q?.title),
        ...(typeof q?.node === "string" && q.node ? { node: q.node } : {}),
        ...(typeof q?.reason === "string" ? { reason: q.reason } : {}),
        ...(typeof q?.resumeTask === "string" ? { resumeTask: q.resumeTask } : {}),
      }))
    : [];

  return {
    key: raw.key,
    label: raw.label,
    status: raw.status,
    ...(raw.owner
      ? {
          owner: {
            title: sanitizeSessionTitle(raw.owner.title),
            ...(typeof raw.owner.node === "string" && raw.owner.node ? { node: raw.owner.node } : {}),
          },
        }
      : {}),
    queue: cleanQueue,
    ...(typeof raw.acquiredAt === "string" ? { acquiredAt: raw.acquiredAt } : {}),
    ...(typeof raw.expiresAt === "string" ? { expiresAt: raw.expiresAt } : {}),
    ...(typeof raw.lastHeartbeatAt === "string" ? { lastHeartbeatAt: raw.lastHeartbeatAt } : {}),
    ...(typeof raw.remainingSeconds === "number" ? { remainingSeconds: raw.remainingSeconds } : {}),
    ...(typeof raw.autoReleaseOnIdle === "boolean" ? { autoReleaseOnIdle: raw.autoReleaseOnIdle } : {}),
    ...(typeof raw.ownerActive === "boolean" ? { ownerActive: raw.ownerActive } : {}),
    ...(typeof raw.expired === "boolean" ? { expired: raw.expired } : {}),
    ...(raw.transportMode ? { transportMode: raw.transportMode } : {}),
  };
}

function drainLocalCollaborationConsumers(stateFile: string): void {
  try {
    for (const consumer of getCollaborationSessionConsumers(stateFile).values()) {
      consumer.drain?.();
    }
  } catch {
    // 消费端唤醒异常不阻断解锁响应
  }
  try {
    void getCollaborationDispatcher()?.triggerScan().catch(() => {});
  } catch {
    // 调度器触发失败不阻断解锁响应
  }
}

function drainOdooCollaborationConsumers(): void {
  try {
    for (const consumer of getOdooLanSessionConsumers().values()) {
      consumer.drain?.();
    }
  } catch {
    // 消费端唤醒异常不阻断解锁响应
  }
  try {
    void getOdooLanDispatcher()?.triggerScan().catch(() => {});
  } catch {
    // 调度器触发失败不阻断解锁响应
  }
}

async function fetchOdooSnapshotWithTimeout(client: OdooLanClientWithTransport): Promise<OdooLanSnapshot> {
  return await Promise.race([
    client.status(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Odoo 权威节点状态查询超时")), ODOO_STATUS_TIMEOUT_MS),
    ),
  ]);
}

async function buildPublicCollaborationStatus(options?: {
  preferFreshOdoo?: boolean;
}): Promise<CollaborationPublicStatusDto> {
  const store = getCollaborationStore();
  const storeExt = store as unknown as StoreWithLeaseOps;
  const port = process.env.PORT || "30141";
  const instanceLabel = process.env.PI_INSTANCE_LABEL || `Agent Web Plus (${port})`;
  const nowMs = Date.now();
  const rawStatus = storeExt.getPublicStatus(instanceLabel, {
    isSessionActive: isLocalSessionActive,
    nowMs,
  });

  const resources: CollaborationResourceItemDto[] = (rawStatus.resources || []).map(sanitizePublicResource);

  // 聚合 LAN Odoo 业务锁：契约要求坏配置/断线必须作为 unknown 传播，绝不能伪装为绿空
  let odooClient: OdooLanClientWithTransport | undefined;
  let configError: string | undefined;
  try {
    odooClient = (await resolveOdooLanClient()) as unknown as OdooLanClientWithTransport | undefined;
  } catch (err) {
    configError = err instanceof Error ? err.message : String(err);
  }

  let odooTransport: OdooTransportCapability = "unconfigured";

  if (configError) {
    resources.push({
      key: "odoo:authority_status",
      label: "Odoo LAN 权威节点",
      status: "unknown",
      owner: {
        title: `[配置异常: ${sanitizeError(configError)}]`,
      },
      queue: [],
    });
  } else if (odooClient && odooClient.isConfigured()) {
    const clientMode = normalizeTransportMode(odooClient.transportMode) ?? "ssh";
    odooTransport = clientMode;

    let odooSnapshot: OdooLanSnapshot | undefined;
    let odooError: string | undefined;

    try {
      odooSnapshot = options?.preferFreshOdoo ? undefined : odooClient.getCachedSnapshot();
      if (!odooSnapshot) {
        odooSnapshot = await fetchOdooSnapshotWithTimeout(odooClient);
      }
    } catch (err) {
      odooError = err instanceof Error ? err.message : String(err);
    }

    if (odooError || !odooSnapshot) {
      resources.push({
        key: "odoo:authority_status",
        label: "Odoo LAN 权威节点",
        status: "unknown",
        owner: {
          title: `[连接异常: ${sanitizeError(odooError || "状态未就绪")}]`,
        },
        queue: [],
        transportMode: clientMode,
      });
    } else {
      for (const res of odooSnapshot.resources || []) {
        const isHeld = res.status === "held";
        const isHandoff = res.status === "handoff";
        const resStatus: "held" | "handoff" | "unknown" = isHeld ? "held" : isHandoff ? "handoff" : "unknown";

        const holder = isHeld ? res.owner : isHandoff ? res.handoff : undefined;
        const holderMeta = holder as (typeof holder & OdooLanLeaseMetadata) | undefined;

        let ownerTitle = "";
        let ownerNode = "";
        if (holder) {
          ownerTitle = sanitizeSessionTitle(holder.sessionName);
          ownerNode = holder.instanceLabel || holder.instanceId || "";
        }

        // 契约铁律：公开 DTO 绝不泄露 token、generation、PID、sessionId、handoffId 或 queueId
        const queue: CollaborationQueueItemDto[] = (res.queue || []).map((q) => ({
          title: sanitizeSessionTitle(q.sessionName),
          node: q.instanceLabel || q.instanceId || "",
          reason: q.reason || "",
          resumeTask: q.resumeTask || "",
        }));

        const ownerActive =
          holder &&
          holder.instanceId === odooClient.instanceId &&
          typeof holder.sessionId === "string"
            ? isLocalSessionActive(holder.sessionId)
            : typeof holderMeta?.ownerActive === "boolean"
              ? holderMeta.ownerActive
              : undefined;

        const leaseTiming = computeLeaseTiming(holderMeta, nowMs);

        resources.push({
          key: `odoo:${res.resource}`,
          label: `Odoo: ${res.resource}`,
          status: resStatus,
          ...(ownerTitle ? { owner: { title: ownerTitle, node: ownerNode } } : {}),
          queue,
          ...leaseTiming,
          ...(ownerActive !== undefined ? { ownerActive } : {}),
          transportMode: clientMode,
        });
      }
    }
  }

  return {
    capabilities: {
      piAutoResume: Boolean(rawStatus.capabilities?.piAutoResume ?? true),
      codexAutoResume: Boolean(rawStatus.capabilities?.codexAutoResume ?? false),
      scope: rawStatus.capabilities?.scope || "instance",
      enforcement: rawStatus.capabilities?.enforcement || "cooperative",
      leaseTtlSeconds: rawStatus.capabilities?.leaseTtlSeconds ?? DEFAULT_LEASE_TTL_SECONDS,
      idleAutoReleaseSeconds:
        rawStatus.capabilities?.idleAutoReleaseSeconds ?? DEFAULT_IDLE_AUTO_RELEASE_SECONDS,
      odooTransport,
      manualReleaseSupported: rawStatus.capabilities?.manualReleaseSupported ?? true,
    },
    resources,
    updatedAt: rawStatus.updatedAt,
    instanceLabel: rawStatus.instanceLabel,
  };
}

export async function GET(req: Request): Promise<NextResponse> {
  try {
    const status = await buildPublicCollaborationStatus();
    const webUser = resolveRequestWebUser(req);
    if (webUser?.role === "member") {
      const redacted: CollaborationPublicStatusDto = {
        ...status,
        resources: status.resources.map((res) => ({
          ...res,
          ...(res.owner ? { owner: { title: "其他会话占用中", ...(res.owner.node ? { node: res.owner.node } : {}) } } : {}),
          queue: res.queue.map((item) => ({
            title: "排队等待中",
            ...(item.node ? { node: item.node } : {}),
          })),
        })),
      };
      return jsonResponse(redacted, 200);
    }
    return jsonResponse(status, 200);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[api/collaboration] 状态读取失败(fail-closed):", sanitizeError(msg));
    return jsonResponse({ error: "协作状态存储损坏或不可用，拒绝读取" }, 503);
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return jsonResponse({ error: "请求来源不受信任" }, 403);
  }
  if (!hasJsonContentType(req)) {
    return jsonResponse({ error: "请使用 JSON 格式请求" }, 415);
  }

  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_POST_BODY_BYTES) {
      return jsonResponse({ error: "请求体过大" }, 413);
    }
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return jsonResponse({ error: "请求体读取失败" }, 400);
  }
  if (!rawBody || Buffer.byteLength(rawBody, "utf8") > MAX_POST_BODY_BYTES) {
    return jsonResponse({ error: "请求体为空或超出大小限制" }, 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "请求体不是有效的 JSON" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return jsonResponse({ error: "请求体必须为 JSON 对象" }, 400);
  }

  const body = parsed as Record<string, unknown>;
  const bodyKeys = Object.keys(body);
  if (bodyKeys.length === 0 || bodyKeys.some((k) => !ALLOWED_POST_KEYS.has(k))) {
    return jsonResponse({ error: "请求体包含不支持的字段" }, 400);
  }

  const action = body.action;
  if (action !== "reap_expired" && action !== "force_release") {
    return jsonResponse({ error: "不支持的操作类型，仅支持 reap_expired 或 force_release" }, 400);
  }

  const store = getCollaborationStore();
  const storeExt = store as unknown as StoreWithLeaseOps;

  if (action === "reap_expired") {
    if (body.key !== undefined || body.reason !== undefined) {
      return jsonResponse({ error: "reap_expired 操作不接受 key 或 reason 参数" }, 400);
    }

    const freedResources: string[] = [];
    try {
      if (typeof storeExt.reapExpired === "function") {
        const res = await storeExt.reapExpired();
        if (Array.isArray(res?.reapedResources)) {
          freedResources.push(...res.reapedResources);
        }
      } else if (typeof storeExt.reapExpiredSync === "function") {
        const res = storeExt.reapExpiredSync();
        if (Array.isArray(res?.reapedResources)) {
          freedResources.push(...res.reapedResources);
        }
      }
      if (freedResources.length > 0) {
        drainLocalCollaborationConsumers(store.stateFile);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `清理本地过期锁失败：${sanitizeError(msg)}` }, 500);
    }

    let odooClient: OdooLanClientWithTransport | undefined;
    try {
      odooClient = (await resolveOdooLanClient()) as unknown as OdooLanClientWithTransport | undefined;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `Odoo LAN 配置异常，无法清理过期锁：${sanitizeError(msg)}` }, 500);
    }

    if (odooClient && odooClient.isConfigured()) {
      try {
        const odooRes = (await odooClient.request({ action: "reap_expired" })) as
          | { freedResources?: string[]; reapedResources?: string[] }
          | undefined;
        const reaped = odooRes?.reapedResources ?? odooRes?.freedResources ?? [];
        if (Array.isArray(reaped)) {
          for (const item of reaped) {
            if (typeof item === "string" && item) {
              freedResources.push(`odoo:${item}`);
            }
          }
        }
        drainOdooCollaborationConsumers();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/unknown action|unsupported action|invalid choice/i.test(msg)) {
          try {
            await fetchOdooSnapshotWithTimeout(odooClient);
            drainOdooCollaborationConsumers();
          } catch (statusErr: unknown) {
            const statusMsg = statusErr instanceof Error ? statusErr.message : String(statusErr);
            return jsonResponse({ error: `清理 Odoo LAN 过期锁失败：${sanitizeError(statusMsg)}` }, 502);
          }
        } else {
          return jsonResponse({ error: `清理 Odoo LAN 过期锁失败：${sanitizeError(msg)}` }, 502);
        }
      }
    }

    try {
      const status = await buildPublicCollaborationStatus({ preferFreshOdoo: true });
      return jsonResponse({ ok: true, action: "reap_expired", freedResources, status }, 200);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `刷新协作状态失败：${sanitizeError(msg)}` }, 503);
    }
  }

  // action === "force_release"
  if (typeof body.key !== "string" || !body.key.trim() || body.key.length > 8192) {
    return jsonResponse({ error: "请提供有效的资源 key" }, 400);
  }
  if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 500)) {
    return jsonResponse({ error: "释放原因必须为不超过 500 字的字符串" }, 400);
  }

  const key = body.key.trim();
  const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : undefined;

  if (key === "odoo:authority_status") {
    return jsonResponse({ error: "系统虚拟状态项不支持强制释放" }, 400);
  }

  let freedResources: string[] = [];

  if (key.startsWith("odoo:")) {
    const addon = key.slice("odoo:".length).trim();
    if (!addon) {
      return jsonResponse({ error: "Odoo 资源名称不能为空" }, 400);
    }

    let odooClient: OdooLanClientWithTransport | undefined;
    try {
      odooClient = (await resolveOdooLanClient()) as unknown as OdooLanClientWithTransport | undefined;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `Odoo LAN 配置异常，无法强制释放：${sanitizeError(msg)}` }, 500);
    }

    if (!odooClient || !odooClient.isConfigured()) {
      return jsonResponse({ error: "Odoo LAN 客户端未配置或未启用，无法释放远程资源锁" }, 400);
    }

    try {
      const odooService = (await import("@/lib/odoo-lan-service")) as unknown as OdooServiceWithForceRelease;
      if (typeof odooService.forceReleaseOdooLanResource === "function") {
        await odooService.forceReleaseOdooLanResource(addon, reason || "管理员在协作面板强制释放");
      } else {
        await odooClient.request({
          action: "force_release",
          resource: addon,
          reason: reason || "管理员在协作面板强制释放",
          actor: {
            sessionId: "collaboration-ui",
            sessionName: "协作面板管理员",
            ownerPid: process.pid,
          },
        });
      }
      drainOdooCollaborationConsumers();
      freedResources = [`odoo:${addon}`];
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `强制释放 Odoo 资源锁失败：${sanitizeError(msg)}` }, 502);
    }
  } else {
    if (typeof storeExt.forceRelease !== "function" && typeof storeExt.forceReleaseSync !== "function") {
      return jsonResponse({ error: "当前存储后端暂不支持强制释放" }, 501);
    }

    try {
      const result =
        typeof storeExt.forceRelease === "function"
          ? await storeExt.forceRelease({ resourceKey: key, reason })
          : storeExt.forceReleaseSync!({ resourceKey: key, reason });
      freedResources = Array.isArray(result?.freedResources) ? result.freedResources : [];
      drainLocalCollaborationConsumers(store.stateFile);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `强制释放本地资源锁失败：${sanitizeError(msg)}` }, 400);
    }
  }

  try {
    const status = await buildPublicCollaborationStatus({ preferFreshOdoo: true });
    return jsonResponse({ ok: true, action: "force_release", freedResources, status }, 200);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return jsonResponse({ error: `释放后刷新协作状态失败：${sanitizeError(msg)}` }, 503);
  }
}
