import type { SessionInfo } from "./types";
import { workspaceKeyOf } from "./workspace-memory";

export interface RecentProject {
  /** Stable server-provided identity used for comparison and Map keys. */
  key: string;
  /** Original project path used for display and filesystem operations. */
  root: string;
}

/** Check if a root path is a legitimate project workspace (filters out temporary test paths). */
export function isLegitimateProjectRoot(root: string): boolean {
  if (!root || typeof root !== "string") return false;
  const normalized = root.trim().replace(/\\/g, "/");
  // 排除 /tmp、/private/tmp 或 /app 等临时/系统路径，防止测试或容器临时路径污染项目列表
  if (
    normalized === "/tmp" ||
    normalized.startsWith("/tmp/") ||
    normalized === "/private/tmp" ||
    normalized.startsWith("/private/tmp/") ||
    normalized === "/app"
  ) {
    return false;
  }
  return true;
}

/** Projects sorted by most recent activity and deduplicated by stable key. */
export function getRecentProjects(sessions: readonly SessionInfo[]): RecentProject[] {
  const latestByProject = new Map<string, { root: string; modified: string }>();
  for (const session of sessions) {
    const root = session.projectRoot ?? session.cwd;
    if (!root || !isLegitimateProjectRoot(root)) continue;
    const key = workspaceKeyOf(session);
    const previous = latestByProject.get(key);
    if (!previous || session.modified > previous.modified) {
      latestByProject.set(key, { root, modified: session.modified });
    }
  }
  return [...latestByProject.entries()]
    .sort((a, b) => b[1].modified.localeCompare(a[1].modified))
    .map(([key, { root }]) => ({ key, root }));
}

export function getProjectActivity(
  sessions: readonly SessionInfo[],
  runningSessionIds: ReadonlySet<string>,
  unreadSessionIds: ReadonlySet<string>,
): Map<string, { running: number; unread: number }> {
  const counts = new Map<string, { running: number; unread: number }>();
  for (const session of sessions) {
    const key = workspaceKeyOf(session);
    if (!key) continue;
    let entry = counts.get(key);
    if (!entry) {
      entry = { running: 0, unread: 0 };
      counts.set(key, entry);
    }
    if (runningSessionIds.has(session.id)) entry.running++;
    if (unreadSessionIds.has(session.id)) entry.unread++;
  }
  return counts;
}

export function sessionsForProject(
  sessions: readonly SessionInfo[],
  projectKey: string,
  selectedCwd?: string | null,
): SessionInfo[] {
  // A Codex history can report its exact cwd as its project root while the
  // worktree lookup resolves the same cwd to its containing Git project.
  // Include only the explicitly selected cwd; prefix matching would also
  // include unrelated nested repositories.
  return sessions.filter((session) => workspaceKeyOf(session) === projectKey
    || Boolean(selectedCwd && session.cwd === selectedCwd));
}
