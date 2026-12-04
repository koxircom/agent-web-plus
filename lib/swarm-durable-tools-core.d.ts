import type { SwarmWorker, SwarmWorkerUsageSummary } from "./swarm-types";

export declare const SWARM_READ_BOARD_TOOL = "swarm_read_board";
export declare const SWARM_POST_MESSAGE_TOOL = "swarm_post_message";
export declare const SWARM_SPAWN_WORKER_TOOL = "swarm_spawn_worker";

export declare function resolveBoardsDirFromAgentDir(agentDir?: string): string;
export declare function sanitizeDurableSwarmText(
  text: string | undefined | null,
  options?: { maxChars?: number; redactPaths?: readonly string[]; preserveNewlines?: boolean },
): string;
export declare function readDurableSwarmBoard(options: {
  boardsDir: string;
  swarmId: string;
  sinceSeq?: number;
  limit?: number;
  redactPaths?: readonly string[];
}): { ok: true; text: string; details: Record<string, unknown> } | { ok: false; error: string };
export declare function postDurableSwarmMessage(options: {
  boardsDir: string;
  swarmId: string;
  workerId?: string;
  workerName?: string;
  body: string;
  mentions?: string[];
  kind?: string;
  redactPaths?: readonly string[];
}): { ok: true; message: unknown; toolKind: string } | { ok: false; error: string };
export declare function spawnDurableSwarmWorker(options: {
  boardsDir: string;
  swarmId: string;
  parentWorkerId?: string;
  parentWorkerName?: string;
  readOnly?: boolean;
  name: string;
  role?: string;
  prompt: string;
  dependsOn?: string[];
  profile?: string;
  isolation?: "worktree" | "shared";
  redactPaths?: readonly string[];
}): { ok: true; worker: SwarmWorker; seq: number } | { ok: false; error: string };
export declare function summarizeDurableEntriesUsage(entries: unknown): SwarmWorkerUsageSummary | null;
