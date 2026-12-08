import type { Dispatch, SetStateAction } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getEnhancementProjectActivity } from "@/lib/enhancement-sidebar-bridge";
import type { HiddenProject } from "@/lib/hidden-projects";
import type { CodexProject, getProjectActivity } from "@/lib/project-groups";
type ProjectActivity = ReturnType<typeof getProjectActivity> extends Map<string, infer V> ? V : never;
import {
  AnimatedDropdown,
  displayCwd,
  PathLabel,
  ProjectStatusBadges,
  showProjectActivity,
  type ProjectSelection,
} from "./SessionSidebarPrimitives";

export interface SessionSidebarProjectDropdownProps {
  dropdownOpen: boolean;
  showProjectFilter: boolean;
  projectFilter: string;
  setProjectFilter: Dispatch<SetStateAction<string>>;
  setDropdownOpen: Dispatch<SetStateAction<boolean>>;
  isCodexEngine: boolean;
  codexProjectCatalogStatus: "idle" | "loading" | "ready" | "failed";
  recentProjects: Array<{ key: string; root: string; name?: string }>;
  visibleProjects: Array<{ key: string; root: string; name?: string }>;
  selectedProject: ProjectSelection | null;
  homeDir: string;
  setSelectedCwd: Dispatch<SetStateAction<string | null>>;
  setCustomPathOpen: Dispatch<SetStateAction<boolean>>;
  setCustomPathError: Dispatch<SetStateAction<string | null>>;
  projectActivity: Map<string, ProjectActivity>;
  hiddenProjectsError?: boolean;
  refreshHiddenProjects?: () => Promise<void>;
  hiddenBusy: boolean;
  hiddenScope: Pick<HiddenProject, "engine" | "connectionId">;
  changeProjectVisibility: (project: HiddenProject, hidden: boolean) => Promise<void>;
  hiddenInScope: HiddenProject[];
  showHiddenProjects: boolean;
  setShowHiddenProjects: Dispatch<SetStateAction<boolean>>;
  codexProjectsByKey: Map<string, CodexProject>;
  customPathOpen: boolean;
  handleDefaultCwd: () => Promise<void>;
  handleCustomPathClick: () => void;
}

