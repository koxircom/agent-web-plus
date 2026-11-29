import { Type, type Static } from "typebox";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { sanitizeSwarmText, type SwarmBoardStore } from "./swarm-board-store.ts";
import type {
  SwarmBoard,
  SwarmIsolationMode,
  SwarmMessageKind,
  SwarmWorker,
} from "./swarm-types.ts";

export const SWARM_READ_BOARD_TOOL = "swarm_read_board" as const;
export const SWARM_POST_MESSAGE_TOOL = "swarm_post_message" as const;
export const SWARM_SPAWN_WORKER_TOOL = "swarm_spawn_worker" as const;

export const SWARM_WORKER_READ_TOOLS = [
  SWARM_READ_BOARD_TOOL,
  SWARM_POST_MESSAGE_TOOL,
] as const;

export const SWARM_WORKER_ALL_TOOLS = [
  SWARM_READ_BOARD_TOOL,
  SWARM_POST_MESSAGE_TOOL,
  SWARM_SPAWN_WORKER_TOOL,
] as const;

export type SwarmWorkerToolMessageKind =
  | "chat"
  | "status"
  | "handoff"
  | "decision_request";

export interface SpawnDynamicWorkerInput {
  name: string;
  role?: string;
  prompt: string;
  dependsOn?: string[];
  profile?: string;
  isolation?: SwarmIsolationMode;
}

export interface SwarmWorkerToolsContext {
  swarmId: string;
  workerId: string;
  workerName: string;
  readOnly: boolean;
  store: Pick<SwarmBoardStore, "getBoard" | "appendMessage">;
  spawnDynamicWorker?: (
    swarmId: string,
    parentWorkerId: string,
    input: SpawnDynamicWorkerInput,
  ) => Promise<SwarmWorker>;
  redactPaths?: readonly string[];
}

const MAX_READ_BOARD_OUTPUT_CHARS = 12_000;
const MAX_READ_BOARD_SUMMARY_CHARS = 240;
const MAX_POST_MESSAGE_BODY_CHARS = 4_000;
const DEFAULT_READ_BOARD_LIMIT = 30;
const MAX_READ_BOARD_LIMIT = 100;

const VALID_POST_KINDS = new Set<SwarmWorkerToolMessageKind>([
  "chat",
  "status",
  "handoff",
  "decision_request",
]);

const readBoardSchema = Type.Object({
  sinceSeq: Type.Optional(
    Type.Integer({
      minimum: 0,
      description: "仅返回 seq 大于此序号的共享消息板记录（默认 0，返回最近消息）",
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: MAX_READ_BOARD_LIMIT,
      description: `最多返回多少条消息（默认 ${DEFAULT_READ_BOARD_LIMIT}，上限 ${MAX_READ_BOARD_LIMIT}）`,
    }),
  ),
});

const postMessageSchema = Type.Object({
  body: Type.String({
    minLength: 1,
    description: "要发送到 Swarm 共享消息板的正文内容，支持 @worker 或 @all 提及",
  }),
  mentions: Type.Optional(
    Type.Array(Type.String(), {
      description: '可选显式 @提及 的 Worker 名称列表（如 ["verifier", "all"]）',
    }),
  ),
  kind: Type.Optional(
    Type.Union(
      [
        Type.Literal("chat"),
        Type.Literal("status"),
        Type.Literal("handoff"),
        Type.Literal("decision_request"),
      ],
      {
        description: "消息分类：chat（交流）、status（进度）、handoff（交接）、decision_request（请示拍板）",
      },
    ),
  ),
});

