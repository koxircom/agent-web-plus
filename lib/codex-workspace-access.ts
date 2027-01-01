import { NextResponse } from "next/server";
import { canUserAccessSession } from "./web-session-access";
import {
  getMemberWhitelistRoots,
  isCwdAllowedForUser,
  resolveRequestWebUser,
  type ResolvedWebUser,
} from "./web-users";

/**
 * Enforces multi-user `member` RBAC and `allowedRoots` directory boundaries
 * before dispatching to Codex bridge or remote Windows ACP workspace handlers.
 * Returns `null` when permitted (all `admin` / single-user requests pass with zero overhead),
 * or a `403` `NextResponse` when a restricted `member` requests an unowned session or disallowed path.
 */
export async function authorizeCodexOrRemoteWorkspaceRequest(
  request: Request,
  options: {
    targetPaths?: Array<string | null | undefined>;
    sessionId?: string | null;
    errorMessage?: string;
  } = {},
): Promise<NextResponse | null> {
  const webUser = resolveRequestWebUser(request);
  if (!webUser || webUser.role === "admin") {
    return null;
  }

  const deniedMessage = options.errorMessage ?? "Access denied";

  if (options.sessionId) {
    const sessionAllowed = await canUserAccessSession(options.sessionId, webUser);
    if (!sessionAllowed) {
      return NextResponse.json({ error: deniedMessage }, { status: 403 });
    }
  }

  const whitelist = getMemberWhitelistRoots(webUser);
  if (whitelist.size === 0) {
    return NextResponse.json({ error: deniedMessage }, { status: 403 });
  }

  const paths = (options.targetPaths ?? []).filter((value): value is string => typeof value === "string");
  for (const targetPath of paths) {
    const trimmed = targetPath.trim();
    if (!trimmed || !isCwdAllowedForUser(trimmed, webUser)) {
      return NextResponse.json({ error: deniedMessage }, { status: 403 });
    }
  }

  return null;
}

/**
 * Resolves the safe home / default directory exposed to a restricted `member` account,
 * preventing leakage of the server's admin `os.homedir()` (`/root`) or unpermitted Codex roots.
 */
export function resolveMemberSafeHomeCwd(
  user: ResolvedWebUser,
  candidatePaths: readonly string[] = [],
): string {
  if (user.defaultCwd && isCwdAllowedForUser(user.defaultCwd, user)) {
    return user.defaultCwd;
  }
  for (const candidate of candidatePaths) {
    if (candidate && isCwdAllowedForUser(candidate, user)) {
      return candidate;
    }
  }
  const firstWhitelist = [...getMemberWhitelistRoots(user)][0];
  return firstWhitelist ?? "";
}