export function SessionSidebarProjectDropdown(props: SessionSidebarProjectDropdownProps) {
  const { t } = useI18n();
  const {
    dropdownOpen,
    showProjectFilter,
    projectFilter,
    setProjectFilter,
    setDropdownOpen,
    isCodexEngine,
    codexProjectCatalogStatus,
    recentProjects,
    visibleProjects,
    selectedProject,
    homeDir,
    setSelectedCwd,
    setCustomPathOpen,
    setCustomPathError,
    projectActivity,
    hiddenProjectsError = false,
    refreshHiddenProjects,
    hiddenBusy,
    hiddenScope,
    changeProjectVisibility,
    hiddenInScope,
    showHiddenProjects,
    setShowHiddenProjects,
    codexProjectsByKey,
    customPathOpen,
    handleDefaultCwd,
    handleCustomPathClick,
  } = props;

  return (
    <AnimatedDropdown
      open={dropdownOpen}
      style={{
        position: "absolute",
        top: "calc(100% + 4px)",
        left: 0,
        right: 0,
        zIndex: 100,
        background: "var(--ow-menu-bg, var(--bg))",
        border: "1px solid var(--ow-menu-border, var(--border))",
        borderRadius: 13,
        boxShadow: "var(--ow-menu-shadow, 0 12px 32px rgba(0,0,0,0.22))",
        backdropFilter: "blur(14px)",
        overflow: "hidden",
      }}
    >
      {showProjectFilter && (
        <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
          <input
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setProjectFilter("");
                setDropdownOpen(false);
              }
            }}
            placeholder={t("sidebar.filterProjects")}
            autoFocus
            style={{
              width: "100%",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              padding: "5px 8px",
              border: "1px solid var(--border)",
              borderRadius: 5,
              outline: "none",
              background: "var(--bg)",
              color: "var(--text)",
              boxSizing: "border-box",
            }}
          />
        </div>
      )}
      {isCodexEngine && codexProjectCatalogStatus === "loading" && (
        <div role="status" style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>正在加载当前连接登记的项目…</div>
      )}
      {isCodexEngine && codexProjectCatalogStatus === "failed" && (
        <div role="alert" style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-muted)" }}>无法读取当前连接登记的项目，请检查执行端连接。</div>
      )}
      {isCodexEngine && codexProjectCatalogStatus === "ready" && recentProjects.length === 0 && (
        <div role="status" style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>当前连接没有可显示的登记项目。</div>
      )}
      {hiddenProjectsError && (
        <div
          role="alert"
          style={{
            padding: "8px 10px",
            fontSize: 11,
            color: "var(--text-muted)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            borderBottom: "1px solid var(--border)",
          }}
        >
          <span>{t("sidebar.hiddenProjectsError")}</span>
          {refreshHiddenProjects && (
            <button
              type="button"
              onClick={() => void refreshHiddenProjects()}
              style={{ border: 0, background: "none", color: "var(--text)", cursor: "pointer", fontSize: 11, padding: 0 }}
            >
              {t("sidebar.retryHiddenProjects")}
            </button>
          )}
        </div>
      )}
      <div style={{ maxHeight: "min(50vh, 380px)", overflowY: "auto" }}>
        {visibleProjects.map((project) => (
          <div key={project.key} style={{ display: "flex", alignItems: "center", borderBottom: "1px solid var(--border)" }}>
            <button
              data-pi-native-project-status="true"
              onClick={() => {
                setSelectedCwd(project.root);
                setProjectFilter("");
                setCustomPathOpen(false);
                setCustomPathError(null);
                setDropdownOpen(false);
              }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 7,
                width: "100%",
                padding: "8px 10px",
                background: "var(--bg)",
                border: "none",
                borderBottom: "none",
                minWidth: 0,
                color: project.key === selectedProject?.key ? "var(--text)" : "var(--text-muted)",
                cursor: "pointer",
                textAlign: "left",
                fontSize: 11,
                fontFamily: "var(--font-mono)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={project.root}
            >
              {project.key === selectedProject?.key && (
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <polyline points="1.5 5 4 7.5 8.5 2.5" />
                </svg>
              )}
              {project.key !== selectedProject?.key && <span style={{ width: 10, flexShrink: 0 }} />}
              <PathLabel text={project.name ?? displayCwd(project.root, homeDir)} style={{ flex: 1 }} />
              {getEnhancementProjectActivity(project.key)
                ? <ProjectStatusBadges activity={getEnhancementProjectActivity(project.key)!} />
                : showProjectActivity(projectActivity.get(project.key), t)}
            </button>
            <button
              type="button"
              disabled={hiddenBusy}
              aria-label={`${t("sidebar.hideProject")}: ${project.root}`}
              onClick={() => void changeProjectVisibility({ ...hiddenScope, ...project }, true)}
              style={{ flexShrink: 0, padding: "8px", border: 0, background: "none", color: "var(--text-muted)", cursor: "pointer" }}
            >
              {t("sidebar.hideProject")}
            </button>
          </div>
        ))}
        {hiddenInScope.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setShowHiddenProjects((open) => !open)}
              style={{ width: "100%", padding: "8px 10px", textAlign: "left", border: 0, background: "none", color: "var(--text-muted)", cursor: "pointer" }}
            >
              {t("sidebar.hiddenProjects")} ({hiddenInScope.length})
            </button>
            {showHiddenProjects && hiddenInScope.map((project) => (
              <div key={project.key} style={{ display: "flex", alignItems: "center", paddingLeft: 10, borderBottom: "1px solid var(--border)" }}>
                <PathLabel text={codexProjectsByKey.get(project.key)?.name ?? displayCwd(project.root, homeDir)} style={{ flex: 1, minWidth: 0, color: "var(--text-muted)" }} />
                <button
                  type="button"
                  disabled={hiddenBusy}
                  aria-label={`${t("sidebar.restoreProject")}: ${project.root}`}
                  onClick={() => void changeProjectVisibility(project, false)}
                  style={{ padding: 8, border: 0, background: "none", color: "var(--text-muted)", cursor: "pointer" }}
                >
                  {t("sidebar.restoreProject")}
                </button>
              </div>
            ))}
          </>
        )}
      </div>

      {!customPathOpen && (
        <button
          onClick={(e) => { e.stopPropagation(); void handleDefaultCwd(); }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 7,
            width: "100%",
            padding: "8px 10px",
            background: "none",
            border: "none",
            borderTop: visibleProjects.length > 0 ? "1px solid var(--border)" : "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            textAlign: "left",
            fontSize: 11,
          }}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
            <path d="M1 3A1 1 0 0 1 2 2H4L5 3.5H8.5a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 1 8V3Z" />
          </svg>
          <span>{t("sidebar.useDefaultDirectory")}</span>
        </button>
      )}

      <button
        onClick={(e) => {
          e.stopPropagation();
          handleCustomPathClick();
        }}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          width: "100%",
          padding: "8px 10px",
          background: "none",
          border: "none",
          color: "var(--text-muted)",
          cursor: "pointer",
          textAlign: "left",
          fontSize: 11,
        }}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" style={{ flexShrink: 0 }}>
          <line x1="5" y1="1" x2="5" y2="9" />
          <line x1="1" y1="5" x2="9" y2="5" />
        </svg>
        <span>{t("sidebar.customPath")}</span>
      </button>
    </AnimatedDropdown>
  );
}