const spawnWorkerSchema = Type.Object({
  name: Type.String({
    minLength: 1,
    description: "新子协作节点标识名（如 test-helper），同一 Swarm 内 slug 必须唯一",
  }),
  role: Type.Optional(
    Type.String({
      description: "新节点的角色职责名称（默认与 name 相同）",
    }),
  ),
  prompt: Type.String({
    minLength: 1,
    description: "分配给新子协作节点的具体任务指令与边界要求",
  }),
  dependsOn: Type.Optional(
    Type.Array(Type.String(), {
      description: "可选前置依赖的既有 Worker 名称或 ID 列表",
    }),
  ),
  profile: Type.Optional(
    Type.String({
      description: "可选角色预设或子代理 Profile（如 worker、scout、verifier）",
    }),
  ),
  isolation: Type.Optional(
    Type.Union([Type.Literal("worktree"), Type.Literal("shared")], {
      description: "隔离模式：worktree（独立分支）或 shared（共享工作区）",
    }),
  ),
});

type ReadBoardParams = Static<typeof readBoardSchema>;
type PostMessageParams = Static<typeof postMessageSchema>;
type SpawnWorkerParams = Static<typeof spawnWorkerSchema>;

function mapToolKindToStoreKind(kind: SwarmWorkerToolMessageKind): SwarmMessageKind {
  // SwarmBoardStore and SwarmPanel render brief/update/done/gate/steer/system badges.
  switch (kind) {
    case "chat":
    case "status":
    case "handoff":
    case "decision_request":
    default:
      return "update";
  }
}

function formatBoardSnapshot(
  board: SwarmBoard,
  sinceSeq: number,
  limit: number,
  redactPaths?: readonly string[],
): {
  text: string;
  returnedCount: number;
} {
  const filtered = board.messages.filter((m) => m.seq > sinceSeq);
  const sliced = filtered.slice(-limit);

  const lines: string[] = [
    `Swarm 看板: ${board.id} (${board.title})`,
    `状态: ${board.status} | 后端: ${board.executionBackend ?? "subagent"} | 并发上限: ${board.maxConcurrency} | lastSeq: ${board.lastSeq}`,
    `目标: ${sanitizeSwarmText(board.goal, { maxChars: 600, redactPaths, preserveNewlines: false })}`,
    "",
    `成员列表 (${board.workers.length}):`,
  ];

  for (const w of board.workers) {
    const needsPart = w.needs.length > 0 ? ` | 依赖: ${w.needs.join(",")}` : "";
    const parentPart = w.spawnedByWorkerId ? ` | 派生自: ${w.spawnedByWorkerId}` : "";
    const summaryPart = w.summary
      ? ` | 摘要: ${sanitizeSwarmText(w.summary, { maxChars: MAX_READ_BOARD_SUMMARY_CHARS, redactPaths, preserveNewlines: false })}`
      : "";
    const errorPart = w.error
      ? ` | 错误: ${sanitizeSwarmText(w.error, { maxChars: MAX_READ_BOARD_SUMMARY_CHARS, redactPaths, preserveNewlines: false })}`
      : "";
    lines.push(
      `- @${w.name} [id=${w.id}, role=${w.role}, status=${w.status}, outcome=${w.outcome}, isolation=${w.effectiveIsolation ?? w.isolation}${needsPart}${parentPart}]${summaryPart}${errorPart}`,
    );
  }

  lines.push("");
  lines.push(`共享消息板 (sinceSeq=${sinceSeq}, 返回 ${sliced.length}/${filtered.length} 条):`);
  if (sliced.length === 0) {
    lines.push("- （暂无匹配的新消息）");
  } else {
    for (const msg of sliced) {
      const mentionPart = msg.mentions.length > 0 ? ` [@${msg.mentions.join(", @")}]` : "";
      const body = sanitizeSwarmText(msg.text, { maxChars: 600, redactPaths, preserveNewlines: false });
      lines.push(`- #${msg.seq} [${msg.kind}] ${msg.from}${mentionPart}: ${body}`);
    }
  }

  const sanitized = sanitizeSwarmText(lines.join("\n"), {
    maxChars: MAX_READ_BOARD_OUTPUT_CHARS,
    redactPaths,
  });
  return { text: sanitized, returnedCount: sliced.length };
}

/**
 * Safely merges native Swarm collaboration tools into an explicit `roleTools` allowlist.
 * Read-only workers only receive `swarm_read_board` and `swarm_post_message`, never `swarm_spawn_worker`.
 */
