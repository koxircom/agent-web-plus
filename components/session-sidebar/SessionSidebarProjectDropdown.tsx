import type { Dispatch, SetStateAction } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getProjectActivity as getEnhancementProjectActivity } from "@/lib/project-status-store";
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
  onFocusComposer?: () => void;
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
    onFocusComposer,
  } = props;

  return (
    <AnimatedDropdown
      open={dropdownOpen}
      style={{
        position: "absolute",
        top: "calc(100% + 6px)",
        left: 0,
        right: 0,
        zIndex: 100,
        background: "var(--ow-menu-bg, var(--bg))",
        border: "1px solid var(--ow-menu-border, var(--border))",
        borderRadius: "var(--ow-radius-menu, 13px)",
        boxShadow: "var(--ow-menu-shadow, 0 12px 32px rgba(0,0,0,0.22))",
        backdropFilter: "blur(16px)",
        overflow: "hidden",
      }}
    >
      <div className="project-dropdown-panel">
        {showProjectFilter && (
          <div className="project-dropdown-filter-wrap">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="project-dropdown-filter-icon" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <line x1="20" y1="20" x2="16.2" y2="16.2" />
            </svg>
            <input
              name="project-filter"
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
              className="project-dropdown-filter-input"
            />
          </div>
        )}
        {isCodexEngine && codexProjectCatalogStatus === "loading" && (
          <div role="status" className="project-dropdown-status">正在加载当前连接登记的项目…</div>
        )}
        {isCodexEngine && codexProjectCatalogStatus === "failed" && (
          <div role="alert" className="project-dropdown-status is-alert">无法读取当前连接登记的项目，请检查执行端连接。</div>
        )}
        {isCodexEngine && codexProjectCatalogStatus === "ready" && recentProjects.length === 0 && (
          <div role="status" className="project-dropdown-status">当前连接没有可显示的登记项目。</div>
        )}
        {hiddenProjectsError && (
          <div role="alert" className="project-dropdown-error-banner">
            <span>{t("sidebar.hiddenProjectsError")}</span>
            {refreshHiddenProjects && (
              <button
                type="button"
                onClick={() => void refreshHiddenProjects()}
                className="project-dropdown-retry-btn"
              >
                {t("sidebar.retryHiddenProjects")}
              </button>
            )}
          </div>
        )}
        <div className="project-dropdown-list">
          {visibleProjects.map((project) => {
            const isSelected = project.key === selectedProject?.key;
            return (
              <div key={project.key} className={`project-dropdown-row${isSelected ? " is-selected" : ""}`}>
                <button
                  type="button"
                  data-pi-native-project-status="true"
                  onClick={() => {
                    setSelectedCwd(project.root);
                    setProjectFilter("");
                    setCustomPathOpen(false);
                    setCustomPathError(null);
                    setDropdownOpen(false);
                    onFocusComposer?.();
                  }}
                  className="project-dropdown-select-btn"
                  title={project.root}
                >
                  {isSelected ? (
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="var(--accent)" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                      <polyline points="2 6.2 4.8 9 10 3" />
                    </svg>
                  ) : (
                    <span style={{ width: 11, flexShrink: 0 }} aria-hidden="true" />
                  )}
                  <PathLabel text={project.name ?? displayCwd(project.root, homeDir)} style={{ flex: 1 }} />
                  {getEnhancementProjectActivity(project.key)
                    ? <ProjectStatusBadges activity={getEnhancementProjectActivity(project.key)!} />
                    : showProjectActivity(projectActivity.get(project.key), t)}
                </button>
                <button
                  type="button"
                  disabled={hiddenBusy}
                  title={t("sidebar.hideProject")}
                  aria-label={`${t("sidebar.hideProject")}: ${project.root}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void changeProjectVisibility({ ...hiddenScope, ...project }, true);
                  }}
                  className="project-dropdown-action-btn"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                </button>
              </div>
            );
          })}
          {hiddenInScope.length > 0 && (
            <div className="project-dropdown-hidden-section">
              <button
                type="button"
                aria-expanded={showHiddenProjects}
                onClick={() => setShowHiddenProjects((open) => !open)}
                className="project-dropdown-hidden-toggle"
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className={`project-dropdown-hidden-chevron${showHiddenProjects ? " is-open" : ""}`}
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
                <span>{t("sidebar.hiddenProjects")} ({hiddenInScope.length})</span>
              </button>
              {showHiddenProjects && hiddenInScope.map((project) => (
                <div key={project.key} className="project-dropdown-hidden-row">
                  <PathLabel
                    text={codexProjectsByKey.get(project.key)?.name ?? displayCwd(project.root, homeDir)}
                    style={{ flex: 1, minWidth: 0, color: "var(--text-dim)" }}
                  />
                  <button
                    type="button"
                    disabled={hiddenBusy}
                    title={t("sidebar.restoreProject")}
                    aria-label={`${t("sidebar.restoreProject")}: ${project.root}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void changeProjectVisibility(project, false);
                    }}
                    className="project-dropdown-action-btn is-restore"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className={`project-dropdown-footer${visibleProjects.length > 0 || hiddenInScope.length > 0 ? " has-divider" : ""}`}>
          {!customPathOpen && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); void handleDefaultCwd().finally(() => onFocusComposer?.()); }}
              className="project-dropdown-footer-btn"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
              </svg>
              <span>{t("sidebar.useDefaultDirectory")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleCustomPathClick();
            }}
            className="project-dropdown-footer-btn"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" style={{ flexShrink: 0 }} aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            <span>{t("sidebar.customPath")}</span>
          </button>
        </div>
      </div>
    </AnimatedDropdown>
  );
}
