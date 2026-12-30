import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { getDurableWorkerClient, type DurableConversationStateResponse, type DurableConversationStreamView, type DurableLiveState, type DurableWorkerClient, type DurableWorkerEventSubscription } from "./durable-worker-client.ts";
import { mayReadProjectConfigNow } from "./project-trust.ts";
import { resolveSubagentProfile, type SubagentProfile } from "./subagents.ts";
import { getSwarmBoardStore, sanitizeSwarmText, type SwarmBoardStore } from "./swarm-board-store.ts";
import { summarizeDurableEntriesUsage } from "./swarm-durable-tools-core.mjs";
import { getBuiltinRolePreset } from "./swarm-presets.ts";
import {
  type CreateSwarmWorkerInput,
  type SwarmBoard,
  type SwarmMessage,
  type SwarmWorker,
  type SwarmWorkerArtifact,
  type SwarmWorkerOutcome,
  type SwarmWorkerStatus,
  type SwarmWorkerUsageSummary,
} from "./swarm-types.ts";
import {
  createSwarmWorkerTools,
  mergeSwarmToolsIntoAllowlist,
  type SpawnDynamicWorkerInput,
} from "./swarm-worker-tools.ts";

export interface SwarmWorkerRunContext {
  swarmId: string;
  board: SwarmBoard;
  worker: SwarmWorker;
  workspaceCwd: string;
  isIsolatedWorktree: boolean;
  prompt: string;
  readOnly?: boolean;
  attempt: number;
  repairFeedback?: string;
  decisionFeedback?: string;
  upstreamSummaries: Array<{
    workerId: string;
    name: string;
    status: SwarmWorkerStatus;
    outcome: SwarmWorkerOutcome;
    summary?: string;
    structuredOutput?: unknown;
    artifact?: SwarmWorkerArtifact;
    headSha?: string;
    changedFiles?: string[];
  }>;
  signal: AbortSignal;
  store?: SwarmBoardStore;
  spawnDynamicWorker?: (
    swarmId: string,
    parentWorkerId: string,
    input: SpawnDynamicWorkerInput,
  ) => Promise<SwarmWorker>;
  onSessionId: (sessionId: string) => void;
  onDurableBinding?: (binding: { durableSessionId: string; durableConversationId?: number; activeDurableRequestId?: string }) => void;
  onUpdate: (update: { summary?: string; message?: string }) => void;
  onBoardMutated?: () => void;
  onDecisionRequest?: (request: { question: string; options?: string[] }) => Promise<string>;
}

export interface SwarmWorkerRunResult {
  status: "done" | "waiting_decision" | "blocked" | "failed" | "aborted";
  summary?: string;
  error?: string;
  subagentSessionId?: string;
  durableSessionId?: string;
  durableConversationId?: number;
  usage?: SwarmWorkerUsageSummary;
  decision?: { question: string; options?: string[] };
}

export interface SwarmWorkerExecutor {
  runWorker(ctx: SwarmWorkerRunContext): Promise<SwarmWorkerRunResult>;
  steerWorker?(params: {
    swarmId: string;
    worker: SwarmWorker;
    instruction: string;
    subagentSessionId?: string;
  }): Promise<boolean>;
  abortWorker?(params: {
    swarmId: string;
    worker: SwarmWorker;
    subagentSessionId?: string;
  }): Promise<void>;
}

