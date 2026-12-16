import { NextResponse } from "next/server";
import {
  getAllowedFileRoots,
  isExistingFilePathAllowed,
  isFilePathAllowed,
} from "@/lib/file-access";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { getRpcSession } from "@/lib/rpc-manager";
import {
  getSessionFileFingerprint,
  readSessionHeader,
  resolveSessionPath,
} from "@/lib/session-reader";
import { getSwarmHttpErrorInfo, sanitizeSwarmText } from "@/lib/swarm-board-store";
import { getSwarmOrchestrator } from "@/lib/swarm-orchestrator";
import {
  listSwarmChainTemplates,
  listSwarmRolePresets,
} from "@/lib/swarm-presets-server";
import {
  SWARM_MAX_CONCURRENCY,
  SWARM_MAX_WORKERS,
  SWARM_MIN_CONCURRENCY,
  SWARM_ROLE_MODEL_KEYS,
  type CreateSwarmWorkerInput,
  type SwarmExecutionBackend,
  type SwarmIsolationMode,
  type SwarmRoleModels,
  type SwarmWorkerExecutionEngine,
} from "@/lib/swarm-types";

function parseRoleModelsInput(
  raw: unknown,
): { ok: true; roleModels?: SwarmRoleModels } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "roleModels 必须为对象" };
  }
  const obj = raw as Record<string, unknown>;
  const allowedKeys = new Set<string>(SWARM_ROLE_MODEL_KEYS);
  const out: SwarmRoleModels = {};
  for (const [key, val] of Object.entries(obj)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, error: `roleModels 包含不支持的角色键：${key}` };
    }
    if (val === undefined || val === null || val === "") continue;
    if (typeof val !== "string" || /[\u0000-\u001f\u007f]/.test(val)) {
      return { ok: false, error: `roleModels.${key} 模型格式无效` };
    }
    const trimmed = val.trim().slice(0, 160);
    if (trimmed) {
      out[key as keyof SwarmRoleModels] = trimmed;
    }
  }
  return { ok: true, roleModels: Object.keys(out).length > 0 ? out : undefined };
}
import { authorizeAdminApiRequest } from "@/lib/web-access-guards";
import { buildUnauthorizedHeaders } from "@/lib/web-auth";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_POST_BODY_BYTES = 128 * 1024;
const MAX_SESSION_ID_LENGTH = 256;

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function checkSwarmAuth(req: Request): NextResponse | null {
  const denied = authorizeAdminApiRequest(req);
  if (!denied) return null;
  if (denied.status === 401) return unauthorizedResponse(req);
  return json({ error: denied.error }, 403);
}

