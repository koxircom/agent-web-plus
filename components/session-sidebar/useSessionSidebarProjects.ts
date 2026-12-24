import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { filterHiddenProjects, type HiddenProject } from "@/lib/hidden-projects";
import { codexWorkspaceKeyOf, getRecentProjects, type CodexProject, type RecentProject } from "@/lib/project-groups";
import type { SessionInfo } from "@/lib/types";
import type { ProjectSelection, ValidatedProject, WorktreeState } from "./SessionSidebarPrimitives";

export function useSessionSidebarProjects(options: {
  isCodexEngine: boolean;
  isAcpEngine?: boolean;
  localWorkspaceProjects?: readonly RecentProject[];
  codexProjects: readonly CodexProject[];
  codexProjectCatalogStatus: "idle" | "loading" | "ready" | "failed";
  allSessions: SessionInfo[];
  hiddenProjects: HiddenProject[] | null;
  hiddenScope: Pick<HiddenProject, "engine" | "connectionId">;
  selectedSessionId: string | null;
  selectedCwd: string | null;
  selectedCwdProp?: string | null;
  setSelectedCwd: Dispatch<SetStateAction<string | null>>;
  validatedProject: ValidatedProject | null;
  worktreeState: WorktreeState | null;
  onCwdChange?: (cwd: string | null, projectRoot?: string | null, projectKey?: string | null) => void;
}) {
  const {
    isCodexEngine,
    isAcpEngine = false,
    localWorkspaceProjects = [],
    codexProjects,
    codexProjectCatalogStatus,
    allSessions,
    hiddenProjects,
    hiddenScope,
    selectedSessionId,
    selectedCwd,
    selectedCwdProp,
    setSelectedCwd,
    validatedProject,
    worktreeState,
    onCwdChange,
  } = options;

  const registeredCodexProjects = useMemo(() => (
    !isCodexEngine || codexProjectCatalogStatus !== "ready" ? [] : [...codexProjects]
  ), [isCodexEngine, codexProjectCatalogStatus, codexProjects]);

  const codexProjectsByKey = useMemo(
    () => new Map(registeredCodexProjects.map((project) => [project.key, project])),
    [registeredCodexProjects],
  );

  const acpOrPiProjects = useMemo(() => {
    const primary = getRecentProjects(allSessions);
    if (!isAcpEngine || localWorkspaceProjects.length === 0) return primary;
    const seen = new Set(primary.map((project) => project.key));
    const merged = [...primary];
    for (const fallback of localWorkspaceProjects) {
      if (!seen.has(fallback.key)) {
        seen.add(fallback.key);
        merged.push(fallback);
      }
    }
    return merged;
  }, [allSessions, isAcpEngine, localWorkspaceProjects]);

  const recentProjects = useMemo(() => hiddenProjects
    ? filterHiddenProjects(isCodexEngine ? registeredCodexProjects : acpOrPiProjects, hiddenProjects, hiddenScope)
    : [], [isCodexEngine, registeredCodexProjects, acpOrPiProjects, hiddenProjects, hiddenScope]);

  const projectSelection = useCallback((root: string, key: string, name?: string): ProjectSelection => ({
    root,
    key,
    name,
  }), []);

  const projectFor = useCallback((cwd: string | null): ProjectSelection | null => {
    if (!cwd) return null;
    if (isCodexEngine) {
      if (codexProjectCatalogStatus !== "ready") return null;
      const selectedSession = selectedSessionId
        ? allSessions.find((session) => session.id === selectedSessionId && session.cwd === cwd)
        : undefined;
      const sessionForCwd = selectedSession ?? allSessions.find((session) => session.cwd === cwd);
      if (sessionForCwd) {
        const key = codexWorkspaceKeyOf(sessionForCwd);
        const project = key ? codexProjectsByKey.get(key) : undefined;
        return project ? projectSelection(project.root, project.key, project.name) : null;
      }
      if (validatedProject?.cwd === cwd && validatedProject.codexWorkspaceKey) {
        const project = codexProjectsByKey.get(validatedProject.codexWorkspaceKey);
        return project ? projectSelection(project.root, project.key, project.name) : null;
      }
      if (worktreeState && (worktreeState.forCwd === cwd || worktreeState.worktrees.some((w) => w.path === cwd))) {
        const project = worktreeState.codexWorkspaceKey ? codexProjectsByKey.get(worktreeState.codexWorkspaceKey) : undefined;
        return project ? projectSelection(project.root, project.key, project.name) : null;
      }
      const exactProject = registeredCodexProjects.find((project) => project.root === cwd);
      return exactProject ? projectSelection(exactProject.root, exactProject.key, exactProject.name) : null;
    }
    if (validatedProject?.cwd === cwd) return projectSelection(validatedProject.root, validatedProject.key);
    if (worktreeState && (worktreeState.forCwd === cwd || worktreeState.worktrees.some((w) => w.path === cwd))) {
      return projectSelection(worktreeState.projectRoot, worktreeState.projectKey);
    }
    const exact = acpOrPiProjects.find((project) => project.root === cwd);
    return exact ? projectSelection(exact.root, exact.key) : projectSelection(cwd, cwd);
  }, [
    acpOrPiProjects,
    allSessions,
    codexProjectCatalogStatus,
    codexProjectsByKey,
    isCodexEngine,
    projectSelection,
    registeredCodexProjects,
    selectedSessionId,
    validatedProject,
    worktreeState,
  ]);

  const lastNotifiedProjectRef = useRef<{ cwd: string | null; key: string | null } | null>(null);
  useEffect(() => {
    const project = projectFor(selectedCwd);
    const next = { cwd: selectedCwd, key: project?.key ?? null };
    if (lastNotifiedProjectRef.current?.cwd === next.cwd && lastNotifiedProjectRef.current?.key === next.key) return;
    lastNotifiedProjectRef.current = next;
    onCwdChange?.(selectedCwd, project?.root ?? null, project?.key ?? null);
  }, [selectedCwd, onCwdChange, projectFor]);

  const lastSyncedCwdPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedCwdProp && selectedCwdProp !== lastSyncedCwdPropRef.current) {
      lastSyncedCwdPropRef.current = selectedCwdProp;
      const project = projectFor(selectedCwdProp);
      lastNotifiedProjectRef.current = { cwd: selectedCwdProp, key: project?.key ?? null };
      setSelectedCwd(selectedCwdProp);
    } else if (selectedCwdProp === null && lastSyncedCwdPropRef.current !== null) {
      lastSyncedCwdPropRef.current = null;
      lastNotifiedProjectRef.current = { cwd: null, key: null };
      setSelectedCwd(null);
    }
  }, [selectedCwdProp, setSelectedCwd, projectFor]);

  return {
    registeredCodexProjects,
    codexProjectsByKey,
    recentProjects,
    projectFor,
  };
}
