import "server-only";
import { CodexBridgeError, codexBridgeConnectionIdentity, codexBridgeJson } from "./codex-bridge-client";
import { codexConnectionIdentity } from "../execution-engine-settings";
import { codexProjectKey } from "./codex-projection";

export interface CodexWorktreeEntry {
  path: string;
  branch: string;
  isMain: boolean;
}

export interface CodexWorktreeResponse {
  projectRoot: string;
  projectKey: string;
  codexWorkspaceKey?: string;
  isGit: boolean;
  isTopLevel: boolean;
  currentWorktreePath: string | null;
  worktrees: CodexWorktreeEntry[];
  error?: string;
}

export async function fetchCodexWorktrees(cwd: string, connectionId?: string): Promise<CodexWorktreeResponse> {
  const identity = connectionId ? await codexBridgeConnectionIdentity(connectionId) : await codexConnectionIdentity();
  const options = { connectionIdentity: identity, ...(connectionId ? { connectionId } : {}) };
  const [result, resolved] = await Promise.all([
    codexBridgeJson(`/api/projects/worktrees?cwd=${encodeURIComponent(cwd)}`, undefined, options),
    codexBridgeJson("/api/projects/resolve", { cwd }, options).catch((error: unknown) => {
      // Old bridges or removed paths may lack a workspace result; never guess one.
      if (error instanceof CodexBridgeError && [400, 403, 404].includes(error.status)) return null;
      throw error;
    }),
  ]);
  const currentIdentity = connectionId ? await codexBridgeConnectionIdentity(connectionId) : await codexConnectionIdentity();
  if (currentIdentity !== identity) throw new CodexBridgeError("执行端配置已改变，请重新打开工作区", 409, "codex_session_refresh");
  const root = result.projectRoot || cwd;
  return {
    projectRoot: root,
    projectKey: result.projectKey?.startsWith("codex:") ? result.projectKey : codexProjectKey(root),
    ...(typeof resolved?.projectKey === "string" && resolved.projectKey ? { codexWorkspaceKey: resolved.projectKey } : {}),
    isGit: Boolean(result.isGit),
    isTopLevel: Boolean(result.isTopLevel),
    currentWorktreePath: result.currentWorktreePath ?? null,
    worktrees: Array.isArray(result.worktrees) ? result.worktrees : [],
  };
}

export async function createCodexWorktree(cwd: string, branch: string, connectionId?: string): Promise<{ path: string; branch: string }> {
  return await codexBridgeJson("/api/projects/worktrees", { cwd, branch }, { timeout: 35000, ...(connectionId ? { connectionId } : {}) });
}

export async function browseCodexDirectories(path?: string | null, connectionId?: string): Promise<{
  path: string;
  parentPath: string | null;
  directories: { name: string; path: string }[];
}> {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  const result = await codexBridgeJson(`/api/projects/browse${query}`, undefined, connectionId ? { connectionId } : undefined);
  return {
    path: result.path || "",
    parentPath: result.parentPath ?? null,
    directories: Array.isArray(result.directories) ? result.directories : [],
  };
}

export async function validateCodexCwd(cwd: string, connectionId?: string): Promise<{
  success: boolean;
  cwd: string;
  projectRoot: string;
  projectKey: string;
  isGit: boolean;
}> {
  return await codexBridgeJson("/api/projects/resolve", { cwd }, connectionId ? { connectionId } : undefined);
}
