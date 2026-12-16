import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import type { CodexProject, CodexProjectCatalogSnapshot } from "@/lib/project-groups";
import type { SessionTreeNode } from "@/lib/types";

export type ToolSafetyMode = "auto" | "confirm_destructive" | "read_only";
export const TOOL_SAFETY_ORDER: readonly ToolSafetyMode[] = ["auto", "confirm_destructive", "read_only"];
export const TOOL_SAFETY_MENU_ORDER: readonly ToolSafetyMode[] = ["read_only", "confirm_destructive", "auto"];
export const TOOL_SAFETY_LABELS: Record<ToolSafetyMode, string> = {
  auto: "完全访问权限",
  confirm_destructive: "帮我批准",
  read_only: "只读模式",
};

export function hasSessionBranches(nodes: SessionTreeNode[]): boolean {
  if (nodes.length > 1) return true;
  const stack: SessionTreeNode[] = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.children.length > 1) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

export function resolveSettingsShortcutFocus(host: HTMLElement | null, opener: Element): Element | null {
  const id = opener.getAttribute("data-shortcut-id");
  if (!id) return opener;
  const buttons = Array.from(host?.querySelectorAll<HTMLButtonElement>("button[data-shortcut-id]:not(:disabled)") ?? []);
  return buttons.find((button) => button.dataset.shortcutId === id) ?? buttons[0] ?? null;
}

export type SessionCopyField = "file" | "id" | "projectDir" | "gitBranch" | "gitWorktree";

export function codexSessionConnectionId(sessionId?: string | null): string | null {
  if (!sessionId?.startsWith("codex:")) return null;
  try { return decodeCodexSessionId(sessionId).connectionId; } catch { return null; }
}

export type CodexProjectCatalogState = CodexProjectCatalogSnapshot & {
  projects: CodexProject[];
};

export function resolveStartupCodexConnection(
  sessionId: string | null,
  queryConnection: string | null,
  selectedConnection: string | null,
  connections: Array<{ id?: unknown; enabled?: unknown }>,
): { connectionId: string | null; error: string | null } {
  const encoded = codexSessionConnectionId(sessionId);
  const query = queryConnection?.trim() || null;
  if (sessionId?.startsWith("codex:") && !encoded) return { connectionId: null, error: "Invalid session connection; link preserved." };
  if (encoded && query && encoded !== query) return { connectionId: null, error: "Session and URL connection disagree; link preserved." };
  const explicit = encoded ?? query;
  if (explicit === "native") {
    return { connectionId: null, error: null };
  }
  if (explicit && explicit !== "legacy" && !connections.some((c) => c.id === explicit && c.enabled === true)) {
    return { connectionId: null, error: "Requested connection is unavailable; no default connection selected." };
  }
  return { connectionId: explicit ?? selectedConnection, error: null };
}

export function connectionQuery(connectionId?: string | null): string {
  return connectionId && connectionId !== "legacy" && connectionId !== "native" ? `&connectionId=${encodeURIComponent(connectionId)}` : "";
}

export type AutoNameStatus =
  | { kind: "idle" }
  | { kind: "naming" }
  | { kind: "success" }
  | { kind: "error"; message: string };

export const TOP_BAR_ICON_BUTTON_SIZE = 36;
export const AGENT_PANEL_WIDTH = 420;

export type ExecutionEngineKind = "pi" | "codex" | "acp";

export function buildNewSessionDraftKey(draftId: string, engine: ExecutionEngineKind): string {
  const normalizedId = draftId && draftId.trim() ? draftId.trim() : "initial";
  return `new:engine:${engine}:${normalizedId}`;
}

export function engineOfNewSessionDraftKey(draftKey?: string | null): ExecutionEngineKind | null {
  if (!draftKey) return null;
  if (draftKey.startsWith("new:engine:")) {
    const engine = draftKey.slice("new:engine:".length).split(":")[0];
    if (engine === "pi" || engine === "codex" || engine === "acp") return engine;
  }
  if (draftKey.startsWith("parked-new:engine:")) {
    const engine = draftKey.slice("parked-new:engine:".length);
    if (engine === "pi" || engine === "codex" || engine === "acp") return engine;
  }
  return null;
}

export function parkedNewSessionDraftKey(cwd: string, engine?: ExecutionEngineKind): string {
  if (engine) return `parked-new:engine:${engine}`;
  return `parked-new:${cwd}`;
}
