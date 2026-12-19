import { createHash } from "node:crypto";
import type { OdooLanSnapshot } from "./odoo-lan-types.ts";
import { clearOdooLanHealth, recordOdooLanHealth } from "./odoo-lan-health.ts";

export interface OwnerRecoveryClaim {
  resource: string;
  instanceId: string;
  sessionId: string;
  token: string;
  generation: number;
  recoveryId: string;
}
export type OwnerRecoveryResult = "sent" | "already-sent" | "busy" | "stopped" | "stale";
export interface OwnerRecoveryEndpoint {
  isBusy(): boolean;
  recoverOwner(claim: OwnerRecoveryClaim): Promise<OwnerRecoveryResult>;
}
export interface OdooOwnerRecoveryOptions {
  instanceId: string;
  getConsumer(id: string): OwnerRecoveryEndpoint | undefined;
  restoreConsumer(id: string): Promise<OwnerRecoveryEndpoint | undefined>;
  isStopped(id: string): boolean;
  isCancelled(): boolean;
  idleMs?: number;
  retryMs?: number;
  now?: () => number;
  logger?: { warn?: (message: string) => void };
}

interface Probe {
  key: string;
  idleSince: number;
  retryAt: number;
  attempts: number;
  errors: number;
}

/**
 * Recovery is negotiation with the original owner, NOT lease expiration.
 * There is deliberately no release/acquire/ack operation in this policy.
 * The existing dispatcher owns timers and restoring the original SDK session.
 */
export function createOdooOwnerRecovery(options: OdooOwnerRecoveryOptions): {
  scan(snapshot: OdooLanSnapshot): Promise<void>;
  stop(): void;
} {
  const now = options.now ?? (() => performance.now());
  const idleMs = Math.max(0, options.idleMs ?? 60_000);
  const retryMs = Math.max(1_000, options.retryMs ?? 15 * 60_000);
  const probes = new Map<string, Probe>();
  let stopped = false;
  const cancelled = () => stopped || options.isCancelled();

  return {
    async scan(snapshot) {
      if (cancelled()) return;
      const eligible = new Set<string>();
      for (const resource of snapshot.resources) {
        if (cancelled()) return;
        const owner = resource.owner;
        if (resource.status !== "held" || !owner || owner.instanceId !== options.instanceId
          || resource.queue.length === 0) continue;
        eligible.add(resource.resource);

        // Legacy/unknown ownership is never silently upgraded or reclaimed.
        if (!owner.token || !Number.isSafeInteger(owner.generation) || (owner.generation ?? 0) <= 0) {
          recordOdooLanHealth(resource.resource, "needs-attention", "旧协议或不完整持锁凭据，保留锁并等待原持有者核验，未自动回收");
          continue;
        }
        const key = createHash("sha256").update(JSON.stringify([
          resource.resource, owner.instanceId, owner.sessionId, owner.token, owner.generation,
        ])).digest("hex").slice(0, 32);
        let probe = probes.get(resource.resource);
        if (!probe || probe.key !== key) {
          probe = { key, idleSince: now(), retryAt: 0, attempts: 0, errors: 0 };
          probes.set(resource.resource, probe);
          clearOdooLanHealth(resource.resource);
        }
        if (options.isStopped(owner.sessionId)) {
          recordOdooLanHealth(resource.resource, "needs-attention", "原持锁会话已明确停止：不违背停止意图唤醒，也不把停止当作完成或自动解锁");
          continue;
        }
        if (now() < probe.retryAt) continue;
        try {
          const consumer = options.getConsumer(owner.sessionId);
          if (consumer?.isBusy()) {
            probe.idleSince = now();
            continue;
          }
          if (now() - probe.idleSince < idleMs) continue;
          if (probe.attempts >= 3) {
            recordOdooLanHealth(resource.resource, "needs-attention", "已多次通知原持有者核查遗留锁，仍未安全释放；需要协商处理，未强抢或清除任何锁");
            continue;
          }
          const endpoint = consumer ?? await options.restoreConsumer(owner.sessionId);
          if (cancelled()) return;
          if (options.isStopped(owner.sessionId)) continue;
          if (!endpoint) throw new Error("原会话文件或接收器不可用");
          if (endpoint.isBusy()) { probe.idleSince = now(); continue; }
          const outcome = await endpoint.recoverOwner({
            resource: resource.resource, instanceId: owner.instanceId, sessionId: owner.sessionId,
            token: owner.token, generation: owner.generation!, recoveryId: `owner:${key}:${probe.attempts + 1}`,
          });
          if (cancelled()) return;
          if (outcome === "busy") { probe.idleSince = now(); continue; }
          if (outcome === "stale") { probes.delete(resource.resource); clearOdooLanHealth(resource.resource); continue; }
          if (outcome === "stopped") {
            recordOdooLanHealth(resource.resource, "needs-attention", "恢复期间收到停止指令，保留业务锁并暂停自动续做");
            continue;
          }
          probe.attempts++;
          probe.errors = 0;
          probe.retryAt = now() + retryMs;
          recordOdooLanHealth(resource.resource, "recovering-owner", "已唤醒原持锁会话核实后台任务、最新源码及未完成验收，由原持有者决定安全续做并显式释放");
        } catch {
          // Restore failures retry with a cap on frequency, not a permanent dead end.
          probe.errors = Math.min(probe.errors + 1, 6);
          probe.retryAt = now() + Math.min(retryMs, 5_000 * 2 ** (probe.errors - 1));
          recordOdooLanHealth(resource.resource, "needs-attention", "原持锁会话暂无法恢复，系统将退避重试；保留所有权，不把失联当作空闲");
          options.logger?.warn?.("[Odoo接力] 原持锁会话恢复受阻，已记录诊断并安排退避重试");
        }
      }
      for (const [resource] of probes) {
        if (!eligible.has(resource)) {
          probes.delete(resource);
          // Handoff diagnostics belong to the handoff dispatcher.
          if (!snapshot.resources.some(row => row.resource === resource && row.status === "handoff")) {
            clearOdooLanHealth(resource);
          }
        }
      }
    },
    stop() { stopped = true; probes.clear(); },
  };
}
