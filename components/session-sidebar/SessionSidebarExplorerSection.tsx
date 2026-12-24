"use client";

import dynamic from "next/dynamic";
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import { DismissButton } from "../DismissButton";
import type { FileExplorerHandle } from "../FileExplorer";
import { EXPLORER_PANE_MIN_HEIGHT, ToolbarIconButton } from "./SessionSidebarPrimitives";
import { saveExplorerOpen } from "@/lib/file-explorer-state";
import { useI18n } from "@/hooks/useI18n";

const FileExplorer = dynamic(
  () => import("../FileExplorer").then((mod) => mod.FileExplorer),
  { ssr: false },
);

export interface SessionSidebarExplorerSectionProps {
  explorerVisible: boolean;
  selectedCwdProp?: string | null;
  selectedCwd: string | null;
  explorerSectionRef: RefObject<HTMLDivElement | null>;
  explorerOpen: boolean;
  setExplorerOpen: Dispatch<SetStateAction<boolean>>;
  openInFileManager: () => Promise<void>;
  fileManagerUnavailable: boolean;
  isCodexEngine: boolean;
  fileManager: { supported: boolean; reason: string | null; platform: string } | null;
  fileManagerLabel: string;
  fileManagerRevealLabel: string;
  onOpenTerminal?: (cwd: string) => void;
  changesCount: number;
  changesCollapsed: boolean;
  setChangesCollapsed: Dispatch<SetStateAction<boolean>>;
  fileSearchOpen: boolean;
  setFileSearchOpen: Dispatch<SetStateAction<boolean>>;
  fileExplorerRef: RefObject<FileExplorerHandle | null>;
  explorerUploadBusy: boolean;
  onExplorerRefresh?: () => void;
  setExplorerKey: Dispatch<SetStateAction<number>>;
  setExplorerRefreshDone: Dispatch<SetStateAction<boolean>>;
  explorerRefreshTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  explorerRefreshDone: boolean;
  fileManagerErrorMessage: string | null;
  setFileManagerError: Dispatch<SetStateAction<string | null>>;
  explorerScrollRef: RefObject<HTMLDivElement | null>;
  selectedSessionId: string | null;
  executionEngine: "pi" | "codex" | "acp";
  connectionId?: string | null;
  onOpenFile?: (filePath: string, fileName: string, options?: { sourceSessionId?: string | null; modeHint?: "diff" }) => void;
  onFileEntryMoved?: (from: string, to: string) => void;
  onFileEntryDeleted?: (deleted: string) => void;
  revealInFileManager: (targetPath: string) => Promise<string | null>;
  explorerKey: number;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (relativePaths: string[]) => void;
  setExplorerUploadBusy: Dispatch<SetStateAction<boolean>>;
  setChangesCount: Dispatch<SetStateAction<number>>;
}

