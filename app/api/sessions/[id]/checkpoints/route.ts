import { NextResponse } from "next/server";
import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import {
  getAllowedFileRootsForRequest,
  isExistingFilePathAllowed,
  isFilePathAllowed,
} from "@/lib/file-access";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";
import {
  CheckpointError,
  listSessionCheckpoints,
  validateCheckpointRefForSession,
  type SessionCheckpointEntry,
} from "@/lib/git-checkpoint";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { getRpcSession } from "@/lib/rpc-manager";
import {
  getSessionFileFingerprint,
  readSessionHeader,
  resolveSessionPath,
} from "@/lib/session-reader";
import {
  executeAtomicCheckpointRollback,
  type CheckpointRollbackMode,
} from "@/lib/session-tree-rewind";
import { WorkspaceActivityConflictError } from "@/lib/workspace-activity";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_POST_BODY_BYTES = 4096;
const MAX_SESSION_ID_LENGTH = 256;

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function toPublicCheckpoint(
  entry: SessionCheckpointEntry,
): SessionCheckpointEntry & { hasConversationAnchor: boolean } {
  return {
    id: entry.id,
    ref: entry.ref,
    turnId: entry.turnId,
    createdAt: entry.createdAt,
    summary: entry.summary,
    changedFilesCount: entry.changedFilesCount,
    ...(entry.leafEntryId ? { leafEntryId: entry.leafEntryId } : {}),
    ...(entry.userEntryId ? { userEntryId: entry.userEntryId } : {}),
    hasConversationAnchor: Boolean(entry.leafEntryId || entry.userEntryId),
  };
}

function isValidSessionIdParam(id: string): boolean {
  return (
    typeof id === "string"
    && id.length > 0
    && id.length <= MAX_SESSION_ID_LENGTH
    && !/[\u0000-\u001f\u007f/\\]/.test(id)
  );
}

type SessionWorkspaceResolution =
  | { ok: true; cwd: string; isRunning: boolean }
  | { ok: false; response: NextResponse };

async function resolveSessionWorkspace(req: Request, id: string): Promise<SessionWorkspaceResolution> {
  if (!isValidSessionIdParam(id)) {
    return {
      ok: false,
      response: json({ error: "会话标识格式不正确" }, 400),
    };
  }

  let cwd = "";
  let isRunning = false;

  if (isCodexSessionId(id)) {
    try {
      const { readCodexSession } = await import("@/lib/execution-engines/codex-engine");
      const codexData = await readCodexSession(id, req);
      cwd = typeof codexData?.header?.cwd === "string" ? codexData.header.cwd : "";
    } catch {
      return { ok: false, response: json({ error: "会话不存在" }, 404) };
    }
  } else if (isAcpSessionId(id)) {
    try {
      const { readAcpSession } = await import("@/lib/execution-engines/acp-engine");
      const acpData = await readAcpSession(id, req);
      cwd = typeof acpData?.header?.cwd === "string" ? acpData.header.cwd : "";
    } catch {
      return { ok: false, response: json({ error: "会话不存在" }, 404) };
    }
  } else {
    const rpc = getRpcSession(id);
    if (rpc?.isAlive()) {
      cwd = rpc.cwd;
      isRunning = rpc.isRunning();
    } else {
      const filePath = await resolveSessionPath(id);
      if (!filePath || !getSessionFileFingerprint(filePath)) {
        return { ok: false, response: json({ error: "会话不存在" }, 404) };
      }
      const header = readSessionHeader(filePath);
      if (!header || header.id !== id || typeof header.cwd !== "string" || !header.cwd.trim()) {
        return { ok: false, response: json({ error: "会话不存在" }, 404) };
      }
      cwd = header.cwd;
    }
  }

  if (!cwd.trim()) {
    return { ok: false, response: json({ error: "会话工作区不可用" }, 404) };
  }

  if ((await authorizeRequestSessionAccess(req, id, cwd)).denied) {
    return { ok: false, response: json({ error: "无权访问该会话工作区" }, 403) };
  }
  const allowedRoots = await getAllowedFileRootsForRequest(req);
  if (!isFilePathAllowed(cwd, allowedRoots) || !isExistingFilePathAllowed(cwd, allowedRoots)) {
    return { ok: false, response: json({ error: "无权访问该会话工作区" }, 403) };
  }

  return { ok: true, cwd, isRunning };
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }

  const { id } = await params;
  const resolved = await resolveSessionWorkspace(req, id);
  if (!resolved.ok) return resolved.response;

  try {
    const result = await listSessionCheckpoints(resolved.cwd, id);
    return json({
      sessionId: id,
      isGitRepo: result.isGitRepo,
      ...(result.isGitRepo || result.checkpoints.length > 0 ? { storageKind: result.storageKind } : {}),
      ...(result.skipReason ? { skipReason: result.skipReason } : {}),
      checkpoints: result.checkpoints.map(toPublicCheckpoint),
    });
  } catch (error) {
    if (error instanceof CheckpointError) {
      return json({ error: error.message }, error.statusCode);
    }
    return json({ error: "读取快照列表失败" }, 500);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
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
    return json({ error: "请求体格式无效" }, 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return json({ error: "请求体不是有效的 JSON" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return json({ error: "请求体必须为对象" }, 400);
  }
  const body = parsed as Record<string, unknown>;
  const keys = Object.keys(body);
  const allowedKeys = new Set(["ref", "mode"]);
  if (
    keys.length === 0
    || keys.some((key) => !allowedKeys.has(key))
    || typeof body.ref !== "string"
    || !body.ref.trim()
  ) {
    return json({ error: "请求体必须包含有效的 ref 字段，且不允许包含未知字段" }, 400);
  }
  if (body.mode !== undefined && body.mode !== "atomic" && body.mode !== "files_only") {
    return json({ error: "回滚模式无效，仅支持 atomic 或 files_only" }, 400);
  }
  const mode: CheckpointRollbackMode = body.mode === "files_only" ? "files_only" : "atomic";

  const { id } = await params;
  if (!isValidSessionIdParam(id)) {
    return json({ error: "会话标识格式不正确" }, 400);
  }
  // Codex / ACP sessions do not share Pi's JSONL conversation tree, so degrade cleanly to files_only rollback.
  const effectiveMode: CheckpointRollbackMode =
    isCodexSessionId(id) || isAcpSessionId(id) ? "files_only" : mode;

  const refValidation = validateCheckpointRefForSession(id, body.ref);
  if (!refValidation.valid) {
    return json({ error: "快照引用无效或不属于当前会话" }, 400);
  }

  const resolved = await resolveSessionWorkspace(req, id);
  if (!resolved.ok) return resolved.response;

  if (resolved.isRunning) {
    return json({ error: "会话正在运行中，请先停止当前任务后再回滚快照" }, 409);
  }

  try {
    const restored = await executeAtomicCheckpointRollback({
      sessionId: id,
      cwd: resolved.cwd,
      ref: refValidation.ref,
      mode: effectiveMode,
    });
    return json({
      ok: true,
      restoredRef: restored.restoredRef,
      preRollbackRef: restored.preRollbackRef,
      mode: restored.mode,
      conversationRewound: restored.conversationRewound,
      targetEntryId: restored.targetEntryId,
      previousLeafEntryId: restored.previousLeafEntryId,
    });
  } catch (error) {
    if (error instanceof CheckpointError || error instanceof WorkspaceActivityConflictError) {
      return json({ error: error.message }, error.statusCode);
    }
    return json({ error: "快照回滚失败" }, 500);
  }
}