export function parseNeedDecisionMarker(text: string): { question: string; options?: string[] } | null {
  if (typeof text !== "string" || !text.trim()) return null;
  const markerMatch = /(?:^|\r?\n)[ \t]*\[need_decision\](?=[ \t]*(?:\r?\n|$|\{|```|question|问题))/im.exec(text);
  if (!markerMatch) return null;

  const tail = text.slice(markerMatch.index + markerMatch[0].length).trim();
  if (!tail) {
    return { question: "Worker 请求人工决策拍板" };
  }

  const fenceJson = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(tail);
  const jsonCandidate = fenceJson?.[1]?.trim() ?? (tail.startsWith("{") ? tail : "");
  if (jsonCandidate) {
    const endBrace = jsonCandidate.lastIndexOf("}");
    const slice = endBrace >= 0 ? jsonCandidate.slice(0, endBrace + 1) : jsonCandidate;
    try {
      const parsed = JSON.parse(slice) as { question?: unknown; options?: unknown };
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const question = typeof parsed.question === "string" && parsed.question.trim()
          ? parsed.question.trim()
          : "Worker 请求人工决策拍板";
        const options = Array.isArray(parsed.options)
          ? parsed.options.map((o) => String(o).trim()).filter(Boolean)
          : undefined;
        return { question, ...(options && options.length > 0 ? { options } : {}) };
      }
    } catch {
      // Fall back to line-based parsing.
    }
  }

  const lines = tail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let question = "";
  const options: string[] = [];
  for (const line of lines) {
    const qMatch = /^(?:question|问题)\s*[:：]\s*(.+)$/i.exec(line);
    if (qMatch) {
      question = qMatch[1].trim();
      continue;
    }
    const optInline = /^(?:options|选项)\s*[:：]\s*(.+)$/i.exec(line);
    if (optInline) {
      for (const item of optInline[1].split(/[,|，/]+/).map((s) => s.trim()).filter(Boolean)) {
        options.push(item);
      }
      continue;
    }
    const bullet = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line);
    if (bullet && question) {
      options.push(bullet[1].trim());
      continue;
    }
    if (!question) question = line;
  }

  return {
    question: question || "Worker 请求人工决策拍板",
    ...(options.length > 0 ? { options } : {}),
  };
}

export function isSwarmWorkerReadOnly(
  worker: Pick<SwarmWorker, "id" | "name" | "role" | "rolePreset" | "profile">,
  customProfile?: Pick<SubagentProfile, "tools">,
): boolean {
  const preset =
    getBuiltinRolePreset(worker.rolePreset)
    ?? getBuiltinRolePreset(worker.profile)
    ?? getBuiltinRolePreset(worker.role)
    ?? getBuiltinRolePreset(worker.name);
  if (preset?.readOnly) return true;
  if (customProfile?.tools && customProfile.tools.length > 0) {
    const hasWriteTool = customProfile.tools.some((toolName) => toolName === "write" || toolName === "edit");
    if (!hasWriteTool) return true;
  }
  return false;
}


export function buildWorkerPrompt(params: {
  board: SwarmBoard;
  worker: SwarmWorker;
  attempt: number;
  readOnly?: boolean;
  supportsSwarmTools?: boolean;
  repairFeedback?: string;
  decisionFeedback?: string;
  roleSystemPrompt?: string;
  upstreamSummaries: SwarmWorkerRunContext["upstreamSummaries"];
  steerMessages: SwarmMessage[];
}): string {
  const preset =
    getBuiltinRolePreset(params.worker.rolePreset)
    ?? getBuiltinRolePreset(params.worker.profile)
    ?? getBuiltinRolePreset(params.worker.role)
    ?? getBuiltinRolePreset(params.worker.name);
  const roleGuidance = params.roleSystemPrompt?.trim() || preset?.systemPrompt;
  const sections: string[] = [
    `[AWP Swarm 协作任务]`,
    `Swarm ID: ${params.board.id}`,
    `全局目标: ${params.board.goal}`,
    `你的角色: ${params.worker.name} (${params.worker.role})`,
    `你的任务: ${params.worker.task}`,
  ];

  if (roleGuidance) {
    sections.push(`角色约束与职责说明:\n${roleGuidance}`);
  }
  if (params.supportsSwarmTools !== false) {
    const toolLines = [
      "原生协作工具: 可调用 `swarm_read_board` 读取团队成员进度与共享消息板，可调用 `swarm_post_message` 向消息板发送状态同步、交接或请示消息。",
    ];
    if (!params.readOnly) {
      toolLines.push(
        "动态派生能力: 若任务需拆分给辅助节点并行或接力处理，可调用 `swarm_spawn_worker` 动态派生新的协作 Worker 加入当前 Swarm。",
      );
    }
    sections.push(toolLines.join("\n"));
  }
  sections.push(
    `遇阻请示协议: 若遇到必须由人类拍板的架构分歧或高风险不确定项，可输出 [need_decision] 后接 JSON（{"question":"问题","options":["选项A","选项B"]}）并暂停等待决策。`,
  );

  if (params.upstreamSummaries.length > 0) {
    sections.push(
      "前置依赖结果:\n"
        + params.upstreamSummaries
          .map((u) => {
            const base = `- ${u.name}: status=${u.status}, outcome=${u.outcome}${u.headSha ? `, headSha=${u.headSha}` : ""}${u.changedFiles && u.changedFiles.length > 0 ? `, changedFiles=[${u.changedFiles.join(", ")}]` : ""}${u.summary ? ` | ${u.summary}` : ""}`;
            return u.structuredOutput !== undefined
              ? `${base}\n  structuredOutput: ${JSON.stringify(u.structuredOutput)}`
              : base;
          })
          .join("\n"),
    );
  }

  if (params.worker.outputSchema) {
    sections.push(
      `[结构化输出契约]\n完成任务后请在回复中输出符合以下 JSON Schema 的合法 JSON（建议使用 \`\`\`json 代码块）：\n${JSON.stringify(params.worker.outputSchema, null, 2)}`,
    );
  }

  if (params.steerMessages.length > 0) {
    sections.push(
      "协调者/用户纠偏记录:\n"
        + params.steerMessages.map((m) => `- #${m.seq} (${m.from}): ${m.text}`).join("\n"),
    );
  }

  if (params.worker.gateCommand) {
    sections.push(
      `客观门禁命令: ${params.worker.gateCommand}${params.worker.gateExpect ? ` (预期输出断言: ${params.worker.gateExpect})` : ""}`,
    );
  }

  if (params.decisionFeedback) {
    sections.push(`[人类拍板结论]\n${params.decisionFeedback}`);
  }

  if (params.attempt > 1 && params.repairFeedback) {
    sections.push(
      `[自动定向修复 1/1]\n上一轮执行完成后客观门禁校验未通过，请针对以下失败原因修复工作区后输出简要结论：\n${params.repairFeedback}`,
    );
  }

  return sections.join("\n\n");
}

/**
 * Default executor bridging Swarm workers to AWP's existing Pi Coding Agent
 * subagent session runtime (`lib/rpc-manager.ts`). Loaded lazily so unit tests
 * with injected executors avoid pulling in heavy runtime side effects.
 */
export interface DefaultAwpSubagentExecutorDeps {
  loadRpcModule?: () => Promise<{
    getRpcSession: typeof import("./rpc-manager").getRpcSession;
    startRpcSession: typeof import("./rpc-manager").startRpcSession;
    steerSubagent: typeof import("./rpc-manager").steerSubagent;
    abortSubagent: typeof import("./rpc-manager").abortSubagent;
  }>;
  loadSessionReader?: () => Promise<{
    resolveSessionPath: typeof import("./session-reader").resolveSessionPath;
  }>;
  loadSdk?: () => Promise<typeof import("@earendil-works/pi-coding-agent")>;
  loadCodexEngine?: () => Promise<{
    createCodexSession: typeof import("./execution-engines/codex-engine").createCodexSession;
    getCodexRuntime: typeof import("./execution-engines/codex-engine").getCodexRuntime;
  }>;
  loadAcpEngine?: () => Promise<{
    createAcpSession: typeof import("./execution-engines/acp-engine").createAcpSession;
    getAcpRuntime: typeof import("./execution-engines/acp-engine").getAcpRuntime;
  }>;
  loadPromptDelivery?: () => Promise<{
    runPromptDelivery: typeof import("./prompt-delivery").runPromptDelivery;
  }>;
  resolveSubagentProfileFn?: (cwd: string, name: string) => SubagentProfile | undefined;
  getDurableClient?: () => DurableWorkerClient;
  store?: SwarmBoardStore;
  spawnDynamicWorker?: (
    swarmId: string,
    parentWorkerId: string,
    input: SpawnDynamicWorkerInput,
  ) => Promise<SwarmWorker>;
}

interface ModelRuntimeLike {
  getModel?: (providerId: string, modelId: string) => unknown;
  getAvailableSnapshot?: () => readonly unknown[];
  getAvailable?: () => Promise<readonly unknown[]>;
  getModels?: () => readonly unknown[];
}

interface SettingsManagerLike {
  getDefaultProvider?: () => string | undefined;
  getDefaultModel?: () => string | undefined;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function extractAssistantMessageText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const b = block as { type?: unknown; text?: unknown };
      return b.type === "text" && typeof b.text === "string" ? b.text : "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

async function resolveWorkerDefaultModel(
  parentModel: unknown,
  modelRuntime: ModelRuntimeLike | undefined,
  settingsManager: SettingsManagerLike | undefined,
): Promise<unknown> {
  if (parentModel) return parentModel;
  if (!modelRuntime) return undefined;

  const defaultProvider = settingsManager?.getDefaultProvider?.();
  const defaultModel = settingsManager?.getDefaultModel?.();
  if (defaultProvider && defaultModel && typeof modelRuntime.getModel === "function") {
    const configured = modelRuntime.getModel(defaultProvider, defaultModel);
    if (configured) return configured;
  }

  if (typeof modelRuntime.getAvailableSnapshot === "function") {
    const snap = modelRuntime.getAvailableSnapshot();
    if (Array.isArray(snap) && snap.length > 0 && snap[0]) return snap[0];
  }

  if (typeof modelRuntime.getAvailable === "function") {
    const available = await modelRuntime.getAvailable().catch(() => []);
    if (Array.isArray(available) && available.length > 0 && available[0]) return available[0];
  }

  if (typeof modelRuntime.getModels === "function") {
    const all = modelRuntime.getModels();
    if (Array.isArray(all) && all.length > 0 && all[0]) return all[0];
  }

  return undefined;
}

function resolveProfileModel(
  spec: string | undefined,
  modelRuntime: ModelRuntimeLike | undefined,
): unknown {
  if (!spec?.trim() || !modelRuntime) return undefined;
  const clean = spec.trim();
  const slash = clean.indexOf("/");
  if (slash > 0 && typeof modelRuntime.getModel === "function") {
    const m = modelRuntime.getModel(clean.slice(0, slash), clean.slice(slash + 1));
    if (m) return m;
  }
  if (typeof modelRuntime.getModels === "function") {
    const all = modelRuntime.getModels() as Array<{ id?: string; provider?: string }>;
    const found = all.find((m) => m?.id === clean || `${m?.provider}/${m?.id}` === clean);
    if (found) return found;
  }
  return undefined;
}

function parseDurableModelSpec(
  spec: string | undefined,
): { provider: string; modelId: string } | undefined {
  if (!spec?.trim()) return undefined;
  const clean = spec.trim();
  const slash = clean.indexOf("/");
  if (slash <= 0 || slash === clean.length - 1) return undefined;
  return { provider: clean.slice(0, slash), modelId: clean.slice(slash + 1) };
}

function extractDurableAssistantOutcome(
  entries: ReadonlyArray<{ id: number; kind?: string; model?: Array<Record<string, unknown>> }>,
  afterEntryId: number,
): {
  hasNewAssistantEntry: boolean;
  text: string;
  stopReason?: string;
  errorMessage?: string;
} {
  let hasNewAssistantEntry = false;
  let text = "";
  let stopReason: string | undefined;
  let errorMessage: string | undefined;

  const sorted = [...entries].sort((a, b) => a.id - b.id);
  for (const entry of sorted) {
    if (entry.id <= afterEntryId) continue;
    const msg = entry.model?.[0];
    if (!msg || typeof msg !== "object") continue;
    if (entry.kind === "pi.assistant" || msg.role === "assistant") {
      hasNewAssistantEntry = true;
      const extracted = extractAssistantMessageText(msg);
      if (extracted) text = extracted;
      if (typeof msg.stopReason === "string") stopReason = msg.stopReason;
      if (typeof msg.errorMessage === "string" && msg.errorMessage.trim()) {
        errorMessage = msg.errorMessage.trim();
      }
    }
  }
  return { hasNewAssistantEntry, text, stopReason, errorMessage };
}

export function createDefaultAwpSubagentExecutor(
  deps: DefaultAwpSubagentExecutorDeps = {},
): SwarmWorkerExecutor {
  const liveSessions = new Map<string, { steer(msg: string): Promise<void>; abort(): Promise<void> }>();
  const liveCodexRuntimes = new Map<string, { send(cmd: Record<string, unknown>): Promise<unknown>; onEvent?(cb: (evt: Record<string, unknown>) => void): () => void; isStreaming?: boolean }>();
  const liveAcpRuntimes = new Map<string, { send(cmd: Record<string, unknown>): Promise<unknown>; onEvent?(cb: (evt: Record<string, unknown>) => void): () => void; isStreaming?: boolean }>();
  const loadRpcModule = deps.loadRpcModule ?? (() => import("./rpc-manager"));
  const loadSessionReader = deps.loadSessionReader ?? (() => import("./session-reader"));
  const loadSdk = deps.loadSdk ?? (() => import("@earendil-works/pi-coding-agent"));
  const loadCodexEngine = deps.loadCodexEngine ?? (() => import("./execution-engines/codex-engine"));
  const loadAcpEngine = deps.loadAcpEngine ?? (() => import("./execution-engines/acp-engine"));
  const loadPromptDelivery = deps.loadPromptDelivery ?? (() => import("./prompt-delivery"));
  const getDurableClient = deps.getDurableClient ?? (() => getDurableWorkerClient());
  const resolveProfile = deps.resolveSubagentProfileFn ?? ((cwd: string, name: string) => {
    try {
      return resolveSubagentProfile(cwd, name);
    } catch {
      return undefined;
    }
  });

  async function runDurableWorker(
    ctx: SwarmWorkerRunContext,
    roleSystemPrompt: string | undefined,
    customProfile: SubagentProfile | undefined,
  ): Promise<SwarmWorkerRunResult> {
    const durableSessionId =
      ctx.worker.durableSessionId?.trim() || `swarm:${ctx.swarmId}:${ctx.worker.id}`;
    ctx.onDurableBinding?.({ durableSessionId });

    const client = getDurableClient();
    if (!client.isEnabled()) {
      return {
        status: "failed",
        durableSessionId,
        error: "Durable Sidecar 后端已被禁用（AGENT_WEB_DURABLE_BACKEND=journal-rpc），无法执行持久化 Worker，请启用 Sidecar 或切换常规子代理。",
      };
    }

    const sidecarStatus = await client.ensureRunning();
    if (!sidecarStatus.running || !sidecarStatus.healthy) {
      return {
        status: "failed",
        durableSessionId,
        error: `Durable Sidecar 不可用（${sidecarStatus.reason || "服务未就绪"}），请检查 Sidecar 状态或改用常规子代理模式。`,
      };
    }

    if (ctx.signal.aborted) {
      return { status: "aborted", durableSessionId };
    }

    const explicitNonBuiltinProfileName =
      ctx.worker.profile && !getBuiltinRolePreset(ctx.worker.profile)
        ? ctx.worker.profile
        : undefined;
    const explicitModelSpec =
      ctx.worker.model || (explicitNonBuiltinProfileName ? customProfile?.model : undefined);
    let modelSpec = parseDurableModelSpec(explicitModelSpec);
    if (!modelSpec && ctx.board.parentSessionId) {
      try {
        const rpcMod = await loadRpcModule();
        const parent = rpcMod.getRpcSession(ctx.board.parentSessionId);
        const parentModel = parent?.isAlive()
          ? (parent.inner.model as { provider?: unknown; id?: unknown } | undefined)
          : undefined;
        if (
          parentModel
          && typeof parentModel.provider === "string"
          && typeof parentModel.id === "string"
          && parentModel.provider.trim()
          && parentModel.id.trim()
        ) {
          modelSpec = { provider: parentModel.provider.trim(), modelId: parentModel.id.trim() };
        }
      } catch {
        // Best-effort parent model hint only.
      }
    }

    const instructionsParts = [
      `[AWP Swarm Durable Worker] Swarm=${ctx.swarmId} Worker=@${ctx.worker.name} (${ctx.worker.role})`,
      roleSystemPrompt?.trim() || "",
    ].filter(Boolean);
    const instructions = instructionsParts.join("\n\n");

    const attemptTag = ctx.attempt === 1 && !ctx.repairFeedback && !ctx.decisionFeedback && ctx.worker.activeDurableRequestId
      ? ctx.worker.activeDurableRequestId
      : `swarm:${ctx.swarmId}:${ctx.worker.id}:a${ctx.attempt}:${randomUUID().slice(0, 8)}${ctx.repairFeedback ? ":fix" : ""}${ctx.decisionFeedback ? ":dec" : ""}`;

    const subStatus = await client.getSubmissionStatus?.(attemptTag, durableSessionId).catch(() => null);
    if (subStatus?.found && subStatus.settled) {
      const settledConvId = typeof subStatus.conversationId === "number"
        ? subStatus.conversationId
        : ctx.worker.durableConversationId;
      ctx.onDurableBinding?.({
        durableSessionId,
        ...(typeof settledConvId === "number" ? { durableConversationId: settledConvId } : {}),
        activeDurableRequestId: attemptTag,
      });
      let settledUsage: SwarmWorkerUsageSummary | undefined;
      try {
        const st = await client.getConversationState(durableSessionId, 0);
        if (st?.ok) {
          settledUsage = summarizeDurableEntriesUsage(st.entries) ?? undefined;
        }
      } catch {}
      const failedStatus = subStatus.status === "failed" || subStatus.status === "aborted" || subStatus.status === "cancelled" || subStatus.status === "unanswered";
      if (failedStatus) {
        return {
          status: subStatus.status === "aborted" || subStatus.status === "cancelled" ? "aborted" : "failed",
          durableSessionId,
          ...(typeof settledConvId === "number" ? { durableConversationId: settledConvId } : {}),
          ...(settledUsage ? { usage: settledUsage } : {}),
          error: `Sidecar 离线期间任务以 ${subStatus.status} 结束（未重复重跑）`,
        };
      }
      return {
        status: "done",
        durableSessionId,
        ...(typeof settledConvId === "number" ? { durableConversationId: settledConvId } : {}),
        ...(settledUsage ? { usage: settledUsage } : {}),
        summary: subStatus.assistantText?.trim() || "Durable Worker 已在离线期间完成执行",
      };
    }

    const prevState = await client.getConversationState(durableSessionId).catch(() => null);
    const canAttachExistingActive = Boolean(
      (subStatus?.found && subStatus.active)
      || (
        ctx.worker.durableSessionId
        && prevState?.exists
        && prevState.active
        && typeof prevState.conversationId === "number"
        && ctx.attempt === 1
        && !ctx.repairFeedback
        && !ctx.decisionFeedback
      ),
    );

    let conversationId: number | undefined =
      typeof subStatus?.conversationId === "number"
        ? subStatus.conversationId
        : (typeof prevState?.conversationId === "number" ? prevState.conversationId : ctx.worker.durableConversationId);
    let baselineEntryId = prevState?.exists ? (prevState.latestEntryId ?? 0) : 0;
    let initialSawActive = false;

    if (canAttachExistingActive && typeof conversationId === "number") {
      baselineEntryId = 0;
      initialSawActive = true;
      ctx.onDurableBinding?.({ durableSessionId, durableConversationId: conversationId, activeDurableRequestId: attemptTag });
    } else {
      ctx.onDurableBinding?.({ durableSessionId, activeDurableRequestId: attemptTag });
      const submitted = await client.submit({
        sessionId: durableSessionId,
        prompt: ctx.prompt,
        cwd: ctx.workspaceCwd,
        requestId: attemptTag,
        whenBusy: "followUp",
        ...(ctx.readOnly ? { readOnly: true } : {}),
        swarmContext: {
          swarmId: ctx.swarmId,
          workerId: ctx.worker.id,
          workerName: ctx.worker.name,
          readOnly: ctx.readOnly,
          ...(ctx.store ? { boardsDir: ctx.store.getBoardsDir() } : {}),
        },
        ...(modelSpec ? { model: modelSpec } : {}),
        ...(instructions ? { instructions } : {}),
      });
      if (!submitted.ok) {
        return {
          status: "failed",
          durableSessionId,
          error: `Durable Sidecar 提交失败（${submitted.reason || "Sidecar 暂不可用"}），已阻断当前持久化任务。`,
        };
      }
      conversationId = submitted.conversationId;
      baselineEntryId = Math.max(baselineEntryId, submitted.baselineEntryId ?? 0);
      ctx.onDurableBinding?.({ durableSessionId, durableConversationId: conversationId, activeDurableRequestId: attemptTag });
    }

    return await new Promise<SwarmWorkerRunResult>((resolveResult) => {
      let sawActive = initialSawActive;
      let hasNewAssistantEntry = false;
      let latestAssistantText = "";
      let lastEmittedAssistantText = "";
      let latestStopReason: string | undefined;
      let latestErrorMessage: string | undefined;
      let latestRunFailure: { reason: string; detail?: string } | null = null;
      let lastSeenEntryId = baselineEntryId;
      let lastToolNamesKey = "";
      let lastToolUpdateAt = 0;
      let lastToolProgressSummary = "";
      const completedToolCallIds = new Set<string>();
      const syncedSwarmToolCallIds = new Set<string>();
      let settled = false;
      let settling = false;
      let subscription: DurableWorkerEventSubscription | null = null;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let abortGraceTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (abortGraceTimer) {
          clearTimeout(abortGraceTimer);
          abortGraceTimer = null;
        }
        ctx.signal.removeEventListener("abort", onAbort);
        if (subscription) {
          try {
            subscription.close();
          } catch {}
          subscription = null;
        }
      };

      const finish = (result: SwarmWorkerRunResult) => {
        if (settled || settling) return;
        settling = true;
        cleanup();
        void (async () => {
          let usage: SwarmWorkerUsageSummary | undefined = result.usage;
          if (!usage) {
            try {
              const st = await client.getConversationState(durableSessionId, 0);
              if (st?.ok) {
                usage = summarizeDurableEntriesUsage(st.entries) ?? undefined;
              }
            } catch {}
          }
          settled = true;
          resolveResult({ ...result, ...(usage ? { usage } : {}) });
        })();
      };

      const evaluateCompletion = (isActive: boolean) => {
        if (settled) return;
        if (isActive) {
          sawActive = true;
          return;
        }
        if (!sawActive && !hasNewAssistantEntry && !latestRunFailure) {
          return;
        }
        if (ctx.signal.aborted || latestRunFailure?.reason === "aborted" || latestStopReason === "aborted") {
          if (latestAssistantText) ctx.onUpdate?.({ summary: latestAssistantText });
          finish({
            status: "aborted",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            ...(latestAssistantText ? { summary: latestAssistantText } : {}),
          });
          return;
        }
        if (latestRunFailure) {
          finish({
            status: "failed",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            error: latestRunFailure.detail || latestRunFailure.reason || "Durable Sidecar 任务执行失败",
          });
          return;
        }
        if (latestStopReason === "error" || latestErrorMessage) {
          finish({
            status: "failed",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            error: latestErrorMessage || "Durable Sidecar 模型调用失败",
          });
          return;
        }
        if (!latestAssistantText) {
          finish({
            status: "failed",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            error: "Durable Sidecar 未返回有效文本输出",
          });
          return;
        }
        ctx.onUpdate?.({ summary: latestAssistantText });
        finish({
          status: "done",
          durableSessionId,
          ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
          summary: latestAssistantText,
        });
      };

      const applyView = (view: DurableConversationStreamView | DurableConversationStateResponse) => {
        if (settled) return;
        if (typeof view.conversationId === "number" && view.conversationId > 0 && view.conversationId !== conversationId) {
          conversationId = view.conversationId;
          ctx.onDurableBinding?.({ durableSessionId, durableConversationId: conversationId });
        }
        const entries = Array.isArray(view.entries) ? view.entries : [];
        const parsed = extractDurableAssistantOutcome(entries, baselineEntryId);
        if (parsed.hasNewAssistantEntry) hasNewAssistantEntry = true;
        if (parsed.text) {
          latestAssistantText = parsed.text;
          if (parsed.text !== lastEmittedAssistantText) {
            lastEmittedAssistantText = parsed.text;
            ctx.onUpdate?.({ summary: parsed.text });
          }
        }
        if (parsed.stopReason) latestStopReason = parsed.stopReason;
        if (parsed.errorMessage) latestErrorMessage = parsed.errorMessage;
        for (const entry of entries) {
          if (typeof entry.id === "number" && entry.id > lastSeenEntryId) {
            lastSeenEntryId = entry.id;
          }
          if (typeof entry.id === "number" && entry.id > baselineEntryId) {
            const msg = entry.model?.[0];
            if (msg && typeof msg === "object" && (entry.kind === "pi.toolResult" || msg.role === "toolResult")) {
              const callId = typeof msg.toolCallId === "string" && msg.toolCallId.trim()
                ? msg.toolCallId.trim()
                : `entry:${entry.id}`;
              completedToolCallIds.add(callId);
            }
          }
        }
        if (typeof view.latestEntryId === "number" && view.latestEntryId > lastSeenEntryId) {
          lastSeenEntryId = view.latestEntryId;
        }

        const partialGen = view.live?.generation?.message;
        let emittedPartialThisView = false;
        if (partialGen && typeof partialGen === "object") {
          const partialText = extractAssistantMessageText(partialGen);
          if (partialText && partialText !== latestAssistantText) {
            latestAssistantText = partialText;
            lastEmittedAssistantText = partialText;
            emittedPartialThisView = true;
            ctx.onUpdate?.({ summary: partialText });
          }
        }

        const failure = view.runFailure ?? view.live?.runFailure ?? null;
        if (failure) {
          latestRunFailure = { reason: failure.reason, detail: failure.detail };
        }

        const isActive = Boolean(view.active || view.live?.run);
        if (isActive && !emittedPartialThisView) {
          type RawToolSlot = { callId?: unknown; name?: unknown; status?: unknown; summary?: unknown };
          const liveObj = view.live && typeof view.live === "object"
            ? (view.live as DurableLiveState & { toolSlots?: RawToolSlot[] })
            : null;
          const topSlots: RawToolSlot[] = Array.isArray(liveObj?.tools)
            ? liveObj.tools
            : Array.isArray(liveObj?.toolSlots)
              ? liveObj.toolSlots
              : [];
          const nestedSlots: RawToolSlot[] = Array.isArray(liveObj?.nestedTools)
            ? liveObj.nestedTools
            : [];
          const allSlots = [...topSlots, ...nestedSlots];
          const seenSlotCallIds = new Set<string>();
          const activeToolNames: string[] = [];
          let anonymousDoneCount = 0;

          for (const slot of allSlots) {
            if (!slot || typeof slot !== "object") continue;
            const callId = typeof slot.callId === "string" && slot.callId.trim() ? slot.callId.trim() : "";
            if (callId) {
              if (seenSlotCallIds.has(callId)) continue;
              seenSlotCallIds.add(callId);
            }
            const name = typeof slot.name === "string" && slot.name.trim() ? slot.name.trim() : "";
            const status = typeof slot.status === "string" ? slot.status : "";
            const isSlotDone = status === "done" || Boolean(slot.summary);
            if (isSlotDone) {
              if (callId) completedToolCallIds.add(callId);
              else anonymousDoneCount += 1;
              if (
                (name === "swarm_post_message" || name === "swarm_spawn_worker")
                && !syncedSwarmToolCallIds.has(callId || `anon:${name}:${anonymousDoneCount}`)
              ) {
                syncedSwarmToolCallIds.add(callId || `anon:${name}:${anonymousDoneCount}`);
                ctx.onBoardMutated?.();
              }
            } else if (name && !activeToolNames.includes(name)) {
              activeToolNames.push(name);
            }
          }

          const completedCount = completedToolCallIds.size + anonymousDoneCount;
          if (activeToolNames.length > 0) {
            const namesKey = activeToolNames.join(", ");
            const progressSummary = completedCount > 0
              ? `执行工具：${namesKey}（已完成 ${completedCount} 步）`
              : `执行工具：${namesKey}`;
            const now = Date.now();
            const namesChanged = namesKey !== lastToolNamesKey;
            const intervalElapsed = now - lastToolUpdateAt >= 1500;
            if ((namesChanged || intervalElapsed) && progressSummary !== lastToolProgressSummary) {
              lastToolNamesKey = namesKey;
              lastToolUpdateAt = now;
              lastToolProgressSummary = progressSummary;
              ctx.onUpdate?.({ summary: progressSummary });
            }
          } else if (completedCount > 0) {
            const progressSummary = `已完成 ${completedCount} 步工具调用`;
            const now = Date.now();
            const intervalElapsed = now - lastToolUpdateAt >= 1500;
            if ((intervalElapsed || !lastToolProgressSummary) && progressSummary !== lastToolProgressSummary) {
              lastToolNamesKey = "";
              lastToolUpdateAt = now;
              lastToolProgressSummary = progressSummary;
              ctx.onUpdate?.({ summary: progressSummary });
            }
          }
        }

        evaluateCompletion(isActive);
      };

      const startPollingFallback = () => {
        if (settled || pollTimer) return;
        const pollOnce = async () => {
          if (settled) return;
          const state = await client.getConversationState(durableSessionId, lastSeenEntryId).catch(() => null);
          if (!state || settled) return;
          applyView(state);
        };
        void pollOnce();
        pollTimer = setInterval(() => {
          void pollOnce();
        }, 120);
        pollTimer.unref?.();
      };

      const onAbort = () => {
        if (settled) return;
        void client
          .abort({
            sessionId: durableSessionId,
            ...(typeof conversationId === "number" ? { conversationId } : {}),
          })
          .catch(() => {});
        abortGraceTimer = setTimeout(() => {
          finish({
            status: "aborted",
            durableSessionId,
            ...(typeof conversationId === "number" ? { durableConversationId: conversationId } : {}),
            ...(latestAssistantText ? { summary: latestAssistantText } : {}),
          });
        }, 400);
        abortGraceTimer.unref?.();
      };

      ctx.signal.addEventListener("abort", onAbort, { once: true });

      void client
        .subscribeConversationStream(
          durableSessionId,
          (view) => applyView(view),
          {
            afterEntryId: baselineEntryId,
            onError: () => {
              startPollingFallback();
            },
            onEnd: () => {
              if (!settled) {
                startPollingFallback();
              }
            },
          },
        )
        .then((sub) => {
          if (settled) {
            sub?.close();
            return;
          }
          if (!sub) {
            startPollingFallback();
            return;
          }
          subscription = sub;
        })
        .catch(() => {
          startPollingFallback();
        });
    });
  }

  async function sendCodexCommandWithOptionalDelivery(
    codexSessionId: string,
    runtime: { send(cmd: Record<string, unknown>): Promise<unknown> },
    command: { type: "prompt"; message: string; streamingBehavior?: "steer" | "followUp" },
  ): Promise<void> {
    const requestId = randomUUID();
    const clientAttemptId = randomBytes(16).toString("hex");
    const promptCmd: Record<string, unknown> = {
      type: "prompt",
      requestId,
      clientAttemptId,
      message: command.message,
      ...(command.streamingBehavior ? { streamingBehavior: command.streamingBehavior } : {}),
    };
    const deliveryMod = await loadPromptDelivery().catch(() => null);
    if (deliveryMod?.runPromptDelivery) {
      await deliveryMod.runPromptDelivery(codexSessionId, requestId, promptCmd, async (nativeAttemptId) => {
        return await runtime.send({
          ...promptCmd,
          ...(nativeAttemptId ? { nativeAttemptId } : {}),
        });
      });
      return;
    }
    await runtime.send(promptCmd);
  }

  async function runCodexWorker(
    ctx: SwarmWorkerRunContext,
    roleSystemPrompt: string | undefined,
    explicitModel: string | undefined,
  ): Promise<SwarmWorkerRunResult> {
    const codexMod = await loadCodexEngine();
    const connectionId = ctx.worker.codexConnectionId ?? ctx.board.codexConnectionId;
    let codexSessionId = ctx.worker.subagentSessionId?.startsWith("codex:")
      ? ctx.worker.subagentSessionId
      : "";
    let runtime:
      | {
          id?: string;
          isStreaming?: boolean;
          streamingMessage?: unknown;
          send(cmd: Record<string, unknown>): Promise<unknown>;
          onEvent?(listener: (evt: Record<string, unknown>) => void): () => void;
        }
      | undefined;

    if (codexSessionId) {
      runtime = await codexMod.getCodexRuntime(codexSessionId).catch(() => undefined);
      if (!runtime) codexSessionId = "";
    }
    if (!codexSessionId) {
      const created = await codexMod.createCodexSession(
        ctx.workspaceCwd,
        {
          type: "ensure_session",
          ...(explicitModel ? { modelId: explicitModel } : {}),
        },
        connectionId,
      );
      codexSessionId = created.sessionId;
      runtime = await codexMod.getCodexRuntime(codexSessionId);
    }

    if (!runtime || !codexSessionId) {
      return { status: "failed", error: "无法创建或连接 Codex Worker 会话" };
    }

    ctx.onSessionId(codexSessionId);
    liveCodexRuntimes.set(codexSessionId, runtime);

    if (ctx.signal.aborted) {
      liveCodexRuntimes.delete(codexSessionId);
      return { status: "aborted", subagentSessionId: codexSessionId };
    }

    const composedPrompt = [
      `[AWP Swarm Codex Worker] Swarm=${ctx.swarmId} Worker=@${ctx.worker.name} (${ctx.worker.role})`,
      roleSystemPrompt?.trim() ? roleSystemPrompt.trim() : "",
      "工作要求：仅在当前分配工作区内完成职责，不要虚构未执行的测试或命令输出；若需用户拍板，请单独一行输出 `[need_decision]` 标记及问题与选项。",
      ctx.prompt,
    ]
      .filter(Boolean)
      .join("\n\n");

    let latestSummary = "";
    let latestUsage: SwarmWorkerUsageSummary | undefined;
    let promptError: string | undefined;
    let settled = false;
    let lastEmitAt = 0;
    let unsubscribe: (() => void) | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;

    const emitLive = (text: string, force = false) => {
      const clean = text.trim();
      if (!clean) return;
      latestSummary = clean;
      const now = Date.now();
      if (force || now - lastEmitAt >= 600) {
        lastEmitAt = now;
        ctx.onUpdate({ summary: clean });
      }
    };

    try {
      return await new Promise<SwarmWorkerRunResult>((resolve) => {
        const finish = (res: SwarmWorkerRunResult) => {
          if (settled) return;
          settled = true;
          if (pollTimer) clearInterval(pollTimer);
          unsubscribe?.();
          ctx.signal.removeEventListener("abort", onAbort);
          liveCodexRuntimes.delete(codexSessionId);
          resolve(res);
        };

        const completeFromOutput = () => {
          if (promptError) {
            finish({
              status: "failed",
              subagentSessionId: codexSessionId,
              error: promptError,
              ...(latestUsage ? { usage: latestUsage } : {}),
            });
            return;
          }
          const summary = latestSummary.trim();
          if (!summary) {
            finish({
              status: "failed",
              subagentSessionId: codexSessionId,
              error: "Codex Worker 未返回有效输出",
              ...(latestUsage ? { usage: latestUsage } : {}),
            });
            return;
          }
          const decision = parseNeedDecisionMarker(summary);
          if (decision) {
            finish({
              status: "waiting_decision",
              subagentSessionId: codexSessionId,
              summary,
              decision,
              ...(latestUsage ? { usage: latestUsage } : {}),
            });
            return;
          }
          ctx.onUpdate({ summary });
          finish({
            status: "done",
            subagentSessionId: codexSessionId,
            summary,
            ...(latestUsage ? { usage: latestUsage } : {}),
          });
        };

        const onAbort = () => {
          void runtime!.send({ type: "abort" }).catch(() => {});
          finish({
            status: "aborted",
            subagentSessionId: codexSessionId,
            ...(latestSummary ? { summary: latestSummary } : {}),
            ...(latestUsage ? { usage: latestUsage } : {}),
          });
        };
        ctx.signal.addEventListener("abort", onAbort, { once: true });

        if (typeof runtime!.onEvent === "function") {
          unsubscribe = runtime!.onEvent((evt) => {
            if (settled || !evt || typeof evt !== "object") return;
            const kind = typeof evt.type === "string" ? evt.type : "";
            if (kind === "message_start" || kind === "message_update") {
              const text = extractAssistantMessageText(evt.message);
              if (text) emitLive(text);
            } else if (kind === "message_end") {
              const msg = evt.message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown } | undefined;
              if (msg?.role === "assistant") {
                const text = extractAssistantMessageText(msg);
                if (text) emitLive(text, true);
                if (msg.stopReason === "error" || (typeof msg.errorMessage === "string" && msg.errorMessage.trim())) {
                  promptError = typeof msg.errorMessage === "string" ? msg.errorMessage.trim() : "Codex 模型调用失败";
                }
              }
            } else if (kind === "session_usage" && evt.usage && typeof evt.usage === "object") {
              const u = evt.usage as { contextUsage?: { tokens?: unknown } };
              const tokens = typeof u.contextUsage?.tokens === "number" ? u.contextUsage.tokens : 0;
              if (tokens > 0 && !latestUsage) {
                latestUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, cost: null };
              }
            } else if (kind === "prompt_error" && typeof evt.errorMessage === "string") {
              promptError = evt.errorMessage.trim() || "Codex 执行失败";
              completeFromOutput();
            } else if (kind === "session_shutdown") {
              promptError = promptError || "Codex 会话连接已中断";
              completeFromOutput();
            } else if (kind === "agent_end" || kind === "agent_settled" || kind === "prompt_done") {
              const runtimeMsgText = extractAssistantMessageText(runtime?.streamingMessage);
              if (runtimeMsgText && !latestSummary) emitLive(runtimeMsgText, true);
              completeFromOutput();
            }
          });
        }

        let dispatched = false;
        pollTimer = setInterval(() => {
          if (settled || !dispatched) return;
          void runtime!
            .send({ type: "get_state" })
            .then((state) => {
              if (settled || !state || typeof state !== "object") return;
              const rec = state as { isStreaming?: unknown; isPromptRunning?: unknown };
              if (rec.isStreaming === false && rec.isPromptRunning === false && (latestSummary || promptError)) {
                completeFromOutput();
              }
            })
            .catch(() => {});
        }, 1200);
        pollTimer.unref?.();

        void sendCodexCommandWithOptionalDelivery(codexSessionId, runtime!, {
          type: "prompt",
          message: composedPrompt,
        })
          .then(() => {
            dispatched = true;
          })
          .catch((error) => {
            finish({
              status: "failed",
              subagentSessionId: codexSessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          });
      });
    } finally {
      liveCodexRuntimes.delete(codexSessionId);
    }
  }

  async function runAcpWorker(
    ctx: SwarmWorkerRunContext,
    roleSystemPrompt: string | undefined,
    explicitModel: string | undefined,
  ): Promise<SwarmWorkerRunResult> {
    const acpMod = await loadAcpEngine();
    let acpSessionId = ctx.worker.subagentSessionId?.startsWith("acp:")
      ? ctx.worker.subagentSessionId
      : "";
    let runtime:
      | {
          id?: string;
          isStreaming?: boolean;
          send(cmd: Record<string, unknown>): Promise<unknown>;
          onEvent?(listener: (evt: Record<string, unknown>) => void): () => void;
        }
      | undefined;

    if (acpSessionId) {
      runtime = await acpMod.getAcpRuntime(acpSessionId).catch(() => undefined);
      if (!runtime) acpSessionId = "";
    }
    if (!acpSessionId) {
      const created = await acpMod.createAcpSession(ctx.workspaceCwd, {
        type: "ensure_session",
        ...(explicitModel ? { modelId: explicitModel } : {}),
        ...(ctx.readOnly ? { modeId: "plan" } : {}),
        sessionName: `Swarm @${ctx.worker.name}`,
      });
      acpSessionId = typeof created.sessionId === "string" ? created.sessionId : "";
      if (acpSessionId) {
        runtime = await acpMod.getAcpRuntime(acpSessionId);
      }
    }

    if (!runtime || !acpSessionId) {
      return { status: "failed", error: "无法创建或连接 Antigravity (ACP) Worker 会话" };
    }

    ctx.onSessionId(acpSessionId);
    liveAcpRuntimes.set(acpSessionId, runtime);

    if (ctx.signal.aborted) {
      liveAcpRuntimes.delete(acpSessionId);
      return { status: "aborted", subagentSessionId: acpSessionId };
    }

    const composedPrompt = [
      `[AWP Swarm Antigravity Worker] Swarm=${ctx.swarmId} Worker=@${ctx.worker.name} (${ctx.worker.role})`,
      roleSystemPrompt?.trim() ? roleSystemPrompt.trim() : "",
      "工作要求：仅在当前分配工作区内完成职责，不要虚构未执行的测试或命令输出；若需用户拍板，请单独一行输出 `[need_decision]` 标记及问题与选项。",
      ctx.prompt,
    ]
      .filter(Boolean)
      .join("\n\n");

    let latestSummary = "";
    let latestUsage: SwarmWorkerUsageSummary | undefined;
    let promptError: string | undefined;
    let settled = false;
    let lastEmitAt = 0;
    let unsubscribe: (() => void) | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;

    const emitLive = (text: string, force = false) => {
      const clean = text.trim();
      if (!clean) return;
      latestSummary = clean;
      const now = Date.now();
      if (force || now - lastEmitAt >= 600) {
        lastEmitAt = now;
        ctx.onUpdate({ summary: clean });
      }
    };

    try {
      return await new Promise<SwarmWorkerRunResult>((resolve) => {
        const finish = (res: SwarmWorkerRunResult) => {
          if (settled) return;
          settled = true;
          if (pollTimer) clearInterval(pollTimer);
          unsubscribe?.();
          ctx.signal.removeEventListener("abort", onAbort);
          liveAcpRuntimes.delete(acpSessionId);
          resolve(res);
        };

        const completeFromOutput = () => {
          if (promptError) {
            finish({
              status: "failed",
              subagentSessionId: acpSessionId,
              error: promptError,
              ...(latestUsage ? { usage: latestUsage } : {}),
            });
            return;
          }
          const summary = latestSummary.trim();
          if (!summary) {
            finish({
              status: "failed",
              subagentSessionId: acpSessionId,
              error: "Antigravity Worker 未返回有效输出",
              ...(latestUsage ? { usage: latestUsage } : {}),
            });
            return;
          }
          const decision = parseNeedDecisionMarker(summary);
          if (decision) {
            finish({
              status: "waiting_decision",
              subagentSessionId: acpSessionId,
              summary,
              decision,
              ...(latestUsage ? { usage: latestUsage } : {}),
            });
            return;
          }
          ctx.onUpdate({ summary });
          finish({
            status: "done",
            subagentSessionId: acpSessionId,
            summary,
            ...(latestUsage ? { usage: latestUsage } : {}),
          });
        };

        const onAbort = () => {
          void runtime!.send({ type: "abort" }).catch(() => {});
          finish({
            status: "aborted",
            subagentSessionId: acpSessionId,
            ...(latestSummary ? { summary: latestSummary } : {}),
            ...(latestUsage ? { usage: latestUsage } : {}),
          });
        };
        ctx.signal.addEventListener("abort", onAbort, { once: true });

        if (typeof runtime!.onEvent === "function") {
          unsubscribe = runtime!.onEvent((evt) => {
            if (settled || !evt || typeof evt !== "object") return;
            const kind = typeof evt.type === "string" ? evt.type : "";
            if (kind === "message_start" || kind === "message_update") {
              const text = extractAssistantMessageText(evt.message);
              if (text) emitLive(text);
            } else if (kind === "message_end") {
              const msg = evt.message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown } | undefined;
              if (msg?.role === "assistant") {
                const text = extractAssistantMessageText(msg);
                if (text) emitLive(text, true);
                if (msg.stopReason === "error" || (typeof msg.errorMessage === "string" && msg.errorMessage.trim())) {
                  promptError = typeof msg.errorMessage === "string" ? msg.errorMessage.trim() : "Antigravity 模型调用失败";
                }
              }
            } else if (kind === "session_usage" && evt.usage && typeof evt.usage === "object") {
              const u = evt.usage as { tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number }; contextUsage?: { tokens?: number } };
              const total = typeof u.tokens?.total === "number" ? u.tokens.total : (typeof u.contextUsage?.tokens === "number" ? u.contextUsage.tokens : 0);
              if (total > 0) {
                latestUsage = {
                  input: u.tokens?.input ?? 0,
                  output: u.tokens?.output ?? 0,
                  cacheRead: u.tokens?.cacheRead ?? 0,
                  cacheWrite: u.tokens?.cacheWrite ?? 0,
                  totalTokens: total,
                  cost: null,
                };
              }
            } else if (kind === "prompt_error" && typeof evt.errorMessage === "string") {
              promptError = evt.errorMessage.trim() || "Antigravity 执行失败";
              completeFromOutput();
            } else if (kind === "session_shutdown") {
              promptError = promptError || "Antigravity 会话连接已中断";
              completeFromOutput();
            } else if (kind === "agent_end" || kind === "agent_settled" || kind === "prompt_done") {
              completeFromOutput();
            }
          });
        }

        let dispatched = false;
        pollTimer = setInterval(() => {
          if (settled || !dispatched) return;
          void runtime!
            .send({ type: "get_state" })
            .then((state) => {
              if (settled || !state || typeof state !== "object") return;
              const rec = state as { isStreaming?: unknown };
              if (rec.isStreaming === false && (latestSummary || promptError)) {
                completeFromOutput();
              }
            })
            .catch(() => {});
        }, 1200);
        pollTimer.unref?.();

        void runtime!.send({ type: "prompt", message: composedPrompt, requestId: randomUUID() })
          .then(() => {
            dispatched = true;
          })
          .catch((error) => {
            finish({
              status: "failed",
              subagentSessionId: acpSessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          });
      });
    } finally {
      liveAcpRuntimes.delete(acpSessionId);
    }
  }

  return {
    async runWorker(ctx) {
      const profileLookupName = ctx.worker.profile || ctx.worker.rolePreset || "";
      const customProfile = profileLookupName ? resolveProfile(ctx.workspaceCwd, profileLookupName) : undefined;
      const rolePreset =
        getBuiltinRolePreset(ctx.worker.rolePreset)
        ?? getBuiltinRolePreset(ctx.worker.profile)
        ?? getBuiltinRolePreset(ctx.worker.role)
        ?? getBuiltinRolePreset(ctx.worker.name);
      const roleSystemPrompt = customProfile?.systemPrompt?.trim() || rolePreset?.systemPrompt;
      const engine = ctx.worker.executionEngine ?? ctx.board.executionEngine ?? "pi";
      if (engine === "codex") {
        const codexModel = ctx.worker.model || customProfile?.model;
        return await runCodexWorker(ctx, roleSystemPrompt, codexModel);
      }
      if (engine === "acp") {
        const acpModel = ctx.worker.model || customProfile?.model;
        return await runAcpWorker(ctx, roleSystemPrompt, acpModel);
      }
      const backend = ctx.worker.executionBackend ?? ctx.board.executionBackend ?? "subagent";

      if (backend === "durable") {
        return await runDurableWorker(ctx, roleSystemPrompt, customProfile);
      }
      const parentSessionId = ctx.board.parentSessionId;
      if (!parentSessionId) {
        return {
          status: "failed",
          error: "未绑定活跃父会话，无法派生默认 Pi 子代理（请从会话中启动或使用自定义执行器）",
        };
      }

      const rpcMod = await loadRpcModule();
      let parent = rpcMod.getRpcSession(parentSessionId);
      if (!parent?.isAlive()) {
        try {
          const sessionReader = await loadSessionReader();
          const sessionFile = await sessionReader.resolveSessionPath(parentSessionId).catch(() => null);
          const startFn = rpcMod.startRpcSession as unknown as (
            ...args: unknown[]
          ) => Promise<{ session?: typeof parent } | typeof parent | undefined>;
          let wakeResult: { session?: typeof parent } | typeof parent | undefined;
          if (sessionFile) {
            wakeResult = await startFn(parentSessionId, sessionFile, undefined);
          } else if (rpcMod.startRpcSession.length <= 1) {
            wakeResult = await startFn(parentSessionId);
          } else if (ctx.workspaceCwd) {
            wakeResult = await startFn(
              parentSessionId,
              "",
              ctx.workspaceCwd,
              UUID_PATTERN.test(parentSessionId) ? { newSessionId: parentSessionId } : undefined,
            );
          } else {
            throw new Error("未找到父会话持久化文件且缺少工作区目录");
          }
          parent = (
            wakeResult && typeof wakeResult === "object" && "session" in wakeResult
              ? wakeResult.session
              : (wakeResult as typeof parent)
          ) ?? rpcMod.getRpcSession(parentSessionId);
        } catch (wakeError) {
          return {
            status: "failed",
            error: `父会话当前未处于活跃状态且自动唤醒失败：${wakeError instanceof Error ? wakeError.message : String(wakeError)}`,
          };
        }
      }
      if (!parent?.isAlive()) {
        return {
          status: "failed",
          error: "父会话当前未处于活跃状态，无法派生子代理",
        };
      }

      const roleTools = customProfile?.tools?.length
        ? [...customProfile.tools]
        : rolePreset?.readOnly && rolePreset.tools?.length
          ? [...rolePreset.tools]
          : undefined;
      const readOnlyWorker = isSwarmWorkerReadOnly(ctx.worker, customProfile);
      const effectiveTools = mergeSwarmToolsIntoAllowlist(roleTools, readOnlyWorker);
      const swarmTools = createSwarmWorkerTools({
        swarmId: ctx.swarmId,
        workerId: ctx.worker.id,
        workerName: ctx.worker.name,
        readOnly: readOnlyWorker,
        store: ctx.store ?? deps.store ?? getSwarmBoardStore(),
        spawnDynamicWorker: readOnlyWorker ? undefined : (ctx.spawnDynamicWorker ?? deps.spawnDynamicWorker),
        redactPaths: [ctx.workspaceCwd],
      });

      const sdk = await loadSdk();
      const agentDir = sdk.getAgentDir();
      const parentModelRuntime = (parent.inner as unknown as { modelRuntime?: unknown }).modelRuntime;
      const settingsManager = sdk.SettingsManager.create(ctx.workspaceCwd, agentDir);
      const allowProjectConfig = mayReadProjectConfigNow(ctx.workspaceCwd, agentDir);
      const services = await sdk.createAgentSessionServices({
        cwd: ctx.workspaceCwd,
        agentDir,
        modelRuntime: parentModelRuntime as never,
        settingsManager,
        resourceLoaderOptions: {
          noExtensions: false,
          noSkills: !allowProjectConfig,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: !allowProjectConfig,
          ...(roleSystemPrompt ? { appendSystemPrompt: [roleSystemPrompt] } : {}),
        },
      });

      const runtimeForModels = (services.modelRuntime ?? parentModelRuntime) as ModelRuntimeLike | undefined;
      const explicitNonBuiltinProfileName =
        ctx.worker.profile && !getBuiltinRolePreset(ctx.worker.profile)
          ? ctx.worker.profile
          : undefined;
      const explicitModelSpec =
        ctx.worker.model || (explicitNonBuiltinProfileName ? customProfile?.model : undefined);
      const profileModel = resolveProfileModel(explicitModelSpec, runtimeForModels);
      const resolvedModel = await resolveWorkerDefaultModel(
        profileModel ?? parent.inner.model,
        runtimeForModels,
        settingsManager as unknown as SettingsManagerLike,
      );
      if (!resolvedModel) {
        return {
          status: "failed",
          error: "未找到可用默认模型（父会话模型为空且 modelRuntime 无可用模型）",
        };
      }

      const sessionManager = sdk.SessionManager.create(ctx.workspaceCwd, undefined, {
        parentSession: parent.sessionFile || undefined,
      });
      try {
        sessionManager.appendCustomEntry("pi-web:swarm-worker", {
          version: 1,
          swarmId: ctx.swarmId,
          workerId: ctx.worker.id,
          workerName: ctx.worker.name,
          role: ctx.worker.role,
          parentSessionId,
          parentSessionPath: parent.sessionFile || "",
          description: ctx.worker.name || ctx.worker.role || "Swarm Worker",
          createdAt: new Date().toISOString(),
        });
      } catch {
        // Session classification also recognizes the AWP worker prompt prefix.
      }
      const { session: childSession } = await sdk.createAgentSessionFromServices({
        services,
        sessionManager,
        model: resolvedModel as never,
        ...(effectiveTools ? { tools: effectiveTools } : {}),
        customTools: swarmTools,
      });

      const subagentSessionId = childSession.sessionId;
      ctx.onSessionId(subagentSessionId);
      liveSessions.set(subagentSessionId, {
        steer: async (msg) => {
          await childSession.steer(msg);
        },
        abort: async () => {
          await childSession.abort();
        },
      });

      let streamedSummary = "";
      let lastAssistantStopReason: string | undefined;
      let lastAssistantErrorMessage: string | undefined;
      let lastLiveUpdateAt = 0;
      let completedToolsCount = 0;
      const activeToolMap = new Map<string, string>();
      const emitLiveSummary = (summaryText: string, force = false) => {
        const clean = summaryText.trim();
        if (!clean) return;
        const now = Date.now();
        if (!force && now - lastLiveUpdateAt < 800) return;
        lastLiveUpdateAt = now;
        streamedSummary = clean;
        ctx.onUpdate?.({ summary: clean });
      };
      let unsubscribeChild: (() => void) | undefined;
      if (typeof (childSession as { subscribe?: unknown }).subscribe === "function") {
        unsubscribeChild = childSession.subscribe((event: unknown) => {
          if (!event || typeof event !== "object") return;
          const rec = event as {
            type?: unknown;
            message?: unknown;
            toolCallId?: unknown;
            toolName?: unknown;
            name?: unknown;
          };
          if (rec.type === "tool_execution_start") {
            const callId = typeof rec.toolCallId === "string" && rec.toolCallId ? rec.toolCallId : String(activeToolMap.size);
            const tName = typeof rec.toolName === "string" ? rec.toolName : (typeof rec.name === "string" ? rec.name : "tool");
            activeToolMap.set(callId, tName);
            const names = Array.from(new Set(activeToolMap.values())).join(", ");
            emitLiveSummary(
              completedToolsCount > 0 ? `执行工具：${names}（已完成 ${completedToolsCount} 步）` : `执行工具：${names}`,
              true,
            );
          } else if (rec.type === "tool_execution_end") {
            const callId = typeof rec.toolCallId === "string" && rec.toolCallId ? rec.toolCallId : "";
            if (callId) activeToolMap.delete(callId);
            completedToolsCount += 1;
            const remaining = Array.from(new Set(activeToolMap.values())).join(", ");
            emitLiveSummary(
              remaining ? `执行工具：${remaining}（已完成 ${completedToolsCount} 步）` : `已完成 ${completedToolsCount} 步工具调用`,
            );
          } else if (rec.type === "message_update" && rec.message && typeof rec.message === "object") {
            const text = extractAssistantMessageText(rec.message);
            if (text) emitLiveSummary(text);
          } else if (rec.type === "message_end" && (rec.message as { role?: unknown } | undefined)?.role === "assistant") {
            const msg = rec.message as { stopReason?: unknown; errorMessage?: unknown };
            lastAssistantStopReason = typeof msg.stopReason === "string" ? msg.stopReason : undefined;
            lastAssistantErrorMessage =
              typeof msg.errorMessage === "string" && msg.errorMessage.trim()
                ? msg.errorMessage.trim()
                : undefined;
            const text = extractAssistantMessageText(rec.message);
            if (text) {
              emitLiveSummary(text, true);
            }
          }
        });
      }

      const onAbort = () => {
        void childSession.abort().catch(() => {});
      };
      if (ctx.signal.aborted) {
        unsubscribeChild?.();
        liveSessions.delete(subagentSessionId);
        try { (childSession as { dispose?: () => void }).dispose?.(); } catch {}
        return { status: "aborted", subagentSessionId };
      }
      ctx.signal.addEventListener("abort", onAbort, { once: true });

      try {
        await childSession.prompt(ctx.prompt, { source: "rpc" });
        const sessionMessages =
          (childSession as { messages?: unknown[] }).messages ??
          (childSession as { agent?: { state?: { messages?: unknown[] } } }).agent?.state?.messages;
        let lastAssistantMessage: { stopReason?: unknown; errorMessage?: unknown } | undefined;
        if (Array.isArray(sessionMessages)) {
          for (let i = sessionMessages.length - 1; i >= 0; i -= 1) {
            const candidate = sessionMessages[i];
            if (candidate && typeof candidate === "object" && (candidate as { role?: unknown }).role === "assistant") {
              lastAssistantMessage = candidate as { stopReason?: unknown; errorMessage?: unknown };
              break;
            }
          }
        }
        const finalStopReason =
          lastAssistantMessage && typeof lastAssistantMessage.stopReason === "string"
            ? lastAssistantMessage.stopReason
            : lastAssistantStopReason;
        const finalErrorMessage = lastAssistantMessage
          ? (typeof lastAssistantMessage.errorMessage === "string" && lastAssistantMessage.errorMessage.trim()
              ? lastAssistantMessage.errorMessage.trim()
              : undefined)
          : lastAssistantErrorMessage;

        const messageText = lastAssistantMessage ? extractAssistantMessageText(lastAssistantMessage) : "";
        const summary = childSession.getLastAssistantText()?.trim() || messageText || streamedSummary.trim();

        if (ctx.signal.aborted || finalStopReason === "aborted") {
          if (summary) ctx.onUpdate?.({ summary });
          return { status: "aborted", subagentSessionId, ...(summary ? { summary } : {}) };
        }
        if (finalStopReason === "error" || finalErrorMessage) {
          return {
            status: "failed",
            subagentSessionId,
            error: finalErrorMessage || "子代理模型调用失败",
          };
        }
        if (!summary) {
          return {
            status: "failed",
            subagentSessionId,
            error: "子代理未返回有效文本输出（上游空响应或异常中断）",
          };
        }
        ctx.onUpdate?.({ summary });
        return { status: "done", subagentSessionId, summary };
      } catch (error) {
        if (ctx.signal.aborted) {
          return { status: "aborted", subagentSessionId };
        }
        return {
          status: "failed",
          subagentSessionId,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        unsubscribeChild?.();
        ctx.signal.removeEventListener("abort", onAbort);
        liveSessions.delete(subagentSessionId);
        try {
          (childSession as { dispose?: () => void }).dispose?.();
        } catch {
          // Best-effort SDK session cleanup.
        }
      }
    },

    async steerWorker({ swarmId, worker, subagentSessionId, instruction }) {
      if (worker.executionEngine === "acp" || (subagentSessionId && subagentSessionId.startsWith("acp:"))) {
        const sid = subagentSessionId || worker.subagentSessionId;
        if (!sid) return false;
        try {
          const liveRuntime = liveAcpRuntimes.get(sid) ?? (await (await loadAcpEngine()).getAcpRuntime(sid));
          await liveRuntime.send({ type: "prompt", message: instruction, streamingBehavior: "steer", requestId: randomUUID() });
          return true;
        } catch {
          return false;
        }
      }
      if (worker.executionEngine === "codex" || (subagentSessionId && subagentSessionId.startsWith("codex:"))) {
        const sid = subagentSessionId || worker.subagentSessionId;
        if (!sid) return false;
        try {
          const liveRuntime = liveCodexRuntimes.get(sid) ?? (await (await loadCodexEngine()).getCodexRuntime(sid));
          await sendCodexCommandWithOptionalDelivery(sid, liveRuntime, {
            type: "prompt",
            message: instruction,
            streamingBehavior: "steer",
          });
          return true;
        } catch {
          return false;
        }
      }
      if (worker.executionBackend === "durable" || worker.durableSessionId) {
        try {
          const client = getDurableClient();
          if (!client.isEnabled()) return false;
          const durableSessionId = worker.durableSessionId || `swarm:${swarmId}:${worker.id}`;
          const res = await client.submit({
            sessionId: durableSessionId,
            prompt: instruction,
            whenBusy: "steer",
          });
          return res.ok;
        } catch {
          return false;
        }
      }
      if (!subagentSessionId) return false;
      const live = liveSessions.get(subagentSessionId);
      if (live) {
        await live.steer(instruction);
        return true;
      }
      try {
        const rpcMod = await loadRpcModule();
        await rpcMod.steerSubagent(subagentSessionId, instruction);
        return true;
      } catch {
        return false;
      }
    },

    async abortWorker({ swarmId, worker, subagentSessionId }) {
      if (worker.executionEngine === "acp" || (subagentSessionId && subagentSessionId.startsWith("acp:"))) {
        const sid = subagentSessionId || worker.subagentSessionId;
        if (!sid) return;
        try {
          const liveRuntime = liveAcpRuntimes.get(sid) ?? (await (await loadAcpEngine()).getAcpRuntime(sid));
          await liveRuntime.send({ type: "abort" });
        } catch {
          // Ignore already-stopped ACP worker.
        }
        return;
      }
      if (worker.executionEngine === "codex" || (subagentSessionId && subagentSessionId.startsWith("codex:"))) {
        const sid = subagentSessionId || worker.subagentSessionId;
        if (!sid) return;
        try {
          const liveRuntime = liveCodexRuntimes.get(sid) ?? (await (await loadCodexEngine()).getCodexRuntime(sid));
          await liveRuntime.send({ type: "abort" });
        } catch {
          // Ignore already-stopped codex worker.
        }
        return;
      }
      if (worker.executionBackend === "durable" || worker.durableSessionId) {
        try {
          const client = getDurableClient();
          const durableSessionId = worker.durableSessionId || `swarm:${swarmId}:${worker.id}`;
          await client.abort({
            sessionId: durableSessionId,
            ...(typeof worker.durableConversationId === "number"
              ? { conversationId: worker.durableConversationId }
              : {}),
          });
        } catch {
          // Ignore already-stopped durable task.
        }
        return;
      }
      if (!subagentSessionId) return;
      const live = liveSessions.get(subagentSessionId);
      if (live) {
        await live.abort().catch(() => {});
        return;
      }
      try {
        const rpcMod = await loadRpcModule();
        await rpcMod.abortSubagent(subagentSessionId);
      } catch {
        // Ignore already-stopped subagent.
      }
    },
  };
}

