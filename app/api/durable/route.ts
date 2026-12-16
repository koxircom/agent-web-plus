import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  getDurableRunJournal,
  type DurableRunRecord,
  type DurableRunStatus,
  type InterruptedRunCandidate,
} from "@/lib/durable-run-journal";
import { formatDurableCapabilitiesSummary, resolveCapabilitiesCounts } from "@/lib/durable-command";
import {
  getDurableWorkerClient,
  isDurableWorkerBackendEnabled,
  type DurableCapabilitiesResponse,
  type DurableWorkerTaskNode,
  type PublicDurableWorkerStatus,
  type ReloadDurableCapabilitiesResult,
} from "@/lib/durable-worker-client";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { buildUnauthorizedHeaders } from "@/lib/web-auth";
import { getRpcSession } from "@/lib/rpc-manager";
import {
  cancelUsageLimitRecovery,
  getUsageLimitRecoveryManager,
  isUsageLimitAutoResumeEnabled,
  type UsageLimitRecoveryPlan,
} from "@/lib/usage-limit-recovery";
import { isAnyAuthEnabled, resolveRequestWebUser } from "@/lib/web-users";
import { authorizeRequestSessionAccess, canUserAccessSession } from "@/lib/web-session-access";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_POST_BODY_BYTES = 32 * 1024;
const MAX_SESSION_ID_LENGTH = 256;
const MAX_PROMPT_LENGTH = 16 * 1024;
const MAX_NOTE_LENGTH = 500;
const MAX_DEFER_MS = 24 * 60 * 60 * 1_000;

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { ...NO_STORE, ...(extraHeaders ?? {}) },
  });
}

function verifyRequestAuthAndOrigin(req: Request): NextResponse | null {
  if (!isApiRequestAllowed(req)) {
    return json({ ok: false, error: "请求来源不受信任" }, 403);
  }
  const password = process.env.PI_WEB_PASSWORD;
  if (!isAnyAuthEnabled(password)) {
    return null;
  }
  if (resolveRequestWebUser(req, password)) {
    return null;
  }
  return json(
    { ok: false, error: "需要身份验证" },
    401,
    buildUnauthorizedHeaders(req, {}),
  );
}

function isValidSessionIdParam(id: string): boolean {
  return (
    typeof id === "string"
    && id.length > 0
    && id.length <= MAX_SESSION_ID_LENGTH
    && !/[\u0000-\u001f\u007f/\\]/.test(id)
  );
}

/**
 * Strips any accidental host filesystem path or bearer secret from text
 * returned by the API so zero host path or credential can ever leak.
 */
