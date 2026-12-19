/**
 * Virtual URI Router for `conflict://` and `agent://` protocols.
 * Keeps tool schemas compact by letting the model use standard `read` and `write`.
 */
import { readConflictUri, writeConflictUri } from "./conflict-uri";
import { readOmpFeaturesConfig } from "./omp-features-config";
import { getSwarmBoardStore } from "./swarm-board-store";

export function isVirtualUri(targetPath: string): boolean {
  return targetPath.startsWith("conflict://") || targetPath.startsWith("agent://");
}

function renderAgentRoot(cwd: string): string {
  const store = getSwarmBoardStore();
  const boards = store.listBoards().slice(0, 20);
  const lines: string[] = ["# agent:// Virtual Index"];
  if (boards.length === 0) {
    lines.push("当前工作区暂无 Swarm 看板记录。可传入 `agent://swarm/<swarmId>/<workerId>` 或 `agent://<subagentSessionId>`。");
  } else {
    lines.push("## Swarm Boards");
    for (const b of boards) {
      lines.push(`- agent://swarm/${b.id} (${b.status}) — ${b.goal.slice(0, 80)}`);
    }
  }
  lines.push(`(workspace: ${cwd})`);
  return lines.join("\n");
}

async function readAgentUri(cwd: string, uri: string): Promise<string> {
  const rest = uri.slice("agent://".length).replace(/^\/+|\/+$/g, "");
  if (!rest) return renderAgentRoot(cwd);

  const parts = rest.split("/");
  if (parts[0] === "swarm") {
    const swarmId = parts[1];
    if (!swarmId) return renderAgentRoot(cwd);
    const board = getSwarmBoardStore().getBoard(swarmId);
    if (!board) throw new Error(`未找到 Swarm 看板: ${swarmId}`);
    const workerIdOrName = parts[2];
    if (!workerIdOrName) {
      return JSON.stringify(
        {
          id: board.id,
          status: board.status,
          goal: board.goal,
          workers: board.workers.map((w) => ({
            id: w.id,
            name: w.name,
            role: w.role,
            status: w.status,
            outcome: w.outcome,
            summary: w.summary,
          })),
        },
        null,
        2,
      );
    }
    const worker = board.workers.find((w) => w.id === workerIdOrName || w.name === workerIdOrName);
    if (!worker) throw new Error(`Swarm ${swarmId} 中未找到节点: ${workerIdOrName}`);
    const subField = parts[3];
    if (subField === "output" || subField === "findings" || subField === "structuredOutput") {
      if ((worker as { structuredOutput?: unknown }).structuredOutput !== undefined) {
        return JSON.stringify((worker as { structuredOutput?: unknown }).structuredOutput, null, 2);
      }
      return worker.summary ?? "";
    }
    return JSON.stringify(worker, null, 2);
  }

  const runId = parts[0]!;
  const field = parts[1];
  const { getSubagentRun } = await import("./rpc-manager");
  const run = await getSubagentRun(runId);
  if (!run) throw new Error(`未找到子代理会话: ${runId}`);
  if (field === "status") {
    return JSON.stringify(
      {
        sessionId: run.sessionId,
        profile: run.profile,
        status: run.status,
        createdAt: run.createdAt,
        completedAt: run.completedAt,
      },
      null,
      2,
    );
  }
  if (field === "output" || field === "findings") {
    return run.result ?? run.error ?? `(status=${run.status})`;
  }
  return JSON.stringify(run, null, 2);
}

export async function readVirtualUri(
  cwd: string,
  uri: string,
  options?: { agentDir?: string },
): Promise<string> {
  const cfg = readOmpFeaturesConfig(options?.agentDir).virtualUris;
  if (!cfg.enabled) {
    throw new Error("虚拟 URI 协议已在设置中禁用。");
  }
  if (uri.startsWith("conflict://")) {
    if (!cfg.enableConflict) throw new Error("conflict:// 虚拟协议已在设置中禁用。");
    return readConflictUri(cwd, uri);
  }
  if (uri.startsWith("agent://")) {
    if (!cfg.enableAgent) throw new Error("agent:// 虚拟协议已在设置中禁用。");
    return readAgentUri(cwd, uri);
  }
  throw new Error(`不支持的虚拟 URI 协议: ${uri}`);
}

export async function writeVirtualUri(
  cwd: string,
  uri: string,
  content: string,
  options?: { agentDir?: string },
): Promise<string> {
  const cfg = readOmpFeaturesConfig(options?.agentDir).virtualUris;
  if (!cfg.enabled) {
    throw new Error("虚拟 URI 协议已在设置中禁用。");
  }
  if (uri.startsWith("conflict://")) {
    if (!cfg.enableConflict) throw new Error("conflict:// 虚拟协议已在设置中禁用。");
    return writeConflictUri(cwd, uri, content);
  }
  if (uri.startsWith("agent://")) {
    throw new Error("agent:// 虚拟 URI 当前为只读视图，不支持 write 写入。");
  }
  throw new Error(`不支持写入的虚拟 URI 协议: ${uri}`);
}
