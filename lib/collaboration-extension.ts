import type {
  ExtensionAPI,
  ExtensionContext,
  InlineExtension,
} from "@earendil-works/pi-coding-agent";
import {
  getCollaborationStore,
  type CollaborationStore,
  type CollaborationScope,
  normalizeResourceKey,
  DEFAULT_LEASE_TTL_MS,
  MIN_LEASE_TTL_MS,
  MAX_LEASE_TTL_MS,
  MAX_RESOURCES_PER_ACQUIRE,
  MAX_RESUME_TASK_LENGTH,
  MAX_REASON_LENGTH,
} from "./collaboration-store.ts";
import {
  registerCollaborationConsumer,
  getCollaborationSessionConsumers,
  resetCollaborationConsumerCancellation,
  notifyCollaborationHandoffs,
  COLLABORATION_MESSAGE_CUSTOM_TYPE,
} from "./collaboration-runtime.ts";

export const COLLABORATION_EXTENSION_NAME = "pi-web-collaboration-resource-lock";
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 60_000;
export const DEFAULT_IDLE_RELEASE_GRACE_MS = 120_000;

export interface CreateCollaborationExtensionOptions {
  agentDir?: string;
  stateFile?: string;
  idleReleaseGraceMs?: number;
  heartbeatIntervalMs?: number;
}

export interface ResourceLockToolParams {
  action: "status" | "acquire" | "release" | "renew" | "cancel";
  resources?: string[];
  scope?: "project" | "instance";
  reason?: string;
  resumeTask?: string;
  token?: string;
  generation?: number;
  queueId?: string;
  ttlMinutes?: number;
  autoReleaseOnIdle?: boolean;
}

const ResourceLockToolParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["action"],
  properties: {
    action: {
      type: "string",
      enum: ["status", "acquire", "release", "renew", "cancel"],
      description: "操作类型：status(查看状态), acquire(申请加锁/排队), release(释放持有锁), renew(心跳续租), cancel(取消排队)",
    },
    resources: {
      type: "array",
      items: { type: "string" },
      description: "资源标签列表（非空，最多8项，如 ['source_addon', 'deploy_test']）",
    },
    scope: {
      type: "string",
      enum: ["project", "instance"],
      description: "作用域：project(默认，与当前工作目录绑定) 或 instance(整机/跨目录全局)",
    },
    reason: {
      type: "string",
      description: "申请原因或加锁意图说明（最多500字符）",
    },
    resumeTask: {
      type: "string",
      description: "排队获授后自动接力执行的任务内容（最多1200字符，仅在需要排队自动续做时生效）",
    },
    token: {
      type: "string",
      description: "释放持有的锁时必须传入的有效 grant token（renew 时可选传入校验）",
    },
    generation: {
      type: "number",
      description: "释放持有的锁时必须传入的对应 generation 代际编号（renew 时可选传入校验）",
    },
    queueId: {
      type: "string",
      description: "取消排队时可选指定的排队项 ID",
    },
    ttlMinutes: {
      type: "number",
      description: "短租约时长（分钟，0.1~240，默认 15 分钟），受限于系统最小/最大租约边界",
    },
    autoReleaseOnIdle: {
      type: "boolean",
      description: "会话空闲超时后是否自动释放该锁（默认 true）",
    },
  },
};

function resolveLeaseTtlMs(ttlMinutes?: number): number {
  if (ttlMinutes === undefined) {
    return DEFAULT_LEASE_TTL_MS;
  }
  if (typeof ttlMinutes !== "number" || !Number.isFinite(ttlMinutes) || ttlMinutes <= 0) {
    throw new Error("ttlMinutes 必须为大于 0 的有限数字（范围 0.1~240 分钟）");
  }
  return Math.min(MAX_LEASE_TTL_MS, Math.max(MIN_LEASE_TTL_MS, Math.round(ttlMinutes * 60_000)));
}

export function resolveExtensionSessionId(ctx?: ExtensionContext | any): string | null {
  const sid = ctx?.sessionManager?.getSessionId?.();
  if (typeof sid === "string" && sid.trim()) {
    return sid.trim();
  }
  return null;
}