function scrubPublicText(text: string | undefined, maxLen = 240): string | undefined {
  if (typeof text !== "string") return undefined;
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (!singleLine) return undefined;
  const scrubbed = singleLine
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/(?:\/home\/|\/Users\/|\/volume\d+\/|\/workspace\/|\/tmp\/|\/var\/|[A-Za-z]:\\[^\s"']+)[^\s"']*/g, "[path]");
  return scrubbed.length <= maxLen ? scrubbed : `${scrubbed.slice(0, maxLen - 1)}…`;
}

interface PublicDurableRunSummary {
  runId: string;
  sessionId: string;
  turnId: string | null;
  mode: "durable" | "standard";
  status: DurableRunStatus;
  startedAt: number;
  updatedAt: number;
  completedAt?: number;
  stopReason?: string;
  cancelReason?: string;
  promptSummary?: string;
  checkpointRef?: string;
  restartChainCount: number;
  inFlightToolCount: number;
  unsafeInFlightTools: Array<{
    toolCallId: string;
    toolName: string;
    replaySafety: "safe" | "unsafe" | "unknown";
  }>;
}

interface PublicDurableSubmissionSummary {
  id: number;
  requestId: string;
  sessionId: string;
  status: string;
  whenBusy?: string;
  taskId: number | null;
  promptSummary?: string;
  createdAt?: number;
  updatedAt?: number;
}

interface PublicInterruptedRunSummary {
  runId: string;
  sessionId: string;
  mode: "durable" | "standard";
  status: DurableRunStatus;
  action: InterruptedRunCandidate["action"];
  canAutoContinue: boolean;
  canManualResume: boolean;
  nextRestartChainCount: number;
  remainingAutoContinues: number;
  hasSideEffectTools: boolean;
  unsafeToolNames: string[];
  promptSummary?: string;
  checkpointRef?: string;
  reason: string;
  updatedAt: number;
}

interface PublicDurableTaskNode {
  id: number;
  kind: string;
  sessionId: string | null;
  conversationId: number;
  status: DurableWorkerTaskNode["status"];
  phase?: string;
  abortRequested: boolean;
  blocked?: string;
  until?: number;
}

interface PublicUsageLimitPlan {
  sessionId: string;
  runId: string;
  status: UsageLimitRecoveryPlan["status"];
  resetAt: number;
  wakeAt: number;
  expiresAt: number;
  consecutiveAutoResumes: number;
  reason: string;
  updatedAt: number;
}

function toPublicRunSummary(record: DurableRunRecord | null): PublicDurableRunSummary | null {
  if (!record) return null;
  const unsafeInFlightTools = record.inFlightTools
    .filter((tool) => tool.replaySafety !== "safe")
    .map((tool) => ({
      toolCallId: tool.toolCallId,
      toolName: tool.toolName,
      replaySafety: tool.replaySafety,
    }));
  const promptSummary = scrubPublicText(record.promptSummary, 200);
  const stopReason = scrubPublicText(record.stopReason, 200);
  const cancelReason = scrubPublicText(record.cancelReason, 200);
  return {
    runId: record.runId,
    sessionId: record.sessionId,
    turnId: record.turnId,
    mode: record.mode,
    status: record.status,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    ...(typeof record.completedAt === "number" ? { completedAt: record.completedAt } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(cancelReason ? { cancelReason } : {}),
    ...(promptSummary ? { promptSummary } : {}),
    ...(record.checkpointRef ? { checkpointRef: record.checkpointRef } : {}),
    restartChainCount: record.restartChainCount,
    inFlightToolCount: record.inFlightTools.length,
    unsafeInFlightTools,
  };
}

function toPublicInterruptedSummary(
  candidate: InterruptedRunCandidate | null,
): PublicInterruptedRunSummary | null {
  if (!candidate) return null;
  const promptSummary = scrubPublicText(candidate.record.promptSummary, 200);
  return {
    runId: candidate.record.runId,
    sessionId: candidate.record.sessionId,
    mode: candidate.record.mode,
    status: candidate.record.status,
    action: candidate.action,
    canAutoContinue: candidate.canAutoContinue,
    canManualResume: candidate.canManualResume,
    nextRestartChainCount: candidate.nextRestartChainCount,
    remainingAutoContinues: candidate.remainingAutoContinues,
    hasSideEffectTools: candidate.safety.hasSideEffectTools,
    unsafeToolNames: candidate.safety.unsafeInFlightTools.map((tool) => tool.toolName),
    ...(promptSummary ? { promptSummary } : {}),
    ...(candidate.record.checkpointRef ? { checkpointRef: candidate.record.checkpointRef } : {}),
    reason: scrubPublicText(candidate.reason, 240) ?? "任务因重启中断",
    updatedAt: candidate.record.updatedAt,
  };
}

function toPublicTaskNode(node: DurableWorkerTaskNode): PublicDurableTaskNode {
  return {
    id: node.id,
    kind: node.kind,
    sessionId: node.sessionId ?? null,
    conversationId: node.conversationId,
    status: node.status,
    ...(typeof node.phase === "string" ? { phase: node.phase } : {}),
    abortRequested: Boolean(node.abortRequested),
    ...(typeof node.blocked === "string" && node.blocked ? { blocked: node.blocked } : {}),
    ...(typeof node.until === "number" ? { until: node.until } : {}),
  };
}

function toPublicWorkerStatus(status: PublicDurableWorkerStatus): PublicDurableWorkerStatus {
  const reason = scrubPublicText(status.reason, 200);
  return {
    enabled: status.enabled,
    backend: status.backend,
    running: status.running,
    healthy: status.healthy,
    pid: status.pid,
    uptimeSeconds: status.uptimeSeconds,
    storage: status.storage,
    transport: status.transport,
    activeRuns: status.activeRuns,
    resumedCount: status.resumedCount,
    fallbackActive: status.fallbackActive,
    ...(status.capabilities ? { capabilities: status.capabilities } : {}),
    ...(reason ? { reason } : {}),
  };
}

function toPublicCapabilities(
  raw: DurableCapabilitiesResponse | ReloadDurableCapabilitiesResult | null | undefined,
  worker?: PublicDurableWorkerStatus,
) {
  if (!raw || !raw.ok) {
    if (worker?.running && worker?.healthy && worker.capabilities) {
      return {
        ...worker.capabilities,
        summary: formatDurableCapabilitiesSummary(worker.capabilities),
        contextFiles: [],
        skills: [],
        mcp: {
          disabled: false,
          serverCount: worker.capabilities.mcpServersCount,
          toolCount: worker.capabilities.mcpToolCount,
          servers: [],
        },
      };
    }
    return null;
  }

  const counts = resolveCapabilitiesCounts(raw, worker) ?? {
    contextFilesCount: 0,
    skillCount: 0,
    mcpServersCount: 0,
    mcpToolCount: 0,
  };

  const contextFiles = (raw.contextFiles ?? []).map((file) => ({
    name: scrubPublicText(file.name, 120) ?? "rule.md",
    scope: file.scope,
    bytes: typeof file.bytes === "number" ? file.bytes : 0,
    truncated: Boolean(file.truncated),
  }));

  const skills = (raw.skills ?? []).map((skill) => ({
    name: scrubPublicText(skill.name, 120) ?? "skill",
    description: scrubPublicText(skill.description, 240) ?? "",
    ...(skill.scope ? { scope: skill.scope } : {}),
    disableModelInvocation: Boolean(skill.disableModelInvocation),
  }));

  const servers = (raw.mcp?.servers ?? []).map((server) => {
    const cleanErr = scrubPublicText(server.error, 200);
    return {
      name: scrubPublicText(server.name, 120) ?? "mcp",
      type: server.type,
      enabled: Boolean(server.enabled),
      status: server.status,
      ...(server.prefix !== undefined ? { prefix: server.prefix } : {}),
      toolCount: typeof server.toolCount === "number" ? server.toolCount : 0,
      tools: (server.tools ?? []).map((tool) => ({
        name: tool.name,
        ...(tool.originalName ? { originalName: tool.originalName } : {}),
        ...(tool.description ? { description: scrubPublicText(tool.description, 200) } : {}),
        replay: tool.replay || "unsafe",
      })),
      ...(cleanErr ? { error: cleanErr } : {}),
    };
  });

  const configErr = scrubPublicText(raw.mcp?.configError, 200);

  return {
    ...counts,
    summary: formatDurableCapabilitiesSummary(counts),
    contextFiles,
    skills,
    mcp: {
      disabled: Boolean(raw.mcp?.disabled),
      serverCount: typeof raw.mcp?.serverCount === "number" ? raw.mcp.serverCount : counts.mcpServersCount,
      toolCount: typeof raw.mcp?.toolCount === "number" ? raw.mcp.toolCount : counts.mcpToolCount,
      ...(raw.mcp?.untrustedProjectSkipped ? { untrustedProjectSkipped: true } : {}),
      ...(configErr ? { configError: configErr } : {}),
      servers,
    },
  };
}

function toPublicUsageLimitPlan(plan: UsageLimitRecoveryPlan | null): PublicUsageLimitPlan | null {
  if (!plan) return null;
  return {
    sessionId: plan.sessionId,
    runId: plan.runId,
    status: plan.status,
    resetAt: plan.resetAt,
    wakeAt: plan.wakeAt,
    expiresAt: plan.expiresAt,
    consecutiveAutoResumes: plan.consecutiveAutoResumes,
    reason: scrubPublicText(plan.reason, 160) ?? "usage_limit",
    updatedAt: plan.updatedAt,
  };
}

export async function GET(req: Request): Promise<NextResponse> {
  const denied = verifyRequestAuthAndOrigin(req);
  if (denied) return denied;

  const url = new URL(req.url);
  const webUser = resolveRequestWebUser(req);
  const isMember = webUser?.role === "member";
  const rawSessionId = url.searchParams.get("sessionId");
  let sessionId: string | null = null;
  if (rawSessionId !== null && rawSessionId.trim() !== "") {
    const trimmed = rawSessionId.trim();
    if (!isValidSessionIdParam(trimmed)) {
      return json({ ok: false, error: "会话标识格式不正确" }, 400);
    }
    if (isMember) {
      const access = await authorizeRequestSessionAccess(req, trimmed);
      if (access.denied) {
        return json({ ok: false, error: "当前账号无权查看该会话的持久化任务" }, 403);
      }
    }
    sessionId = trimmed;
  }

  const client = getDurableWorkerClient();
  const workerRaw = await client.getStatus();
  const worker = toPublicWorkerStatus(workerRaw);
  const [graph, capabilitiesRaw] = worker.running && worker.healthy
    ? await Promise.all([client.getTaskGraph(), client.getCapabilities()])
    : [
        { ok: false, scheduling: "stopped", resumedCount: 0, activeRuns: 0, tasks: [], submissions: [], recentSubmissions: [] },
        null,
      ];
  const capabilities = toPublicCapabilities(capabilitiesRaw, worker);

  const rawAllTasks = graph.tasks.map(toPublicTaskNode);
  const canMemberSeeSession = async (sid: string | null | undefined): Promise<boolean> => {
    if (!isMember) return true;
    if (!sid) return false;
    return canUserAccessSession(sid, webUser);
  };
  const allTasks = isMember
    ? (await Promise.all(rawAllTasks.map(async (t) => ((await canMemberSeeSession(t.sessionId)) ? t : null))))
        .filter((t): t is PublicDurableTaskNode => Boolean(t))
    : rawAllTasks;
  const sessionTasks = sessionId
    ? allTasks.filter((task) => task.sessionId === sessionId)
    : [];

  const includeEntries = url.searchParams.get("includeEntries") === "1";
  let conversationState: {
    exists: boolean;
    conversationId: number | null;
    active: boolean;
    latestEntryId: number;
    runFailureReason?: string;
    runFailureDetail?: string;
    entries?: Array<{ id: number; kind: string; role?: string; text: string }>;
  } | null = null;
  if (sessionId && worker.running && worker.healthy) {
    const convState = await client.getConversationState(sessionId, includeEntries ? 0 : undefined);
    if (convState?.ok) {
      const rawEntries = includeEntries && Array.isArray(convState.entries) ? convState.entries.slice(-40) : undefined;
      const parsedEntries = rawEntries?.map((entry) => {
        const msg = Array.isArray(entry.model) ? entry.model[0] : undefined;
        const role = typeof msg?.role === "string" ? msg.role : undefined;
        let text = "";
        if (typeof msg?.content === "string") {
          text = msg.content;
        } else if (Array.isArray(msg?.content)) {
          text = msg.content
            .map((part) => {
              if (!part || typeof part !== "object") return "";
              const rec = part as { type?: unknown; text?: unknown; name?: unknown };
              if (rec.type === "text") return String(rec.text ?? "");
              if (rec.type === "toolCall") return `[tool: ${String(rec.name ?? "tool")}]`;
              return "";
            })
            .filter(Boolean)
            .join("\n");
        }
        return {
          id: entry.id,
          kind: String(entry.kind ?? ""),
          ...(role ? { role } : {}),
          text: scrubPublicText(text, 1200) ?? "",
        };
      });
      conversationState = {
        exists: convState.exists,
        conversationId: convState.conversationId,
        active: convState.active,
        latestEntryId: convState.latestEntryId,
        ...(convState.runFailure?.reason ? { runFailureReason: convState.runFailure.reason } : {}),
        ...(convState.runFailure?.detail
          ? { runFailureDetail: scrubPublicText(convState.runFailure.detail, 200) }
          : {}),
        ...(parsedEntries ? { entries: parsedEntries } : {}),
      };
    }
  }

  let sessionSummary: {
    sessionId: string;
    activeRun: PublicDurableRunSummary | null;
    interrupted: PublicInterruptedRunSummary | null;
    latestRun: PublicDurableRunSummary | null;
    recentContinuationCount: number;
    maxRestartChain: number;
    windowMs: number;
    circuitOpen: boolean;
  } | null = null;

  if (sessionId) {
    const inspected = getDurableRunJournal().inspectSession(sessionId);
    sessionSummary = {
      sessionId: inspected.sessionId,
      activeRun: toPublicRunSummary(inspected.activeRun),
      interrupted: toPublicInterruptedSummary(inspected.interrupted),
      latestRun: toPublicRunSummary(inspected.latestRun),
      recentContinuationCount: inspected.recentContinuationCount,
      maxRestartChain: inspected.maxRestartChain,
      windowMs: inspected.windowMs,
      circuitOpen: inspected.circuitOpen,
    };
  }

  const recoveryEnabled = isUsageLimitAutoResumeEnabled();
  const recoveryManager = getUsageLimitRecoveryManager();
  let recoveryPlan: PublicUsageLimitPlan | null = null;
  let hasPendingRecovery = false;
  if (recoveryManager) {
    if (sessionId) {
      const plan = recoveryManager.getPlan(sessionId);
      recoveryPlan = toPublicUsageLimitPlan(plan);
      hasPendingRecovery = recoveryManager.hasPendingRecovery(sessionId);
    } else {
      hasPendingRecovery = recoveryManager
        .listPlans()
        .some((p) => p.status === "scheduled" || p.status === "resuming");
    }
  }

  const journal = getDurableRunJournal();
  const rawSessionRunList = sessionId
    ? journal.listRuns({ sessionId })
    : journal.listRuns();
  const sessionRunList = isMember && !sessionId
    ? (await Promise.all(rawSessionRunList.map(async (r) => ((await canMemberSeeSession(r.sessionId)) ? r : null))))
        .filter((r): r is DurableRunRecord => Boolean(r))
    : rawSessionRunList;
  const recentRuns = sessionRunList
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 20)
    .map((r) => toPublicRunSummary(r))
    .filter((r): r is PublicDurableRunSummary => Boolean(r));
  const globalRecentRuns =
    !isMember && sessionId && recentRuns.length === 0
      ? journal
          .listRuns()
          .slice()
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, 10)
          .map((r) => toPublicRunSummary(r))
          .filter((r): r is PublicDurableRunSummary => Boolean(r))
      : [];
  const rawSubs = Array.isArray(graph.recentSubmissions) ? graph.recentSubmissions : [];
  const visibleSubs = isMember
    ? (await Promise.all(rawSubs.map(async (sub) => ((await canMemberSeeSession(sub.sessionId)) ? sub : null))))
        .filter((sub): sub is (typeof rawSubs)[number] => Boolean(sub))
    : rawSubs;
  const recentSubmissions: PublicDurableSubmissionSummary[] = visibleSubs.slice(0, 20).map((sub) => {
    const promptSummary = scrubPublicText(sub.promptSummary, 200);
    return {
      id: Number(sub.submissionId ?? 0),
      requestId: scrubPublicText(sub.requestId, 128) ?? "",
      sessionId: scrubPublicText(sub.sessionId, 128) ?? "",
      status: scrubPublicText(sub.status, 40) ?? "unknown",
      ...(sub.whenBusy ? { whenBusy: sub.whenBusy } : {}),
      taskId: typeof sub.taskId === "number" ? sub.taskId : null,
      ...(promptSummary ? { promptSummary } : {}),
      ...(typeof sub.createdAt === "number" ? { createdAt: sub.createdAt } : {}),
      ...(typeof sub.updatedAt === "number" ? { updatedAt: sub.updatedAt } : {}),
    };
  });

  const configuredBackend = isDurableWorkerBackendEnabled() ? "pi-durable-worker" : "journal-rpc";

  return json({
    ok: true,
    sessionId,
    backend: worker.fallbackActive ? "journal-rpc" : configuredBackend,
    worker,
    capabilities,
    taskGraph: {
      totalTasks: allTasks.length,
      activeTasks: allTasks.filter((t) => t.status === "running" || t.status === "pending" || t.status === "waiting" || t.status === "sleeping").length,
      sessionTasks,
      tasks: allTasks,
    },
    recentRuns,
    ...(globalRecentRuns.length > 0 ? { globalRecentRuns } : {}),
    recentSubmissions,
    session: sessionSummary,
    ...(conversationState ? { conversationState } : {}),
    usageLimitRecovery: {
      enabled: recoveryEnabled,
      hasPending: hasPendingRecovery,
      plan: recoveryPlan,
    },
  });
}

export async function POST(req: Request): Promise<NextResponse> {
  const denied = verifyRequestAuthAndOrigin(req);
  if (denied) return denied;

  if (!hasJsonContentType(req)) {
    return json({ ok: false, error: "请使用 JSON 格式请求" }, 415);
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return json({ ok: false, error: "请求体读取失败" }, 400);
  }
  if (!rawBody || rawBody.length > MAX_POST_BODY_BYTES) {
    return json({ ok: false, error: "请求体格式无效或超出大小限制" }, 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, error: "请求体不是有效的 JSON" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return json({ ok: false, error: "请求体必须为 JSON 对象" }, 400);
  }

  const body = parsed as Record<string, unknown>;
  const rawAction = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
  const client = getDurableWorkerClient();

  if (rawAction === "reload-capabilities" || rawAction === "reload") {
    const reloaded = await client.reloadCapabilities();
    if (!reloaded.ok) {
      return json(
        {
          ok: false,
          action: "reload-capabilities",
          error: scrubPublicText(reloaded.reason, 200) ?? "能力热重载失败",
        },
        409,
      );
    }
    const worker = toPublicWorkerStatus(await client.getStatus());
    const capabilities = toPublicCapabilities(reloaded, worker);
    return json({
      ok: true,
      action: "reload-capabilities",
      capabilities,
      worker,
      notice: capabilities
        ? `已热重载 Sidecar 能力配置（${capabilities.summary}）。`
        : "已热重载 Sidecar 能力配置。",
    });
  }

  if (rawAction === "ensure-worker") {
    const worker = toPublicWorkerStatus(await client.ensureRunning());
    const ok = !worker.enabled || (worker.running && worker.healthy);
    return json(
      {
        ok,
        action: "ensure-worker",
        worker,
      },
      ok ? 200 : 503,
    );
  }

  if (rawAction === "submit") {
    const rawSessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!isValidSessionIdParam(rawSessionId)) {
      return json({ ok: false, error: "请提供有效的 sessionId" }, 400);
    }
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt || prompt.length > MAX_PROMPT_LENGTH) {
      return json({ ok: false, error: "请提供有效的持久化任务内容（prompt）" }, 400);
    }
    const requestId =
      typeof body.requestId === "string" && body.requestId.trim()
        ? body.requestId.trim().slice(0, 128)
        : `awp-${randomUUID()}`;
    const whenBusy =
      body.whenBusy === "steer" || body.whenBusy === "followUp" || body.whenBusy === "reject"
        ? body.whenBusy
        : "followUp";
    const backendOverride =
      body.backend === "journal-rpc" || body.backend === "pi-durable-worker"
        ? body.backend
        : undefined;
    const deferMs =
      typeof body.deferMs === "number" && Number.isFinite(body.deferMs) && body.deferMs > 0
        ? Math.min(Math.floor(body.deferMs), MAX_DEFER_MS)
        : undefined;

    const rpc = getRpcSession(rawSessionId);
    const dispatchCtx = rpc?.isAlive() ? rpc.getDurableDispatchContext() : null;

    const submitted = await client.submit({
      sessionId: rawSessionId,
      prompt,
      cwd: dispatchCtx?.cwd,
      model: dispatchCtx?.model,
      thinkingLevel: dispatchCtx?.thinkingLevel,
      instructions: dispatchCtx?.instructions,
      seedEntries: dispatchCtx?.seedEntries,
      seedWatermarkId: dispatchCtx?.seedWatermarkId,
      requestId,
      whenBusy,
      deferMs,
      backendOverride,
    });

    if (submitted.ok) {
      if (rpc?.isAlive()) {
        await rpc.attachDurableSidecarRun({
          conversationId: submitted.conversationId,
          baselineEntryId: submitted.baselineEntryId,
          prompt,
          requestId: submitted.requestId,
        }).catch(() => {});
      }
      const dedupText = submitted.deduplicated ? "（幂等命中既有提交）" : "";
      return json({
        ok: true,
        action: "submit",
        backend: "pi-durable-worker",
        deduplicated: submitted.deduplicated,
        requestId: submitted.requestId,
        sessionId: submitted.sessionId,
        conversationId: submitted.conversationId,
        submissionId: submitted.submissionId,
        taskId: submitted.taskId,
        status: submitted.status,
        worker: toPublicWorkerStatus(submitted.worker),
        notice: `任务已提交至独立 Pi Durable Sidecar（submission=#${submitted.submissionId}）${dedupText}。`,
      });
    }

    if (submitted.fallbackAllowed === false) {
      const statusCode = submitted.deliveryState === "rejected"
        ? (typeof submitted.statusCode === "number" && submitted.statusCode >= 400 && submitted.statusCode < 500 ? submitted.statusCode : 409)
        : 202;
      return json(
        {
          ok: false,
          action: "submit",
          backend: "pi-durable-worker",
          fallback: false,
          deliveryState: submitted.deliveryState,
          requestId: submitted.requestId,
          sessionId: rawSessionId,
          worker: toPublicWorkerStatus(submitted.worker),
          error: scrubPublicText(submitted.reason, 220) ?? "Sidecar 提交结果未确认，已停止回退以避免重复执行",
        },
        statusCode,
      );
    }

    // Graceful fallback to journal-rpc ONLY when Sidecar was not reached (fallbackAllowed !== false).
    let dispatchedToRpc = false;
    if (rpc?.isAlive()) {
      try {
        await rpc.send({
          type: "prompt",
          message: `/durable --backend=journal-rpc ${prompt}`,
          requestId,
        });
        dispatchedToRpc = true;
      } catch {
        dispatchedToRpc = false;
      }
    }

    return json({
      ok: true,
      action: "submit",
      backend: "journal-rpc",
      fallback: true,
      dispatchedToRpc,
      requestId,
      sessionId: rawSessionId,
      worker: toPublicWorkerStatus(submitted.worker),
      notice: scrubPublicText(submitted.reason, 220) ?? "已回退至 journal-rpc 持久化轨道",
    });
  }

  if (rawAction === "resume") {
    const rawSessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!isValidSessionIdParam(rawSessionId)) {
      return json({ ok: false, error: "请提供有效的 sessionId" }, 400);
    }
    const note =
      typeof body.note === "string" && body.note.trim()
        ? body.note.trim().slice(0, MAX_NOTE_LENGTH)
        : undefined;

    const journal = getDurableRunJournal();
    const resumed = journal.consumeContinuation(rawSessionId, {
      manual: true,
      ...(note ? { note } : {}),
    });

    const workerBefore = await client.getStatus();
    let workerResumed = false;
    if (workerBefore.enabled && workerBefore.running) {
      const wake = await client.resume();
      workerResumed = wake.ok;
    }

    if (!resumed.ok) {
      if (workerResumed) {
        const refreshed = toPublicWorkerStatus(await client.getStatus());
        return json({
          ok: true,
          action: "resume",
          sessionId: rawSessionId,
          dispatched: false,
          workerResumed: true,
          worker: refreshed,
          notice: "已唤醒独立 Pi Durable Sidecar 调度器继续处理挂起任务。",
        });
      }
      return json(
        {
          ok: false,
          action: "resume",
          sessionId: rawSessionId,
          error: scrubPublicText(resumed.reason, 220) ?? "当前会话没有可恢复的中断任务",
        },
        409,
      );
    }

    let dispatched = false;
    const rpc = getRpcSession(rawSessionId);
    if (rpc?.isAlive()) {
      try {
        await rpc.send({
          type: "prompt",
          message: resumed.continuePrompt,
          internalAutoResume: true,
        });
        dispatched = true;
      } catch {
        dispatched = false;
      }
    }

    return json({
      ok: true,
      action: "resume",
      sessionId: rawSessionId,
      dispatched,
      workerResumed,
      continuationId: resumed.continuationId,
      continuePrompt: resumed.continuePrompt,
      record: toPublicRunSummary(resumed.record),
      worker: toPublicWorkerStatus(await client.getStatus()),
      notice: dispatched
        ? `已恢复中断任务 ${resumed.record.runId} 并派发继续执行（不会盲目重放副作用工具）。`
        : `已准备续跑凭证 ${resumed.continuationId}（当前会话未在线，请打开会话继续执行）。`,
    });
  }

  if (rawAction === "retry") {
    const rawSessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!isValidSessionIdParam(rawSessionId)) {
      return json({ ok: false, error: "请提供有效的 sessionId" }, 400);
    }
    const targetRunId = typeof body.runId === "string" && body.runId.trim() ? body.runId.trim().slice(0, 128) : undefined;
    const journal = getDurableRunJournal();
    const inspected = journal.inspectSession(rawSessionId);
    if (
      inspected.interrupted
      && inspected.interrupted.canManualResume
      && (!targetRunId || inspected.interrupted.record.runId === targetRunId)
    ) {
      const resumed = journal.consumeContinuation(rawSessionId, { manual: true });
      if (resumed.ok) {
        const rpc = getRpcSession(rawSessionId);
        let dispatched = false;
        if (rpc?.isAlive()) {
          try {
            await rpc.send({ type: "prompt", message: resumed.continuePrompt, internalAutoResume: true });
            dispatched = true;
          } catch {
            dispatched = false;
          }
        }
        return json({
          ok: true,
          action: "retry",
          resumedFromInterrupt: true,
          sessionId: rawSessionId,
          dispatched,
          continuationId: resumed.continuationId,
          record: toPublicRunSummary(resumed.record),
          notice: dispatched
            ? `已恢复并重跑中断任务 ${resumed.record.runId}。`
            : `已准备续跑凭证 ${resumed.continuationId}。`,
        });
      }
    }

    const runs = journal.listRuns({ sessionId: rawSessionId }).slice().sort((a, b) => b.updatedAt - a.updatedAt);
    const matchedRun = targetRunId
      ? runs.find((r) => r.runId === targetRunId)
      : runs.find((r) => r.status === "failed" || r.status === "cancelled" || r.status === "aborted" || r.status === "interrupted");
    const explicitPrompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, MAX_PROMPT_LENGTH) : "";
    const prompt = explicitPrompt || matchedRun?.promptSummary?.trim() || "";
    if (!prompt) {
      return json({ ok: false, action: "retry", error: "未找到可重试的任务内容（缺少历史提示词摘要）" }, 409);
    }

    const requestId = `awp-retry-${randomUUID()}`;
    const rpc = getRpcSession(rawSessionId);
    const dispatchCtx = rpc?.isAlive() ? rpc.getDurableDispatchContext() : null;
    const submitted = await client.submit({
      sessionId: rawSessionId,
      prompt,
      cwd: dispatchCtx?.cwd,
      model: dispatchCtx?.model,
      thinkingLevel: dispatchCtx?.thinkingLevel,
      instructions: dispatchCtx?.instructions,
      seedEntries: dispatchCtx?.seedEntries,
      seedWatermarkId: dispatchCtx?.seedWatermarkId,
      requestId,
      whenBusy: "followUp",
    });

    if (submitted.ok) {
      if (rpc?.isAlive()) {
        await rpc.attachDurableSidecarRun({
          conversationId: submitted.conversationId,
          baselineEntryId: submitted.baselineEntryId,
          prompt,
          requestId: submitted.requestId,
        }).catch(() => {});
      }
      return json({
        ok: true,
        action: "retry",
        backend: "pi-durable-worker",
        sessionId: submitted.sessionId,
        requestId: submitted.requestId,
        submissionId: submitted.submissionId,
        taskId: submitted.taskId,
        status: submitted.status,
        notice: `已重新提交持久化任务（submission=#${submitted.submissionId}）。`,
      });
    }

    if (submitted.fallbackAllowed === false) {
      const statusCode = submitted.deliveryState === "rejected"
        ? (typeof submitted.statusCode === "number" && submitted.statusCode >= 400 && submitted.statusCode < 500 ? submitted.statusCode : 409)
        : 202;
      return json(
        {
          ok: false,
          action: "retry",
          backend: "pi-durable-worker",
          fallback: false,
          deliveryState: submitted.deliveryState,
          requestId: submitted.requestId,
          sessionId: rawSessionId,
          worker: toPublicWorkerStatus(submitted.worker),
          error: scrubPublicText(submitted.reason, 220) ?? "Sidecar 重试结果未确认，已停止回退以避免重复执行",
        },
        statusCode,
      );
    }

    let dispatchedToRpc = false;
    if (rpc?.isAlive()) {
      try {
        await rpc.send({ type: "prompt", message: `/durable --backend=journal-rpc ${prompt}`, requestId });
        dispatchedToRpc = true;
      } catch {
        dispatchedToRpc = false;
      }
    }
    return json({
      ok: true,
      action: "retry",
      backend: "journal-rpc",
      fallback: true,
      dispatchedToRpc,
      sessionId: rawSessionId,
      requestId,
      notice: "已通过 journal-rpc 轨道重新派发任务。",
    });
  }

  if (rawAction === "abort" || rawAction === "cancel" || rawAction === "dismiss") {
    const rawSessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const targetRunId = typeof body.runId === "string" && body.runId.trim() ? body.runId.trim().slice(0, 128) : undefined;
    const taskId = typeof body.taskId === "number" && Number.isInteger(body.taskId) ? body.taskId : undefined;
    const submissionId =
      typeof body.submissionId === "number" && Number.isInteger(body.submissionId)
        ? body.submissionId
        : undefined;

    if (!rawSessionId && taskId === undefined && submissionId === undefined) {
      return json({ ok: false, error: "请提供有效的 sessionId、taskId 或 submissionId" }, 400);
    }
    if (rawSessionId && !isValidSessionIdParam(rawSessionId)) {
      return json({ ok: false, error: "会话标识格式不正确" }, 400);
    }

    const dismiss = rawAction === "dismiss" || body.dismiss === true;
    const reason =
      typeof body.reason === "string" && body.reason.trim()
        ? body.reason.trim().slice(0, 200)
        : undefined;

    const abortRes = await client.abort({
      ...(rawSessionId ? { sessionId: rawSessionId } : {}),
      ...(taskId !== undefined ? { taskId } : {}),
      ...(submissionId !== undefined ? { submissionId } : {}),
    });

    let journalRecord: DurableRunRecord | null = null;
    let usageLimitCancelled = false;
    if (rawSessionId) {
      const journal = getDurableRunJournal();
      journalRecord = dismiss
        ? journal.dismissInterruptedRun(rawSessionId, { runId: targetRunId, reason })
        : journal.cancelRun(rawSessionId, { runId: targetRunId, reason });
      try {
        usageLimitCancelled = cancelUsageLimitRecovery(rawSessionId, "user_stop");
      } catch {
        usageLimitCancelled = false;
      }
      const rpc = getRpcSession(rawSessionId);
      if (!dismiss && rpc?.isAlive() && rpc.isRunning()) {
        try {
          await rpc.send({ type: "abort" });
        } catch {
          // Best-effort abort of in-flight RPC turn.
        }
      }
    }

    const verb = dismiss ? "已忽略" : "已中止/取消";
    const updatedAny = abortRes.aborted || Boolean(journalRecord) || usageLimitCancelled;
    return json({
      ok: true,
      action: "abort",
      sessionId: rawSessionId || null,
      workerAborted: abortRes.aborted,
      journalUpdated: Boolean(journalRecord),
      usageLimitCancelled,
      record: toPublicRunSummary(journalRecord),
      notice: updatedAny
        ? `${verb}当前会话的持久化长任务，后续重启不再自动续跑。`
        : "当前会话暂无运行中或待恢复的持久化长任务。",
    });
  }

  return json({ ok: false, error: "不支持的操作类型，仅支持 ensure-worker、submit、resume、retry、abort、reload-capabilities" }, 400);
}
