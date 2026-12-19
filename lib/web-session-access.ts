import { getRpcSession } from "./rpc-manager";
import { readSessionHeader, resolveSessionPath } from "./session-reader";
import { getSessionOwner, isSessionVisibleToUser } from "./web-session-owners";
import { resolveRequestWebUser, type ResolvedWebUser } from "./web-users";

export {
  authorizeAdminApiRequest,
  authorizeRequestTerminalAccess,
  canUserAccessBatchDeleteJob,
  canUserAccessTerminal,
  recordBatchDeleteJobOwner,
} from "./web-access-guards";

function isCodexSessionId(id: string): boolean {
  return id === "codex" || id.startsWith("codex:");
}

function isAcpSessionId(id: string): boolean {
  return id === "acp" || id.startsWith("acp:");
}

export async function getSessionCwdForAccess(id: string): Promise<string | undefined> {
  if (!id || isCodexSessionId(id) || isAcpSessionId(id)) return undefined;
  const rpc = getRpcSession(id);
  if (rpc?.cwd) return rpc.cwd;
  const filePath = rpc?.sessionFile || (await resolveSessionPath(id));
  if (!filePath) return undefined;
  return readSessionHeader(filePath)?.cwd;
}

export async function canUserAccessSession(
  id: string,
  user: ResolvedWebUser | null | undefined,
  knownCwd?: string,
): Promise<boolean> {
  if (!user || user.role === "admin") return true;
  const owner = getSessionOwner(id);
  if (owner) return owner === user.username;
  if (isCodexSessionId(id) || isAcpSessionId(id)) return false;
  const cwd = knownCwd ?? (await getSessionCwdForAccess(id));
  return isSessionVisibleToUser({ id, cwd }, user);
}

export async function authorizeRequestSessionAccess(
  request: Request,
  id: string,
  knownCwd?: string,
): Promise<{ user: ResolvedWebUser | null; denied: boolean }> {
  const user = resolveRequestWebUser(request);
  if (!user || user.role === "admin") return { user, denied: false };
  const allowed = await canUserAccessSession(id, user, knownCwd);
  return { user, denied: !allowed };
}

export async function filterRunningStatusPayloadForUser<T extends Record<string, unknown>>(
  payload: T,
  user: ResolvedWebUser | null | undefined,
): Promise<T> {
  if (!user || user.role === "admin") return payload;
  const memo = new Map<string, Promise<boolean>>();
  const check = (sessionId: unknown): Promise<boolean> => {
    if (typeof sessionId !== "string" || !sessionId) return Promise.resolve(false);
    let p = memo.get(sessionId);
    if (!p) {
      p = canUserAccessSession(sessionId, user);
      memo.set(sessionId, p);
    }
    return p;
  };
  const filterIdArray = async (raw: unknown): Promise<string[] | undefined> => {
    if (!Array.isArray(raw)) return undefined;
    const out: string[] = [];
    for (const id of raw) {
      if (typeof id === "string" && (await check(id))) out.push(id);
    }
    return out;
  };

  const next: Record<string, unknown> = { ...payload };
  const runningIds = await filterIdArray(payload.runningSessionIds);
  if (runningIds) next.runningSessionIds = runningIds;

  const suppressedIds = await filterIdArray(payload.completionNotificationSuppressedSessionIds);
  if (suppressedIds) next.completionNotificationSuppressedSessionIds = suppressedIds;

  if (payload.statusSnapshot && typeof payload.statusSnapshot === "object") {
    const snap = payload.statusSnapshot as Record<string, unknown>;
    if (Array.isArray(snap.executions)) {
      const execs = [];
      for (const item of snap.executions) {
        if (item && typeof item === "object" && (await check((item as { sessionId?: unknown }).sessionId))) {
          execs.push(item);
        }
      }
      next.statusSnapshot = { ...snap, executions: execs };
    }
  }

  if (payload.interactionState && typeof payload.interactionState === "object") {
    const ist = payload.interactionState as Record<string, unknown>;
    if (Array.isArray(ist.sessions)) {
      const sessions = [];
      for (const item of ist.sessions) {
        if (item && typeof item === "object" && (await check((item as { sessionId?: unknown }).sessionId))) {
          sessions.push(item);
        }
      }
      next.interactionState = { ...ist, sessions };
    }
  }

  if (payload.completionReview && typeof payload.completionReview === "object") {
    const rev = payload.completionReview as Record<string, unknown>;
    const sessions = Array.isArray(rev.sessions)
      ? (await Promise.all(rev.sessions.map(async (item) =>
          item && typeof item === "object" && (await check((item as { sessionId?: unknown }).sessionId)) ? item : null,
        ))).filter(Boolean)
      : rev.sessions;
    const unknownIds = await filterIdArray(rev.unknownSessionIds);
    next.completionReview = {
      ...rev,
      sessions,
      ...(unknownIds ? { unknownSessionIds: unknownIds } : {}),
    };
  }

  if (payload.collaborationWaitingSessions && typeof payload.collaborationWaitingSessions === "object" && !Array.isArray(payload.collaborationWaitingSessions)) {
    const filtered: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(payload.collaborationWaitingSessions as Record<string, unknown>)) {
      const candidateSid =
        val && typeof val === "object" && typeof (val as { sessionId?: unknown }).sessionId === "string"
          ? (val as { sessionId: string }).sessionId
          : key;
      if (await check(candidateSid)) {
        filtered[key] = val;
      }
    }
    next.collaborationWaitingSessions = filtered;
  }

  return next as T;
}