export function resolveExtensionSessionName(ctx?: ExtensionContext | any): string {
  const normalize = (value: unknown) => {
    if (typeof value !== "string") return "";
    const name = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    if (!name) return "";
    const looksLikeSessionId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name);
    if (looksLikeSessionId) return "";
    const looksLikeSNumber = /^S\d+$/i.test(name);
    if (looksLikeSNumber) return "";
    return name.slice(0, 120);
  };
  try {
    const name = normalize(ctx?.sessionManager?.getSessionName?.());
    if (name) return name;
  } catch {}
  return "未命名会话（标题尚未生成）";
}

export function createCollaborationExtension(
  options?: CreateCollaborationExtensionOptions,
): InlineExtension {
  const heartbeatIntervalMs =
    options?.heartbeatIntervalMs !== undefined
      ? Math.max(10, Math.round(options.heartbeatIntervalMs))
      : DEFAULT_HEARTBEAT_INTERVAL_MS;
  const idleReleaseGraceMs =
    options?.idleReleaseGraceMs !== undefined
      ? Math.max(0, Math.round(options.idleReleaseGraceMs))
      : DEFAULT_IDLE_RELEASE_GRACE_MS;

  return {
    name: COLLABORATION_EXTENSION_NAME,
    hidden: true,
    factory: (pi: ExtensionAPI) => {
      const store = getCollaborationStore(options);
      let isBusy = false;
      let activeSessionId: string | undefined;
      let activeCtx: ExtensionContext | any;
      let currentLeaseTtlMs = DEFAULT_LEASE_TTL_MS;
      let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
      let heartbeatInFlight = false;
      let idleReleaseTimer: ReturnType<typeof setTimeout> | undefined;
      let disposed = false;
      const settledListeners = new Set<() => void>();
      let unregisterConsumer: (() => void) | undefined;

      const getSessionHeldLockMeta = (sessionId: string): { held: boolean; autoReleaseOnIdle: boolean } => {
        try {
          const state = store.readState();
          for (const res of Object.values(state.resources)) {
            if (res.status === "held" && res.owner?.sessionId === sessionId) {
              return {
                held: true,
                autoReleaseOnIdle: res.owner.autoReleaseOnIdle !== false,
              };
            }
          }
        } catch {}
        return { held: false, autoReleaseOnIdle: false };
      };

      const cancelIdleReleaseTimer = () => {
        if (idleReleaseTimer) {
          clearTimeout(idleReleaseTimer);
          idleReleaseTimer = undefined;
        }
      };

      const stopHeartbeat = () => {
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = undefined;
        }
      };

      const startHeartbeat = () => {
        if (disposed || heartbeatTimer) return;
        heartbeatTimer = setInterval(() => {
          if (disposed || !isBusy || !activeSessionId || heartbeatInFlight) return;
          if (!getSessionHeldLockMeta(activeSessionId).held) return;
          heartbeatInFlight = true;
          void store
            .renew({ sessionId: activeSessionId, leaseTtlMs: currentLeaseTtlMs })
            .catch(() => {})
            .finally(() => {
              heartbeatInFlight = false;
            });
        }, heartbeatIntervalMs);
        heartbeatTimer.unref?.();
      };

      const scheduleIdleReleaseTimer = () => {
        cancelIdleReleaseTimer();
        if (disposed || isBusy || !activeSessionId) return;
        const meta = getSessionHeldLockMeta(activeSessionId);
        if (!meta.held || !meta.autoReleaseOnIdle) return;
        const targetSessionId = activeSessionId;
        idleReleaseTimer = setTimeout(() => {
          idleReleaseTimer = undefined;
          if (disposed || isBusy) return;
          if (typeof activeCtx?.isIdle === "function" && !activeCtx.isIdle()) return;
          void store
            .releaseBySession({
              sessionId: targetSessionId,
              onlyIfAutoRelease: true,
              reason: "idle_grace_timeout",
            })
            .then((res) => {
              if (res.releasedCount > 0) {
                notifyCollaborationHandoffs(store.stateFile, res.handoffs);
              }
            })
            .catch(() => {});
        }, idleReleaseGraceMs);
        idleReleaseTimer.unref?.();
      };

      pi.on("session_start", async (_event, ctx) => {
        disposed = false;
        activeCtx = ctx;
        const sessionId = resolveExtensionSessionId(ctx);
        if (!sessionId) return;
        activeSessionId = sessionId;

        unregisterConsumer?.();
        unregisterConsumer = registerCollaborationConsumer({
          sessionId,
          sessionName: () => resolveExtensionSessionName(ctx),
          stateFile: store.stateFile,
          isBusy: () => (typeof ctx?.isIdle === "function" ? !ctx.isIdle() : isBusy),
          onSettled: (cb) => {
            settledListeners.add(cb);
            return () => settledListeners.delete(cb);
          },
          isHandoffConsumedOnActiveBranch: (handoffId: string) => {
            try {
              const entries = (ctx?.sessionManager?.getEntries?.() || []) as Array<Record<string, any>>;
              for (const e of entries) {
                const details = e?.message?.details || e?.details;
                if (details?.handoffId === handoffId) {
                  return true;
                }
              }
            } catch {}
            return false;
          },
          sendMessage: (msg, opts) =>
            pi.sendMessage(
              {
                customType: msg.customType,
                content: msg.content,
                display: msg.display ?? true,
                details: msg.details,
              },
              opts,
            ),
        });

        // Check if there is an existing handoff on start
        const consumers = getCollaborationSessionConsumers(store.stateFile);
        consumers.get(sessionId)?.drain?.();
      });

      pi.on("agent_start", async (_event, ctx) => {
        isBusy = true;
        cancelIdleReleaseTimer();
        const sid = resolveExtensionSessionId(ctx);
        if (sid) {
          activeSessionId = sid;
          activeCtx = ctx;
        }
        startHeartbeat();
      });

      pi.on("agent_settled", async (_event, ctx) => {
        isBusy = false;
        stopHeartbeat();
        const sid = resolveExtensionSessionId(ctx);
        if (sid) {
          activeSessionId = sid;
          activeCtx = ctx;
        }
        for (const listener of Array.from(settledListeners)) {
          try {
            listener();
          } catch {}
        }
        scheduleIdleReleaseTimer();
      });

      pi.on("session_shutdown", async (_event, _ctx) => {
        // Idle wrapper destruction does NOT release business lock!
        // Only unregisters in-memory consumer and clears in-process timers;
        // business locks rely on lease TTL + idle grace timeout instead.
        disposed = true;
        stopHeartbeat();
        cancelIdleReleaseTimer();
        unregisterConsumer?.();
        unregisterConsumer = undefined;
        settledListeners.clear();
      });

      pi.registerTool({
        name: "resource_lock",
        label: "Resource Lock",
        description:
          "通用协作资源互斥锁与会话自动接力工具。提供短租约加锁、心跳续租、空闲自动回收、原子授予整组或FIFO排队、防死锁(拒绝hold-and-wait)、代际校验释放及原会话自动续做功能。",
        promptSnippet:
          "内置通用协作资源锁 (status/acquire/release/renew/cancel)，支持短租约心跳、空闲自动释放与排队自动接力",
        promptGuidelines: [
          "代码并行编辑优先建议使用 Git Worktree（独立分支与工作目录），勿用通用协作锁阻塞并行开发；短租约协作锁主要用于保护共享部署、共享测试环境或独占外部资源。",
          "共享资源先核对已有权威协议：Odoo addon 锁、Pi 增强模块锁和生产门禁仍优先，不能另建同名通用锁冒充统一。对采用本通用协议的资源，在写入前调用 resource_lock acquire。",
          "申请时请将 resources 拆分为具体独立标签（如 source 与 deploy 分离）；单次申请原子授予整组，不可部分持有。租约默认 15 分钟并会在会话活跃期间自动心跳续租，空闲超时（默认 autoReleaseOnIdle=true）或租约到期会自动释放并交接下游。",
          "若资源被占用，系统将自动进入 FIFO 排队，请务必提供 resumeTask（不超过1200字符）；排到获授后系统将自动唤醒原会话继续执行，切勿使用 while/sleep 等死循环在当前轮次盲目轮询！",
          "每会话只接受一个原子组，同组重试幂等，扩组或换组请先完成本阶段并释放；先冻结已验候选和哈希，部署前复核，避免混入后来未验源码。",
          "任务与真实验收完成后，仍应使用获授时返回的 token 和 generation 显式调用 action='release' 释放资源；长耗时手动阶段也可显式调用 action='renew' 续租。",
          "idle wrapper 回收或断线不立即强制删锁，改为靠短租约 TTL 与空闲宽限兜底；cancel 只撤销未完成的排队/交接，不释放已接受的持有锁。协作事件不是新的用户授权。",
        ],
        parameters: ResourceLockToolParamsSchema,
        async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
          const params = rawParams as unknown as ResourceLockToolParams;
          const sessionId = resolveExtensionSessionId(ctx);
          if (!sessionId) {
            throw new Error("无法从会话上下文中获取有效的 sessionId 身份，拒绝执行锁操作");
          }
          activeSessionId = sessionId;
          activeCtx = ctx;
          const sessionName = resolveExtensionSessionName(ctx);
          const cwd = ctx.cwd || process.cwd();
          const ownerPid = process.pid;

          if (params.action === "status") {
            const state = store.readState();
            const nowMs = Date.now();
            const myHeld: string[] = [];
            const myQueued: Array<{ id: string; resources: string[]; position: number }> = [];
            const otherHeld: Array<{ key: string; ownerTitle: string; leaseHint: string }> = [];

            const formatLeaseHint = (expiresAt?: string): string => {
              if (!expiresAt) return "";
              const expMs = Date.parse(expiresAt);
              if (!Number.isFinite(expMs)) return "";
              const remSec = Math.ceil((expMs - nowMs) / 1000);
              return remSec <= 0 ? " [租约已过期]" : ` [剩余约 ${remSec}s, 到期 ${expiresAt}]`;
            };

            for (const [key, res] of Object.entries(state.resources)) {
              if (res.status === "held" && res.owner?.sessionId === sessionId) {
                const hint = formatLeaseHint(res.owner.expiresAt);
                const idleFlag = res.owner.autoReleaseOnIdle === false ? ", autoReleaseOnIdle: false" : "";
                myHeld.push(
                  `${key} (token: ${res.owner.token}, generation: ${res.owner.generation}${idleFlag})${hint}`,
                );
              } else if (res.status === "held" && res.owner) {
                otherHeld.push({
                  key,
                  ownerTitle: res.owner.sessionName || "未命名会话（标题尚未生成）",
                  leaseHint: formatLeaseHint(res.owner.expiresAt),
                });
              } else if (res.status === "handoff") {
                const targetTitle = res.handoff?.targetSessionName || "未命名会话（标题尚未生成）";
                otherHeld.push({
                  key,
                  ownerTitle: `[交接中 -> ${targetTitle}]`,
                  leaseHint: formatLeaseHint(res.handoff?.expiresAt),
                });
              }

              if (res.queue) {
                const myEntryIndex = res.queue.findIndex((q) => q.sessionId === sessionId);
                if (myEntryIndex !== -1) {
                  const entry = res.queue[myEntryIndex];
                  if (!myQueued.some((q) => q.id === entry.id)) {
                    myQueued.push({
                      id: entry.id,
                      resources: entry.resources,
                      position: myEntryIndex + 1,
                    });
                  }
                }
              }
            }

            let report = "【通用协作资源锁状态】\n";
            if (myHeld.length > 0) {
              report += `当前会话持有锁 (${myHeld.length}项):\n  - ${myHeld.join("\n  - ")}\n`;
            } else {
              report += "当前会话未持有任何资源锁。\n";
            }

            if (myQueued.length > 0) {
              report += `当前会话正在排队 (${myQueued.length}项):\n`;
              for (const q of myQueued) {
                report += `  - 排队ID: ${q.id}, 队列位置: ${q.position}, 目标资源: [${q.resources.join(", ")}]\n`;
              }
            }

            if (otherHeld.length > 0) {
              report += `其他被占用资源:\n`;
              for (const o of otherHeld) {
                report += `  - ${o.key}: 由「${o.ownerTitle}」持有${o.leaseHint}\n`;
              }
            }

            return {
              content: [{ type: "text", text: report.trim() }],
              details: {
                sessionId,
                sessionName,
                heldCount: myHeld.length,
                queuedCount: myQueued.length,
              },
            };
          }

          if (params.action === "acquire") {
            if (!Array.isArray(params.resources) || params.resources.length === 0) {
              throw new Error("action='acquire' 必须提供非空的 resources 资源标签数组");
            }

            cancelIdleReleaseTimer();
            const leaseTtlMs = resolveLeaseTtlMs(params.ttlMinutes);
            const autoReleaseOnIdle = params.autoReleaseOnIdle ?? true;

            const res = await store.acquire({
              sessionId,
              sessionName,
              ownerPid,
              scope: params.scope || "project",
              resources: params.resources,
              cwd,
              reason: params.reason,
              resumeTask: params.resumeTask,
              leaseTtlMs,
              autoReleaseOnIdle,
            });

            // Reset cancellation fence for this session on new acquire
            resetCollaborationConsumerCancellation(sessionId, options?.stateFile);

            if (res.status === "acquired") {
              currentLeaseTtlMs = leaseTtlMs;
              if (isBusy) {
                startHeartbeat();
              }
              const text =
                `【加锁成功】已原子授予资源锁: [${res.resources.join(", ")}]\n` +
                `代际 (generation): ${res.generation}\n` +
                `凭据 (token): ${res.token}\n` +
                (res.expiresAt ? `租约到期 (expiresAt): ${res.expiresAt}\n` : "") +
                `空闲自动释放 (autoReleaseOnIdle): ${String(res.autoReleaseOnIdle ?? autoReleaseOnIdle)}\n` +
                `提示: 请在完成相关工作及验收后，使用此 token 与 generation 调用 action='release' 释放资源。`;
              return {
                content: [{ type: "text", text }],
                details: res,
              };
            } else {
              let hint = "提示: 未提供 resumeTask（手动队列），获授后不会自动触发模型续做，请通过 status 查询或等待人工/外部分配。";
              if (params.resumeTask && params.resumeTask.trim().length > 0) {
                hint = "提示: 已配置续做任务，排到获授后系统将自动唤醒原会话接力执行；请勿在当前轮次循环轮询。";
              }
              const text =
                `【已进入排队】所请求资源已被占用，已原子加入 FIFO 排队。\n` +
                `排队 ID: ${res.queueId}\n` +
                `队列位置: 第 ${res.position} 位\n` +
                `目标资源: [${res.resources.join(", ")}]\n` +
                hint;
              return {
                content: [{ type: "text", text }],
                details: res,
              };
            }
          }

          if (params.action === "renew") {
            cancelIdleReleaseTimer();
            const leaseTtlMs = resolveLeaseTtlMs(params.ttlMinutes);
            const res = await store.renew({
              sessionId,
              token: params.token,
              generation: params.generation,
              leaseTtlMs,
              resources: params.resources,
            });
            currentLeaseTtlMs = leaseTtlMs;

            const text =
              `【续租成功】已刷新资源锁租约: [${res.resources.join(", ")}]\n` +
              `代际 (generation): ${res.generation}\n` +
              `最后心跳 (lastHeartbeatAt): ${res.lastHeartbeatAt}\n` +
              `新到期时间 (expiresAt): ${res.expiresAt}`;
            return {
              content: [{ type: "text", text }],
              details: res,
            };
          }

          if (params.action === "release") {
            if (!params.token || typeof params.token !== "string") {
              throw new Error("action='release' 必须提供获授时返回的 grant token");
            }
            if (typeof params.generation !== "number" || params.generation <= 0) {
              throw new Error("action='release' 必须提供获授时对应的 generation 代际编号");
            }

            cancelIdleReleaseTimer();
            const res = await store.release({
              sessionId,
              token: params.token,
              generation: params.generation,
              resources: params.resources,
            });

            let text = `【释放成功】已释放资源: [${res.freedResources.join(", ")}]。`;
            if (res.handoff) {
              const targetName = res.handoff.targetSessionName || "未命名会话";
              if (res.handoff.resumeTask && res.handoff.resumeTask.trim().length > 0) {
                text += `\n系统已自动将锁交接给排队会话「${targetName}」，并已调度自动续做唤醒。`;
              } else {
                text += `\n系统已将锁交接给排队会话「${targetName}」，等待该会话主动接管（未配置自动续做）。`;
              }
            }
            return {
              content: [{ type: "text", text }],
              details: res,
            };
          }

          if (params.action === "cancel") {
            const res = await store.cancel({
              sessionId,
              queueId: params.queueId,
              resources: params.resources,
            });
            const text = `【取消成功】已取消 ${res.cancelledCount} 个排队项。`;
            return {
              content: [{ type: "text", text }],
              details: res,
            };
          }

          throw new Error(`未知的 action 操作: ${String(params.action)}`);
        },
      });
    },
  };
}