export function mergeSwarmToolsIntoAllowlist(
  roleTools: readonly string[] | undefined,
  readOnly: boolean,
): string[] | undefined {
  if (!roleTools || roleTools.length === 0) return undefined;
  const merged = new Set<string>(roleTools.map((t) => t.trim()).filter(Boolean));
  merged.add(SWARM_READ_BOARD_TOOL);
  merged.add(SWARM_POST_MESSAGE_TOOL);
  if (readOnly) {
    merged.delete(SWARM_SPAWN_WORKER_TOOL);
  } else {
    merged.add(SWARM_SPAWN_WORKER_TOOL);
  }
  return [...merged];
}

export function createSwarmReadBoardTool(context: SwarmWorkerToolsContext) {
  return defineTool({
    name: SWARM_READ_BOARD_TOOL,
    label: "读取 Swarm 协作看板",
    description: "读取当前 Swarm 看板状态、全部成员状态与最近共享消息板记录（自动脱敏并限制长度）。",
    promptSnippet: "读取 Swarm 看板状态、Worker 进度与共享留言板消息",
    parameters: readBoardSchema,
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    async execute(_toolCallId, params: ReadBoardParams) {
      const board = context.store.getBoard(context.swarmId);
      if (!board) {
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: `未找到 Swarm 看板：${context.swarmId}` }],
        };
      }
      const sinceSeq =
        typeof params?.sinceSeq === "number" && Number.isFinite(params.sinceSeq) && params.sinceSeq >= 0
          ? Math.floor(params.sinceSeq)
          : 0;
      const limit =
        typeof params?.limit === "number" && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(MAX_READ_BOARD_LIMIT, Math.floor(params.limit)))
          : DEFAULT_READ_BOARD_LIMIT;

      const { text, returnedCount } = formatBoardSnapshot(
        board,
        sinceSeq,
        limit,
        context.redactPaths,
      );
      return {
        content: [{ type: "text", text }],
        details: {
          swarmId: board.id,
          status: board.status,
          lastSeq: board.lastSeq,
          workerCount: board.workers.length,
          returnedMessages: returnedCount,
        },
      };
    },
  });
}

export function createSwarmPostMessageTool(context: SwarmWorkerToolsContext) {
  return defineTool({
    name: SWARM_POST_MESSAGE_TOOL,
    label: "发送 Swarm 协作消息",
    description: "向当前 Swarm 共享消息板发送进展同步、交接通知、讨论或请示拍板消息并实时广播。",
    promptSnippet: "向 Swarm 共享留言板发送状态同步、交接或讨论消息",
    parameters: postMessageSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
    async execute(_toolCallId, params: PostMessageParams) {
      const rawBody = typeof params?.body === "string" ? params.body.trim() : "";
      const cleanBody = sanitizeSwarmText(rawBody, {
        maxChars: MAX_POST_MESSAGE_BODY_CHARS,
        redactPaths: context.redactPaths,
      });
      if (!cleanBody) {
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: "消息正文 body 不能为空。" }],
        };
      }

      const toolKind: SwarmWorkerToolMessageKind = params?.kind ?? "status";
      if (!VALID_POST_KINDS.has(toolKind)) {
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: `不支持的消息类型 kind：${String(params?.kind)}` }],
        };
      }

      const cleanMentions = Array.isArray(params?.mentions)
        ? [
            ...new Set(
              params.mentions
                .map((m) => String(m).trim().replace(/^@+/, ""))
                .filter(Boolean),
            ),
          ]
        : [];

      const prefix =
        toolKind === "handoff" && !cleanBody.startsWith("[交接]")
          ? "[交接] "
          : toolKind === "decision_request" && !cleanBody.startsWith("[请示拍板]")
            ? "[请示拍板] "
            : "";

      try {
        const { message } = context.store.appendMessage(context.swarmId, {
          from: context.workerName,
          workerId: context.workerId,
          kind: mapToolKindToStoreKind(toolKind),
          mentions: cleanMentions,
          text: `${prefix}${cleanBody}`,
        });
        return {
          content: [
            {
              type: "text",
              text: `已发送协作消息 #${message.seq}（类型=${toolKind}${message.mentions.length ? `，提及=@${message.mentions.join(", @")}` : ""}）。`,
            },
          ],
          details: {
            seq: message.seq,
            toolKind,
            storeKind: message.kind,
            mentions: message.mentions,
          },
        };
      } catch (error) {
        const msg = sanitizeSwarmText(error instanceof Error ? error.message : String(error), {
          redactPaths: context.redactPaths,
          preserveNewlines: false,
        });
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: `发送协作消息失败：${msg}` }],
        };
      }
    },
  });
}