export function SessionSidebarExplorerSection({
  explorerVisible,
  selectedCwdProp,
  selectedCwd,
  explorerSectionRef,
  explorerOpen,
  setExplorerOpen,
  openInFileManager,
  fileManagerUnavailable,
  isCodexEngine,
  fileManager,
  fileManagerLabel,
  fileManagerRevealLabel,
  onOpenTerminal,
  changesCount,
  changesCollapsed,
  setChangesCollapsed,
  fileSearchOpen,
  setFileSearchOpen,
  fileExplorerRef,
  explorerUploadBusy,
  onExplorerRefresh,
  setExplorerKey,
  setExplorerRefreshDone,
  explorerRefreshTimerRef,
  explorerRefreshDone,
  fileManagerErrorMessage,
  setFileManagerError,
  explorerScrollRef,
  selectedSessionId,
  executionEngine,
  connectionId,
  onOpenFile,
  onFileEntryMoved,
  onFileEntryDeleted,
  revealInFileManager,
  explorerKey,
  onAtMention,
  onAtMentions,
  setExplorerUploadBusy,
  setChangesCount,
}: SessionSidebarExplorerSectionProps) {
  const { t } = useI18n();
  return (
    <>
      {/* File Explorer section */}
      {explorerVisible && (selectedCwdProp || selectedCwd) && (
        <div
          ref={explorerSectionRef}
          style={{
            borderTop: "1px solid var(--border)",
            display: "flex",
            flexDirection: "column",
            flex: explorerOpen ? "1 1 0" : "0 0 auto",
            minHeight: explorerOpen ? EXPLORER_PANE_MIN_HEIGHT : 0,
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
            <button
              onClick={() => setExplorerOpen((open) => {
                const next = !open;
                saveExplorerOpen(next);
                return next;
              })}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                flex: 1,
                padding: "6px 10px",
                background: "none",
                border: "none",
                color: "var(--text-muted)",
                cursor: "pointer",
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: "0.05em",
                textTransform: "uppercase",
                textAlign: "left",
              }}
            >
              <svg
                width="9" height="9" viewBox="0 0 10 10" fill="none"
                stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
                style={{ transform: explorerOpen ? "rotate(90deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}
              >
                <polyline points="3 2 7 5 3 8" />
              </svg>
              {t("files.explorer")}
            </button>
            <ToolbarIconButton
              onClick={() => { void openInFileManager(); }}
              disabled={fileManagerUnavailable || isCodexEngine}
              title={isCodexEngine ? t("sidebar.openInExplorerRemoteOnly") : fileManagerUnavailable
                ? t(fileManager?.reason === "remote" ? "sidebar.openInExplorerRemoteOnly" : "sidebar.openInExplorerUnsupported")
                : fileManagerLabel}
              color="var(--text-dim)"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 8a2 2 0 0 1 2-2h3.4l1.9 1.9H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
              </svg>
            </ToolbarIconButton>
            {onOpenTerminal && (
              <ToolbarIconButton
                onClick={() => onOpenTerminal(selectedCwd ?? selectedCwdProp!)}
                title={t("terminal.open")}
                color="var(--text-dim)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && changesCount > 0 && (
              <ToolbarIconButton
                onClick={() => setChangesCollapsed((v) => !v)}
                title={t("sidebar.changedFiles", { count: changesCount })}
                ariaPressed={!changesCollapsed}
                color={changesCollapsed ? "var(--text-dim)" : "var(--accent)"}
                background={changesCollapsed ? "none" : "var(--bg-selected)"}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M3 12h6" />
                  <path d="M15 12h6" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && (
              <ToolbarIconButton
                onClick={() => {
                  setFileSearchOpen((open) => !open);
                }}
                title={t("sidebar.searchFiles")}
                ariaPressed={fileSearchOpen}
                color={fileSearchOpen ? "var(--accent)" : "var(--text-dim)"}
                background={fileSearchOpen ? "var(--bg-selected)" : "none"}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && !isCodexEngine && (
              <ToolbarIconButton
                onClick={() => fileExplorerRef.current?.createFolder()}
                title={t("files.newFolder")}
                color="var(--text-dim)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 10v6" /><path d="M9 13h6" />
                  <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && (
              <ToolbarIconButton
                onClick={() => fileExplorerRef.current?.openUploadPicker()}
                disabled={explorerUploadBusy}
                title={t("sidebar.uploadFilesTitle")}
                color="var(--text-dim)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <path d="m17 8-5-5-5 5" />
                  <path d="M12 3v12" />
                </svg>
              </ToolbarIconButton>
            )}
            <ToolbarIconButton
              onClick={() => {
                if (onExplorerRefresh) onExplorerRefresh();
                else setExplorerKey((k) => k + 1);
                setExplorerRefreshDone(true);
                if (explorerRefreshTimerRef.current) clearTimeout(explorerRefreshTimerRef.current);
                explorerRefreshTimerRef.current = setTimeout(() => setExplorerRefreshDone(false), 2000);
              }}
              title={t("sidebar.refreshExplorer")}
              skipHover={explorerRefreshDone}
              color={explorerRefreshDone ? "#4ade80" : "var(--text-dim)"}
              background={explorerRefreshDone ? "rgba(74,222,128,0.18)" : "none"}
              marginRight={6}
            >
              {explorerRefreshDone ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
              )}
            </ToolbarIconButton>
          </div>
          {fileManagerErrorMessage && (
            <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 6, padding: "0 10px 6px", fontSize: 10, lineHeight: 1.35, color: "#f87171" }}>
              <span style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{fileManagerErrorMessage}</span>
              <DismissButton onClick={() => setFileManagerError(null)} title={t("files.dismissError")} />
            </div>
          )}
          {explorerOpen && (
            <div ref={explorerScrollRef} className="scrollbar-subtle" style={{ flex: 1, overflowY: "auto", overflowX: "hidden" }}>
              <FileExplorer
                ref={fileExplorerRef}
                cwd={selectedCwd ?? selectedCwdProp!}
                sessionId={selectedSessionId}
                executionEngine={executionEngine}
                connectionId={connectionId}
                onOpenFile={onOpenFile ?? (() => {})}
                onEntryMoved={onFileEntryMoved}
                onEntryDeleted={onFileEntryDeleted}
                fileManager={!fileManagerUnavailable && !isCodexEngine ? { label: fileManagerRevealLabel, reveal: revealInFileManager } : undefined}
                refreshKey={explorerKey}
                onAtMention={onAtMention}
                onAtMentions={onAtMentions}
                onUploadBusyChange={setExplorerUploadBusy}
                changesCollapsed={changesCollapsed}
                onChangesCountChange={setChangesCount}
                fileSearchOpen={fileSearchOpen}
                onFileSearchOpenChange={setFileSearchOpen}
              />
            </div>
          )}
        </div>
      )}
    </>
  );
}
