import { readdirSync } from "fs";
import { homedir } from "os";
import path from "path";
import { getAdditionalAllowedRoots, normalizeSlashes } from "./allowed-roots";
import { isExistingPathWithinRoots, isPathWithinRoots } from "./path-security";
import { filterAllowedRootsForUser, resolveRequestWebUser, type ResolvedWebUser } from "./web-users";
import { listAllSessions } from "./session-reader";
export { allowFileRoot, normalizeSlashes } from "./allowed-roots";
export { isWindowsAbsolutePath } from "./paths";

// Short-TTL cache for the allowed-roots set. Without this, every file list/read
// request re-scans every pi session on disk just to check access. 5s is short
// enough that newly-created cwds appear promptly; stored on globalThis so it
// survives Next.js hot-reload.
declare global {
  var __piAllowedRootsCache: { roots: Set<string>; expiresAt: number } | undefined;
}

const ALLOWED_ROOTS_TTL_MS = 30_000;

export async function getAllowedFileRoots(): Promise<Set<string>> {
  const now = Date.now();
  const cached = globalThis.__piAllowedRootsCache;
  if (cached && cached.expiresAt > now) return cached.roots;

  const sessions = await listAllSessions({ allowStale: true });
  const roots = new Set<string>();
  for (const s of sessions) {
    if (s.cwd) roots.add(normalizeSlashes(s.cwd));
    // The project root (main repo shared by all worktrees) is browsable too —
    // the project dropdown lists it even when only worktrees have sessions.
    if (s.projectRoot) roots.add(normalizeSlashes(s.projectRoot));
  }

  // Also allow ~/pi-cwd/<YYYYMMDD> (current default-cwd) and legacy ~/pi-cwd-<YYYYMMDD> directories.
  try {
    const home = homedir();
    for (const name of readdirSync(home)) {
      if (/^pi-cwd-\d{8}$/.test(name)) {
        roots.add(normalizeSlashes(path.join(home, name)));
      }
    }
    const defaultCwdParent = path.join(home, "pi-cwd");
    for (const name of readdirSync(defaultCwdParent)) {
      if (/^\d{8}$/.test(name)) {
        roots.add(normalizeSlashes(path.join(defaultCwdParent, name)));
      }
    }
  } catch {
    // ignore if home or default-cwd parent is unreadable
  }

  for (const root of getAdditionalAllowedRoots()) roots.add(root);

  globalThis.__piAllowedRootsCache = { roots, expiresAt: now + ALLOWED_ROOTS_TTL_MS };
  return roots;
}

/** Authorize a path lexically, without touching the filesystem. */
export function isFilePathAllowed(target: string, allowedRoots: Set<string>): boolean {
  return isPathWithinRoots(target, allowedRoots);
}

/** Authorize an existing path after resolving symbolic links. */
export function isExistingFilePathAllowed(target: string, allowedRoots: Set<string>): boolean {
  return isExistingPathWithinRoots(target, allowedRoots);
}

/** Filter global allowed roots by the authenticated web user's whitelist (admin = unrestricted). */
export async function getAllowedFileRootsForUser(user: ResolvedWebUser | null | undefined): Promise<Set<string>> {
  const roots = await getAllowedFileRoots();
  return filterAllowedRootsForUser(roots, user);
}

/** Resolve the authenticated user from a Request and return their permitted file roots. */
export async function getAllowedFileRootsForRequest(request: Request | null | undefined): Promise<Set<string>> {
  const user = resolveRequestWebUser(request);
  return getAllowedFileRootsForUser(user);
}