export function createSwarmSpawnWorkerTool(context: SwarmWorkerToolsContext) {
  return defineTool({
    name: SWARM_SPAWN_WORKER_TOOL,
    label: "动态派生 Swarm Worker",
    description: "仅限可写入型 Worker 使用：在运行中的 Swarm 内动态派生一个子协作节点并接入 DAG 调度。",
    promptSnippet: "动态派生新的 Swarm 子协作节点加入当前运行中看板",
    parameters: spawnWorkerSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
    async execute(_toolCallId, params: SpawnWorkerParams) {
      if (context.readOnly) {
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: "只读角色 Worker 无权动态派生子协作节点。" }],
        };
      }
      if (!context.spawnDynamicWorker) {
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: "当前执行环境未注册动态派生调度器。" }],
        };
      }

      const name = typeof params?.name === "string" ? params.name.trim() : "";
      const prompt = typeof params?.prompt === "string" ? params.prompt.trim() : "";
      if (!name) {
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: "子节点 name 不能为空。" }],
        };
      }
      if (!prompt) {
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: "子节点 prompt 任务指令不能为空。" }],
        };
      }
      if (params?.isolation !== undefined && params.isolation !== "worktree" && params.isolation !== "shared") {
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: "isolation 仅支持 worktree 或 shared。" }],
        };
      }

      try {
        const created = await context.spawnDynamicWorker(context.swarmId, context.workerId, {
          name,
          ...(typeof params.role === "string" && params.role.trim() ? { role: params.role.trim() } : {}),
          prompt,
          ...(Array.isArray(params.dependsOn) ? { dependsOn: params.dependsOn } : {}),
          ...(typeof params.profile === "string" && params.profile.trim() ? { profile: params.profile.trim() } : {}),
          ...(params.isolation ? { isolation: params.isolation } : {}),
        });
        const branchNote = created.worktreeBranch ? `，分支 ${created.worktreeBranch}` : "";
        return {
          content: [
            {
              type: "text",
              text: `已成功派生子协作节点 @${created.name}（id=${created.id}，角色=${created.role}，隔离=${created.effectiveIsolation ?? created.isolation}${branchNote}），主调度器已唤醒并将在其完成后整板收敛。`,
            },
          ],
          details: {
            worker: created,
          },
        };
      } catch (error) {
        const msg = sanitizeSwarmText(error instanceof Error ? error.message : String(error), {
          redactPaths: context.redactPaths,
          preserveNewlines: false,
        });
        return {
          isError: true,
          details: undefined,
          content: [{ type: "text", text: `派生子协作节点失败：${msg}` }],
        };
      }
    },
  });
}

/**
 * Builds the native Swarm collaboration ToolDefinition list for a worker session.
 * Read-only roles (`context.readOnly === true`) strictly receive only read/post tools,
 * never `swarm_spawn_worker`.
 */
export function createSwarmWorkerTools(context: SwarmWorkerToolsContext): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    createSwarmReadBoardTool(context) as unknown as ToolDefinition,
    createSwarmPostMessageTool(context) as unknown as ToolDefinition,
  ];
  if (!context.readOnly && typeof context.spawnDynamicWorker === "function") {
    tools.push(createSwarmSpawnWorkerTool(context) as unknown as ToolDefinition);
  }
  return tools;
}
