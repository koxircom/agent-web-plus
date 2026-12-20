import type { SessionInfo } from "./types";
import { workspaceKeyOf } from "./workspace-memory";

export interface RecentProject {
  /** Stable server-provided identity used for comparison and Map keys. */
  key: string;
  /** Original project path used for display and filesystem operations. */
  root: string;
  /** Optional catalog label. Pi projects continue to display their path. */
  name?: string;
}

/** A Codex project explicitly registered by the selected execution connection. */
export interface CodexRegisteredProject {
  key: string;
  name: string;
  cwd: string;
}

export interface CodexProject extends RecentProject {
  name: string;
  cwd: string;
}

export interface CodexProjectCatalogSnapshot {
  connectionId: string | null;
  generation: number;
  status: "idle" | "loading" | "ready" | "failed";
}

function codexConnectionIdentity(connectionId?: string | null): string {
  return connectionId && connectionId !== "legacy" ? connectionId : "legacy";
}

export function isCurrentCodexProjectCatalogGeneration(generation: number, currentGeneration: number): boolean {
  return generation === currentGeneration;
}

export function codexProjectCatalogMatchesConnection(
  catalog: Pick<CodexProjectCatalogSnapshot, "connectionId">,
  connectionId?: string | null,
): boolean {
  return codexConnectionIdentity(catalog.connectionId) === codexConnectionIdentity(connectionId);
}

/** Validate and project the bridge's registered directory list without inferring entries from history. */
export function getCodexRegisteredProjects(value: readonly unknown[]): CodexProject[] {
  const candidates = new Map<string, CodexProject | null>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const project = entry as Partial<CodexRegisteredProject>;
    if (typeof project.key !== "string" || !project.key.trim()
      || typeof project.name !== "string" || !project.name.trim()
      || typeof project.cwd !== "string" || !project.cwd.trim()) continue;
    if (candidates.has(project.key)) {
      candidates.set(project.key, null);
      continue;
    }
    candidates.set(project.key, { key: project.key, name: project.name, cwd: project.cwd, root: project.cwd });
  }
  return [...candidates.values()].filter((project): project is CodexProject => project !== null);
}

/** The Codex workspace identity is an explicit bridge key; paths are never a fallback. */
export function codexWorkspaceKeyOf(session: SessionInfo): string | null {
  const key = (session as SessionInfo & { codexWorkspaceKey?: unknown }).codexWorkspaceKey;
  return typeof key === "string" && key.length > 0 ? key : null;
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
  options: { engine?: "pi" | "codex" | "acp"; allowedProjectKeys?: ReadonlySet<string> } = {},
): Map<string, { running: number; unread: number }> {
  const counts = new Map<string, { running: number; unread: number }>();
  for (const session of sessions) {
    const key = options.engine === "codex" ? codexWorkspaceKeyOf(session) : workspaceKeyOf(session);
    if (!key) continue;
    if (options.engine === "codex" && options.allowedProjectKeys && !options.allowedProjectKeys.has(key)) continue;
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
  engine: "pi" | "codex" | "acp" = "pi",
): SessionInfo[] {
  if (engine === "codex") {
    return sessions.filter((session) => codexWorkspaceKeyOf(session) === projectKey);
  }
  // A Codex history can report its exact cwd as its project root while the
  // worktree lookup resolves the same cwd to its containing Git project.
  // Include only the explicitly selected cwd; prefix matching would also
  // include unrelated nested repositories.
  return sessions.filter((session) => workspaceKeyOf(session) === projectKey
    || Boolean(selectedCwd && session.cwd === selectedCwd));
}