function unauthorizedResponse(req: Request): NextResponse {
  return NextResponse.json(
    { error: "需要身份验证" },
    {
      status: 401,
      headers: buildUnauthorizedHeaders(req, NO_STORE),
    },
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

async function resolveOptionalWorkspaceCwd(
  explicitCwd: unknown,
  parentSessionId: string | undefined,
): Promise<{ ok: true; cwd?: string } | { ok: false; response: NextResponse }> {
  const allowedRoots = await getAllowedFileRoots();

  if (typeof explicitCwd === "string" && explicitCwd.trim()) {
    const candidate = explicitCwd.trim();
    if (!isFilePathAllowed(candidate, allowedRoots) || !isExistingFilePathAllowed(candidate, allowedRoots)) {
      return { ok: false, response: json({ error: "无权访问该工作区目录" }, 403) };
    }
    return { ok: true, cwd: candidate };
  }

  if (parentSessionId) {
    let sessionCwd = "";
    const rpc = getRpcSession(parentSessionId);
    if (rpc?.isAlive()) {
      sessionCwd = rpc.cwd;
    } else {
      const filePath = await resolveSessionPath(parentSessionId);
      if (filePath && getSessionFileFingerprint(filePath)) {
        const header = readSessionHeader(filePath);
        if (header && header.id === parentSessionId && typeof header.cwd === "string") {
          sessionCwd = header.cwd;
        }
      }
    }
    if (sessionCwd.trim()) {
      if (!isFilePathAllowed(sessionCwd, allowedRoots) || !isExistingFilePathAllowed(sessionCwd, allowedRoots)) {
        return { ok: false, response: json({ error: "无权访问该会话工作区" }, 403) };
      }
      return { ok: true, cwd: sessionCwd };
    }
  }

  return { ok: true, cwd: undefined };
}

function parseWorkerInputs(raw: unknown): { ok: true; workers?: CreateSwarmWorkerInput[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, workers: undefined };
  if (!Array.isArray(raw)) {
    return { ok: false, error: "workers 字段必须为数组" };
  }
  if (raw.length === 0) {
    return { ok: true, workers: undefined };
  }
  if (raw.length > SWARM_MAX_WORKERS) {
    return { ok: false, error: `单个 Swarm 最多支持 ${SWARM_MAX_WORKERS} 个 Worker` };
  }

  const workers: CreateSwarmWorkerInput[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `workers[${i}] 必须为对象` };
    }
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name) {
      return { ok: false, error: `workers[${i}].name 不能为空` };
    }
    const task = typeof obj.task === "string" ? obj.task.trim() : "";
    if (!task) {
      return { ok: false, error: `workers[${i}].task 不能为空` };
    }

    let needs: string[] | undefined;
    if (obj.needs !== undefined) {
      if (!Array.isArray(obj.needs) || !obj.needs.every((n) => typeof n === "string")) {
        return { ok: false, error: `workers[${i}].needs 必须为字符串数组` };
      }
      needs = obj.needs.map((n) => n.trim()).filter(Boolean);
    }

    let onUpstreamFailure: "skip" | "continue" | undefined;
    if (obj.onUpstreamFailure !== undefined) {
      if (obj.onUpstreamFailure !== "skip" && obj.onUpstreamFailure !== "continue") {
        return { ok: false, error: `workers[${i}].onUpstreamFailure 仅支持 skip 或 continue` };
      }
      onUpstreamFailure = obj.onUpstreamFailure;
    }

    let isolation: SwarmIsolationMode | undefined;
    if (obj.isolation !== undefined) {
      if (obj.isolation !== "worktree" && obj.isolation !== "shared") {
        return { ok: false, error: `workers[${i}].isolation 仅支持 worktree 或 shared` };
      }
      isolation = obj.isolation;
    }

    let workerBackend: SwarmExecutionBackend | undefined;
    if (obj.executionBackend !== undefined) {
      if (obj.executionBackend !== "subagent" && obj.executionBackend !== "durable") {
        return { ok: false, error: `workers[${i}].executionBackend 仅支持 subagent 或 durable` };
      }
      workerBackend = obj.executionBackend;
    }

    let workerEngine: SwarmWorkerExecutionEngine | undefined;
    if (obj.executionEngine !== undefined) {
      if (obj.executionEngine !== "pi" && obj.executionEngine !== "codex" && obj.executionEngine !== "acp") {
        return { ok: false, error: `workers[${i}].executionEngine 仅支持 pi、codex 或 acp` };
      }
      workerEngine = obj.executionEngine;
    }

    let workerCodexConnectionId: string | undefined;
    if (obj.codexConnectionId !== undefined && obj.codexConnectionId !== null && obj.codexConnectionId !== "") {
      if (typeof obj.codexConnectionId !== "string" || /[\u0000-\u001f\u007f]/.test(obj.codexConnectionId)) {
        return { ok: false, error: `workers[${i}].codexConnectionId 格式无效` };
      }
      workerCodexConnectionId = obj.codexConnectionId.trim().slice(0, 128) || undefined;
    }

    let gateCommand: string | undefined;
    if (obj.gateCommand !== undefined) {
      if (typeof obj.gateCommand !== "string" || /\u0000/.test(obj.gateCommand)) {
        return { ok: false, error: `workers[${i}].gateCommand 格式无效` };
      }
      gateCommand = obj.gateCommand.trim() || undefined;
    }

    let gateExpect: string | undefined;
    if (obj.gateExpect !== undefined) {
      if (typeof obj.gateExpect !== "string" || /\u0000/.test(obj.gateExpect)) {
        return { ok: false, error: `workers[${i}].gateExpect 格式无效` };
      }
      gateExpect = obj.gateExpect.trim() || undefined;
    }

    workers.push({
      ...(typeof obj.id === "string" && obj.id.trim() ? { id: obj.id.trim() } : {}),
      name,
      ...(typeof obj.role === "string" && obj.role.trim() ? { role: obj.role.trim() } : {}),
      task,
      ...(needs ? { needs } : {}),
      ...(onUpstreamFailure ? { onUpstreamFailure } : {}),
      ...(isolation ? { isolation } : {}),
      ...(workerEngine ? { executionEngine: workerEngine } : {}),
      ...(workerCodexConnectionId ? { codexConnectionId: workerCodexConnectionId } : {}),
      ...(workerBackend ? { executionBackend: workerBackend } : {}),
      ...(gateCommand ? { gateCommand } : {}),
      ...(gateExpect ? { gateExpect } : {}),
      ...(typeof obj.gateTimeoutMs === "number" ? { gateTimeoutMs: obj.gateTimeoutMs } : {}),
      ...(typeof obj.maxGateRepairs === "number" ? { maxGateRepairs: obj.maxGateRepairs } : {}),
      ...(typeof obj.rolePreset === "string" && obj.rolePreset.trim() ? { rolePreset: obj.rolePreset.trim() } : {}),
      ...(typeof obj.profile === "string" && obj.profile.trim() ? { profile: obj.profile.trim() } : {}),
      ...(typeof obj.model === "string" && obj.model.trim() ? { model: obj.model.trim() } : {}),
    });
  }

  return { ok: true, workers };
}

