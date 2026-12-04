import { getTerminalCwd } from "./terminal-manager";
import { isTerminalVisibleToUser } from "./web-session-owners";
import { isAnyAuthEnabled, resolveRequestWebUser, type ResolvedWebUser } from "./web-users";

const DELETE_JOB_OWNERS_SYMBOL = Symbol.for("pi-web.deleteJobOwners");

function getDeleteJobOwnerMap(): Map<string, string> {
  const g = globalThis as Record<symbol, Map<string, string> | undefined>;
  let map = g[DELETE_JOB_OWNERS_SYMBOL];
  if (!map) {
    map = new Map<string, string>();
    g[DELETE_JOB_OWNERS_SYMBOL] = map;
  }
  return map;
}

export function canUserAccessTerminal(
  id: string,
  user: ResolvedWebUser | null | undefined,
  knownCwd?: string,
): boolean {
  if (!user || user.role === "admin") return true;
  const cwd = knownCwd ?? getTerminalCwd(id) ?? undefined;
  return isTerminalVisibleToUser(id, user, cwd);
}

export function authorizeRequestTerminalAccess(
  request: Request,
  id: string,
  knownCwd?: string,
): { user: ResolvedWebUser | null; denied: boolean } {
  const user = resolveRequestWebUser(request);
  if (!user || user.role === "admin") return { user, denied: false };
  const allowed = canUserAccessTerminal(id, user, knownCwd);
  return { user, denied: !allowed };
}

export function recordBatchDeleteJobOwner(jobId: string, username: string): void {
  const cleanId = jobId.trim();
  const cleanUser = username.trim().toLowerCase();
  if (!cleanId || !cleanUser) return;
  const map = getDeleteJobOwnerMap();
  map.set(cleanId, cleanUser);
  if (map.size > 500) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
}

export function canUserAccessBatchDeleteJob(jobId: string, user: ResolvedWebUser | null | undefined): boolean {
  if (!user || user.role === "admin") return true;
  const owner = getDeleteJobOwnerMap().get(jobId);
  return owner === user.username;
}

export function authorizeAdminApiRequest(request: Request): { status: 401 | 403; error: string } | null {
  const password = process.env.PI_WEB_PASSWORD;
  if (!isAnyAuthEnabled(password)) return null;
  const user = resolveRequestWebUser(request, password);
  if (!user) return { status: 401, error: "需要身份验证" };
  if (user.role !== "admin") return { status: 403, error: "仅管理员可访问此接口" };
  return null;
}
