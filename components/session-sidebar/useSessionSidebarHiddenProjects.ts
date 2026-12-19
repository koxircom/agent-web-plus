import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { projectScope, type HiddenProject } from "@/lib/hidden-projects";

export function useSessionSidebarHiddenProjects(options: {
  executionEngine: "pi" | "codex" | "acp";
  connectionId?: string | null;
  dropdownOpen: boolean;
  initialHiddenProjects?: HiddenProject[] | null;
}) {
  const { executionEngine, connectionId, dropdownOpen, initialHiddenProjects = null } = options;
  const [hiddenProjects, setHiddenProjects] = useState<HiddenProject[] | null>(initialHiddenProjects);
  const [hiddenProjectsError, setHiddenProjectsError] = useState(false);
  const [hiddenBusy, setHiddenBusy] = useState(false);
  const [showHiddenProjects, setShowHiddenProjects] = useState(false);
  const hiddenRequestRef = useRef(0);
  const hiddenMutationRef = useRef(false);
  const hiddenScope = useMemo(() => projectScope(executionEngine, connectionId), [executionEngine, connectionId]);

  const refreshHiddenProjects = useCallback(async () => {
    if (hiddenMutationRef.current) return;
    const request = ++hiddenRequestRef.current;
    try {
      const response = await fetch("/api/hidden-projects", { cache: "no-store" });
      if (!response.ok) throw new Error("hidden projects unavailable");
      const data = await response.json();
      if (!Array.isArray(data.projects)) throw new Error("invalid hidden projects");
      if (request === hiddenRequestRef.current) {
        setHiddenProjects(data.projects);
        setHiddenProjectsError(false);
      }
    } catch {
      if (request === hiddenRequestRef.current) {
        setHiddenProjects((current) => current ?? []);
        setHiddenProjectsError(true);
      }
    }
  }, []);

  const skippedInitialHiddenFetchRef = useRef(false);
  useEffect(() => {
    if (!skippedInitialHiddenFetchRef.current && initialHiddenProjects !== null) {
      skippedInitialHiddenFetchRef.current = true;
      return;
    }
    void refreshHiddenProjects();
    return () => { hiddenRequestRef.current++; };
  }, [refreshHiddenProjects, initialHiddenProjects]);

  useEffect(() => {
    if (dropdownOpen) void refreshHiddenProjects();
  }, [dropdownOpen, refreshHiddenProjects]);

  const changeProjectVisibility = useCallback(async (project: HiddenProject, hidden: boolean) => {
    if (hiddenMutationRef.current) return;
    hiddenMutationRef.current = true;
    setHiddenBusy(true);
    const request = ++hiddenRequestRef.current;
    let failed = false;
    try {
      const response = await fetch("/api/hidden-projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, hidden }),
      });
      if (!response.ok) throw new Error("hidden project update failed");
      const data = await response.json();
      if (!Array.isArray(data.projects)) throw new Error("invalid hidden projects");
      if (request === hiddenRequestRef.current) {
        setHiddenProjects(data.projects);
        setHiddenProjectsError(false);
      }
    } catch {
      failed = true;
    } finally {
      hiddenMutationRef.current = false;
      setHiddenBusy(false);
      if (failed) {
        await refreshHiddenProjects();
        setHiddenProjectsError(true);
      }
    }
  }, [refreshHiddenProjects]);

  return {
    hiddenProjects,
    hiddenProjectsError,
    hiddenBusy,
    showHiddenProjects,
    setShowHiddenProjects,
    hiddenScope,
    refreshHiddenProjects,
    changeProjectVisibility,
  };
}
