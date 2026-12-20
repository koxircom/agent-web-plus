import type { SessionEntry } from "./types";

export const SWARM_WORKER_META_TYPE = "pi-web:swarm-worker";

/** Header line used by every Pi-backend Swarm worker prompt. */
const SWARM_WORKER_PROMPT_PREFIX = "[AWP Swarm 协作任务]";

export interface SwarmWorkerMeta {
  version: 1;
  swarmId: string;
  workerId: string;
  workerName?: string;
  role?: string;
  parentSessionId?: string;
  parentSessionPath?: string;
  description?: string;
  createdAt?: string;
}

export function isSwarmWorkerTaskPrompt(text: unknown): boolean {
  return typeof text === "string" && text.trimStart().startsWith(SWARM_WORKER_PROMPT_PREFIX);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseSwarmWorkerMeta(value: unknown): SwarmWorkerMeta | null {
  if (!isRecord(value)) return null;
  if (typeof value.swarmId !== "string" || !value.swarmId.trim()) return null;
  if (typeof value.workerId !== "string" || !value.workerId.trim()) return null;
  return {
    version: 1,
    swarmId: value.swarmId,
    workerId: value.workerId,
    ...(typeof value.workerName === "string" && value.workerName.trim() ? { workerName: value.workerName } : {}),
    ...(typeof value.role === "string" && value.role.trim() ? { role: value.role } : {}),
    ...(typeof value.parentSessionId === "string" && value.parentSessionId.trim() ? { parentSessionId: value.parentSessionId } : {}),
    ...(typeof value.parentSessionPath === "string" && value.parentSessionPath.trim() ? { parentSessionPath: value.parentSessionPath } : {}),
    ...(typeof value.description === "string" && value.description.trim() ? { description: value.description } : {}),
    ...(typeof value.createdAt === "string" && value.createdAt.trim() ? { createdAt: value.createdAt } : {}),
  };
}

/**
 * Read the persisted Swarm worker marker from in-memory or scanned entries.
 * Older worker sessions written before the marker existed are recognized by
 * their header parentSession plus the AWP Swarm worker prompt prefix.
 */
export function readSwarmWorkerMeta(
  entries: readonly SessionEntry[],
  options: { firstUserMessage?: string | null; hasParentSession?: boolean } = {},
): SwarmWorkerMeta | null {
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== SWARM_WORKER_META_TYPE) continue;
    const parsed = parseSwarmWorkerMeta(entry.data);
    if (parsed) return parsed;
  }
  if (options.hasParentSession && isSwarmWorkerTaskPrompt(options.firstUserMessage)) {
    return {
      version: 1,
      swarmId: "",
      workerId: "",
      ...(typeof options.firstUserMessage === "string" ? { description: options.firstUserMessage } : {}),
    };
  }
  return null;
}

export function swarmWorkerRelation(meta: SwarmWorkerMeta, parentSessionId?: string): {
  kind: "swarm_worker";
  parentSessionId?: string;
  swarmId?: string;
  workerName?: string;
  description?: string;
} {
  return {
    kind: "swarm_worker",
    ...(meta.parentSessionId || parentSessionId ? { parentSessionId: meta.parentSessionId || parentSessionId } : {}),
    ...(meta.swarmId ? { swarmId: meta.swarmId } : {}),
    ...(meta.workerName ? { workerName: meta.workerName } : {}),
    ...(meta.description ? { description: meta.description } : {}),
  };
}