export async function GET(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  const authError = checkSwarmAuth(req);
  if (authError) {
    return authError;
  }

  const url = new URL(req.url);
  const rawSessionId = url.searchParams.get("sessionId")?.trim();
  if (rawSessionId && !isValidSessionIdParam(rawSessionId)) {
    return json({ error: "会话标识格式不正确" }, 400);
  }

  const orchestrator = getSwarmOrchestrator();
  const swarms = orchestrator.store.listBoards(
    rawSessionId ? { parentSessionId: rawSessionId } : undefined,
  );
  const activeCount = swarms.filter((s) => s.status === "running" || s.status === "planning").length;

  const includePresets = url.searchParams.get("includePresets") === "1" || url.searchParams.get("includePresets") === "true";
  if (includePresets) {
    const rawCwd = url.searchParams.get("cwd")?.trim();
    const allowedRoots = await getAllowedFileRoots();
    const safeCwd = rawCwd && isFilePathAllowed(rawCwd, allowedRoots) && isExistingFilePathAllowed(rawCwd, allowedRoots)
      ? rawCwd
      : undefined;
    const roles = listSwarmRolePresets(safeCwd);
    const chains = await listSwarmChainTemplates(safeCwd);
    return json({ swarms, activeCount, presets: { roles, chains } });
  }

  return json({ swarms, activeCount });
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  const authError = checkSwarmAuth(req);
  if (authError) {
    return authError;
  }
  if (!hasJsonContentType(req)) {
    return json({ error: "请使用 JSON 格式请求" }, 415);
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return json({ error: "请求体读取失败" }, 400);
  }
  if (!rawBody || rawBody.length > MAX_POST_BODY_BYTES) {
    return json({ error: "请求体大小超出限制或为空" }, 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return json({ error: "请求体不是有效的 JSON" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return json({ error: "请求体必须为 JSON 对象" }, 400);
  }

  const body = parsed as Record<string, unknown>;
  const goal = typeof body.goal === "string" ? body.goal.trim() : "";
  if (!goal) {
    return json({ error: "goal 字段不能为空" }, 400);
  }

  let parentSessionId: string | undefined;
  if (body.parentSessionId !== undefined && body.parentSessionId !== null && body.parentSessionId !== "") {
    if (typeof body.parentSessionId !== "string" || !isValidSessionIdParam(body.parentSessionId.trim())) {
      return json({ error: "parentSessionId 格式不正确" }, 400);
    }
    parentSessionId = body.parentSessionId.trim();
  }

  let maxConcurrency: number | undefined;
  if (body.maxConcurrency !== undefined) {
    if (
      typeof body.maxConcurrency !== "number"
      || !Number.isInteger(body.maxConcurrency)
      || body.maxConcurrency < SWARM_MIN_CONCURRENCY
      || body.maxConcurrency > SWARM_MAX_CONCURRENCY
    ) {
      return json(
        { error: `maxConcurrency 必须为 ${SWARM_MIN_CONCURRENCY}–${SWARM_MAX_CONCURRENCY} 之间的整数` },
        400,
      );
    }
    maxConcurrency = body.maxConcurrency;
  }

  let isolation: SwarmIsolationMode | undefined;
  if (body.isolation !== undefined) {
    if (body.isolation !== "worktree" && body.isolation !== "shared") {
      return json({ error: "isolation 仅支持 worktree 或 shared" }, 400);
    }
    isolation = body.isolation;
  }

  let executionEngine: SwarmWorkerExecutionEngine | undefined;
  if (body.executionEngine !== undefined) {
    if (body.executionEngine !== "pi" && body.executionEngine !== "codex" && body.executionEngine !== "acp") {
      return json({ error: "executionEngine 仅支持 pi、codex 或 acp" }, 400);
    }
    executionEngine = body.executionEngine;
  }

  let codexConnectionId: string | undefined;
  if (body.codexConnectionId !== undefined && body.codexConnectionId !== null && body.codexConnectionId !== "") {
    if (typeof body.codexConnectionId !== "string" || /[\u0000-\u001f\u007f]/.test(body.codexConnectionId)) {
      return json({ error: "codexConnectionId 格式无效" }, 400);
    }
    codexConnectionId = body.codexConnectionId.trim().slice(0, 128) || undefined;
  }

  let autoResume: boolean | undefined;
  if (body.autoResume !== undefined) {
    if (typeof body.autoResume !== "boolean") {
      return json({ error: "autoResume 必须为布尔值" }, 400);
    }
    autoResume = body.autoResume;
  }

  let maxAutoResumes: number | undefined;
  if (body.maxAutoResumes !== undefined && body.maxAutoResumes !== null) {
    if (typeof body.maxAutoResumes !== "number" || !Number.isInteger(body.maxAutoResumes) || body.maxAutoResumes < 1 || body.maxAutoResumes > 10) {
      return json({ error: "maxAutoResumes 必须为 1–10 的整数" }, 400);
    }
    maxAutoResumes = body.maxAutoResumes;
  }

  let executionBackend: SwarmExecutionBackend | undefined;
  if (body.executionBackend !== undefined) {
    if (body.executionBackend !== "subagent" && body.executionBackend !== "durable") {
      return json({ error: "executionBackend 仅支持 subagent 或 durable" }, 400);
    }
    executionBackend = body.executionBackend;
  }

  const parsedRoleModels = parseRoleModelsInput(body.roleModels);
  if (!parsedRoleModels.ok) {
    return json({ error: parsedRoleModels.error }, 400);
  }

  const parsedWorkers = parseWorkerInputs(body.workers);
  if (!parsedWorkers.ok) {
    return json({ error: parsedWorkers.error }, 400);
  }

  const workspace = await resolveOptionalWorkspaceCwd(body.cwd, parentSessionId);
  if (!workspace.ok) {
    return workspace.response;
  }

  let maxTotalCostUsd: number | undefined;
  if (body.maxTotalCostUsd !== undefined && body.maxTotalCostUsd !== null) {
    if (typeof body.maxTotalCostUsd !== "number" || !Number.isFinite(body.maxTotalCostUsd) || body.maxTotalCostUsd <= 0) {
      return json({ error: "maxTotalCostUsd 必须为正数" }, 400);
    }
    maxTotalCostUsd = body.maxTotalCostUsd;
  }

  let maxTotalTokens: number | undefined;
  if (body.maxTotalTokens !== undefined && body.maxTotalTokens !== null) {
    if (typeof body.maxTotalTokens !== "number" || !Number.isInteger(body.maxTotalTokens) || body.maxTotalTokens <= 0) {
      return json({ error: "maxTotalTokens 必须为正整数" }, 400);
    }
    maxTotalTokens = body.maxTotalTokens;
  }

  let autoPlan: boolean | undefined;
  if (body.autoPlan !== undefined) {
    if (typeof body.autoPlan !== "boolean") {
      return json({ error: "autoPlan 必须为布尔值" }, 400);
    }
    autoPlan = body.autoPlan;
  }

  const autoStart = body.autoStart === undefined ? true : Boolean(body.autoStart);
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
  const chain = typeof body.chain === "string" && body.chain.trim() ? body.chain.trim() : undefined;

  try {
    const orchestrator = getSwarmOrchestrator();
    const created = await orchestrator.createSwarm({
      ...(title ? { title } : {}),
      goal,
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(workspace.cwd ? { cwd: workspace.cwd } : {}),
      ...(maxConcurrency !== undefined ? { maxConcurrency } : {}),
      ...(isolation ? { isolation } : {}),
      ...(executionEngine ? { executionEngine } : {}),
      ...(codexConnectionId ? { codexConnectionId } : {}),
      ...(autoResume !== undefined ? { autoResume } : {}),
      ...(maxAutoResumes !== undefined ? { maxAutoResumes } : {}),
      ...(executionBackend ? { executionBackend } : {}),
      ...(maxTotalCostUsd !== undefined ? { maxTotalCostUsd } : {}),
      ...(maxTotalTokens !== undefined ? { maxTotalTokens } : {}),
      ...(parsedRoleModels.roleModels ? { roleModels: parsedRoleModels.roleModels } : {}),
      ...(chain ? { chain } : {}),
      ...(parsedWorkers.workers ? { workers: parsedWorkers.workers } : {}),
      ...(autoPlan !== undefined ? { autoPlan } : {}),
      autoStart,
    });
    return json({ ok: true, swarm: created.swarm, started: created.started }, 201);
  } catch (error) {
    const info = getSwarmHttpErrorInfo(error);
    if (info) {
      return json(
        { error: sanitizeSwarmText(info.message, { preserveNewlines: false }) },
        info.statusCode,
      );
    }
    return json({ error: "创建 Swarm 协作看板失败" }, 500);
  }
}
