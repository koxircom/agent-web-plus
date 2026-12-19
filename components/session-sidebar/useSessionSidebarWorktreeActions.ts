import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { WorktreeState } from "./SessionSidebarPrimitives";

export function useSessionSidebarWorktreeActions(options: {
  executionEngine: "pi" | "codex" | "acp";
  connectionId?: string | null;
  isCodexEngine: boolean;
  worktreeState: WorktreeState | null;
  setWorktreeState: Dispatch<SetStateAction<WorktreeState | null>>;
  currentWorktreePath: string | null;
  wtNewBranch: string;
  setWtNewBranch: Dispatch<SetStateAction<string>>;
  setWtNewOpen: Dispatch<SetStateAction<boolean>>;
  wtBusy: boolean;
  setWtBusy: Dispatch<SetStateAction<boolean>>;
  setWtError: Dispatch<SetStateAction<string | null>>;
  setWtConfirmRemove: Dispatch<SetStateAction<string | null>>;
  setWtDropdownOpen: Dispatch<SetStateAction<boolean>>;
  setWtRefreshKey: Dispatch<SetStateAction<number>>;
  setSelectedCwd: Dispatch<SetStateAction<string | null>>;
  setCustomPathOpen: Dispatch<SetStateAction<boolean>>;
  setCustomPathError: Dispatch<SetStateAction<string | null>>;
  setDropdownOpen: Dispatch<SetStateAction<boolean>>;
  setProjectFilter: Dispatch<SetStateAction<string>>;
  setWtFilter: Dispatch<SetStateAction<string>>;
  dropdownRef: RefObject<HTMLDivElement | null>;
  wtDropdownRef: RefObject<HTMLDivElement | null>;
}) {
  const {
    executionEngine,
    connectionId,
    isCodexEngine,
    worktreeState,
    setWorktreeState,
    currentWorktreePath,
    wtNewBranch,
    setWtNewBranch,
    setWtNewOpen,
    wtBusy,
    setWtBusy,
    setWtError,
    setWtConfirmRemove,
    setWtDropdownOpen,
    setWtRefreshKey,
    setSelectedCwd,
    setCustomPathOpen,
    setCustomPathError,
    setDropdownOpen,
    setProjectFilter,
    setWtFilter,
    dropdownRef,
    wtDropdownRef,
  } = options;

  const handleDefaultCwd = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/default-cwd?engine=${executionEngine}${connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`,
        { method: "POST" },
      );
      const data = await res.json() as { cwd?: string; error?: string };
      if (data.cwd) {
        setSelectedCwd(data.cwd);
        setCustomPathOpen(false);
        setCustomPathError(null);
        setDropdownOpen(false);
      }
    } catch {
      // ignore
    }
  }, [executionEngine, connectionId, setSelectedCwd, setCustomPathOpen, setCustomPathError, setDropdownOpen]);

  const handleCreateWorktree = useCallback(async () => {
    const branch = wtNewBranch.trim();
    if (!branch || wtBusy || !worktreeState) return;
    setWtBusy(true);
    setWtError(null);
    try {
      const res = await fetch("/api/worktrees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: worktreeState.projectRoot,
          branch,
          engine: executionEngine,
          ...(connectionId && connectionId !== "legacy" ? { connectionId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({})) as { path?: string; error?: string };
      if (!res.ok || data.error || !data.path) {
        setWtError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setWtNewOpen(false);
      setWtNewBranch("");
      setWtDropdownOpen(false);
      setWorktreeState((prev) => prev ? {
        ...prev,
        forCwd: data.path!,
        currentWorktreePath: data.path!,
        worktrees: [...prev.worktrees, { path: data.path!, branch, isMain: false }],
      } : prev);
      setSelectedCwd(data.path);
      setWtRefreshKey((k) => k + 1);
    } catch (e) {
      setWtError(e instanceof Error ? e.message : String(e));
    } finally {
      setWtBusy(false);
    }
  }, [wtNewBranch, wtBusy, worktreeState, executionEngine, connectionId, setWtBusy, setWtError, setWtNewOpen, setWtNewBranch, setWtDropdownOpen, setWorktreeState, setSelectedCwd, setWtRefreshKey]);

  const handleRemoveWorktree = useCallback(async (path: string, force: boolean) => {
    if (!worktreeState || wtBusy) return;
    if (isCodexEngine) {
      setWtError("Codex 执行端不支持通过网页删除工作树，请在 WSL 终端中管理");
      return;
    }
    setWtBusy(true);
    setWtError(null);
    try {
      const res = await fetch("/api/worktrees", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: worktreeState.projectRoot,
          path,
          force,
          engine: executionEngine,
          ...(connectionId && connectionId !== "legacy" ? { connectionId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string; dirty?: boolean };
      if (!res.ok) {
        if (data.dirty && !force) {
          setWtConfirmRemove(path);
          return;
        }
        setWtError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setWtConfirmRemove(null);
      if (currentWorktreePath === path) setSelectedCwd(worktreeState.projectRoot);
      setWtRefreshKey((k) => k + 1);
    } catch (e) {
      setWtError(e instanceof Error ? e.message : String(e));
    } finally {
      setWtBusy(false);
    }
  }, [worktreeState, wtBusy, isCodexEngine, executionEngine, connectionId, currentWorktreePath, setWtBusy, setWtError, setWtConfirmRemove, setSelectedCwd, setWtRefreshKey]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
        setProjectFilter("");
      }
      if (wtDropdownRef.current && !wtDropdownRef.current.contains(e.target as Node)) {
        setWtDropdownOpen(false);
        setWtNewOpen(false);
        setWtNewBranch("");
        setWtError(null);
        setWtConfirmRemove(null);
        setWtFilter("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [dropdownRef, setDropdownOpen, setProjectFilter, setWtConfirmRemove, setWtDropdownOpen, setWtError, setWtFilter, setWtNewBranch, setWtNewOpen, wtDropdownRef]);

  return {
    handleDefaultCwd,
    handleCreateWorktree,
    handleRemoveWorktree,
  };
}
