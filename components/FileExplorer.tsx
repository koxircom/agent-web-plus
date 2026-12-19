"use client";

import { createContext, forwardRef, useContext, useState, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { getFileIcon, FolderIcon } from "./FileIcons";
import { GitDeliveryPanel } from "./GitDeliveryPanel";
import { DownloadIcon, FolderOpenIcon, FolderPlusIcon, MoreIcon, PencilIcon, TrashIcon } from "./SidebarIcons";
import { SidebarMenu, SidebarMenuQuestion, type SidebarMenuAnchor, type SidebarMenuItem } from "./SidebarMenu";
import { SidebarToast, type SidebarToastData } from "./SidebarToast";
import { errorMessage } from "@/lib/errors";
import { buildAtMentionText } from "@/lib/file-fuzzy";
import { createFolder, deleteFileEntry, FILE_ENTRY_DRAG_MIME, fileEntryDragData, moveFileEntry } from "@/lib/file-manage-client";
import { useIsMobile } from "@/hooks/useIsMobile";
import { getCachedWebUserCapabilities } from "@/lib/web-user-client";
import {
  encodeFilePathForApi,
  getFileDirectory,
  getFileName,
  getRelativeFilePath,
  joinFilePath,
  normalizeFilePathSlashes,
} from "@/lib/file-paths";
import type { GitFileStatus, GitFileStatusKind, GitStatusResponse } from "@/lib/git-types";
import type { FileIndexEntry } from "@/lib/file-fuzzy";
import { buildSearchTree, type SearchTreeNode } from "@/lib/search-tree";
import { useI18n } from "@/hooks/useI18n";
type Translate = ReturnType<typeof useI18n>["t"];

interface FileEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
}

interface FileNode {
  name: string;
  fullPath: string;
  isDir: boolean;
  size: number;
  children?: FileNode[];
  loaded?: boolean;
}

interface Props {
  cwd: string;
  sessionId?: string | null;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  refreshKey?: number;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (relativePaths: string[]) => void;
  onUploadBusyChange?: (busy: boolean) => void;
  changesCollapsed: boolean;
  onChangesCountChange?: (count: number) => void;
  fileSearchOpen?: boolean;
  onFileSearchOpenChange?: (open: boolean) => void;
  onReviewAllChanges?: (prompt: string) => void;
  onGitChanged?: () => void;
  fileManager?: { label: string; reveal: (targetPath: string) => Promise<string | null> };
  onEntryMoved?: (from: string, to: string) => void;
  onEntryDeleted?: (deleted: string) => void;
}

export interface FileExplorerHandle {
  openUploadPicker: () => void;
  createFolder: () => void;
}

interface FileManageApi {
  menuPath: string | null;
  openMenu: (node: FileNode, anchor: SidebarMenuAnchor, opener: HTMLElement | null) => void;
  mobile: boolean;
  renamingPath: string | null;
  creatingIn: string | null;
  startRename: (targetPath: string) => void;
  startCreateFolder: (directory: string) => void;
  cancelEdit: () => void;
  submitRename: (node: FileNode, name: string) => void;
  submitCreateFolder: (directory: string, name: string) => void;
  draggingPath: string | null;
  startDrag: (targetPath: string) => void;
  endDrag: () => void;
  canDropInto: (directory: string) => boolean;
  moveInto: (directory: string) => void;
}

const FileManageContext = createContext<FileManageApi | null>(null);
const DRAG_EXPAND_DELAY_MS = 600;

function elementAnchor(element: HTMLElement): SidebarMenuAnchor {
  const rect = element.getBoundingClientRect();
  return { kind: "rect", rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }, align: "end" };
}

function isSameOrInside(target: string, ancestor: string): boolean {
  const a = normalizeFilePathSlashes(target);
  const b = normalizeFilePathSlashes(ancestor).replace(/\/$/, "");
  return a === b || a.startsWith(`${b}/`);
}

function InlineNameInput({
  initial,
  isDir,
  onSubmit,
  onCancel,
}: {
  initial: string;
  isDir: boolean;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    const dot = isDir ? -1 : initial.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial, isDir]);
  const finish = (submit: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const name = inputRef.current?.value.trim() ?? "";
    if (submit && name && name !== initial) onSubmit(name);
    else onCancel();
  };
  return (
    <input
      ref={inputRef}
      defaultValue={initial}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") { event.preventDefault(); finish(true); }
        if (event.key === "Escape") { event.preventDefault(); finish(false); }
      }}
      onBlur={() => finish(true)}
      spellCheck={false}
      className="file-tree-rename"
    />
  );
}

function NewFolderRow({ directory, depth }: { directory: string; depth: number }) {
  const manage = useContext(FileManageContext);
  if (!manage || manage.creatingIn !== directory) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, paddingLeft: 8 + depth * 14, paddingRight: 8, height: "var(--row-height-compact)" }}>
      <span style={{ width: 10, flexShrink: 0 }} />
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}><FolderIcon size={14} open={false} /></span>
      <InlineNameInput
        initial=""
        isDir
        onSubmit={(name) => manage.submitCreateFolder(directory, name)}
        onCancel={manage.cancelEdit}
      />
    </div>
  );
}

type UploadPhase = "idle" | "checking" | "uploading";
type UploadConflictStrategy = "error" | "overwrite" | "skip";

interface UploadError {
  name: string;
  error: string;
}

interface UploadResponse {
  uploaded?: string[];
  skipped?: string[];
  errors?: UploadError[];
  conflicts?: string[];
  nonReplaceable?: string[];
  error?: string;
}

interface UploadSummary {
  uploaded: string[];
  skipped: string[];
  errors: UploadError[];
}

interface PendingConflict {
  files: File[];
  conflicts: string[];
  nonReplaceable: string[];
}

async function fetchEntries(dirPath: string, sessionId?: string | null, executionEngine?: "pi" | "codex" | "acp", connectionId?: string | null): Promise<FileNode[]> {
  const encoded = encodeFilePathForApi(dirPath);
  const params = new URLSearchParams({ type: "list" });
  if (sessionId) params.set("sessionId", sessionId);
  if (executionEngine) params.set("engine", executionEngine);
  if (connectionId && connectionId !== "legacy") params.set("connectionId", connectionId);
  const res = await fetch(`/api/files/${encoded}?${params.toString()}`);
  if (!res.ok) {
    let message = `Failed to load files (HTTP ${res.status})`;
    try {
      const data = await res.json() as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new Error(message);
  }
  const data = await res.json() as { entries?: FileEntry[] };
  return (data.entries ?? []).map((e) => ({
    name: e.name,
    fullPath: joinFilePath(dirPath, e.name),
    isDir: e.isDir,
    size: e.size,
    children: e.isDir ? [] : undefined,
    loaded: !e.isDir,
  }));
}

async function fetchGitStatus(cwd: string, sessionId?: string | null, executionEngine?: "pi" | "codex" | "acp", connectionId?: string | null): Promise<GitStatusResponse> {
  const caps = getCachedWebUserCapabilities();
  if (caps.loaded && !caps.permissions.allowGit) {
    return {
      isGitRepository: false,
      repositoryRoot: null,
      files: [],
      additions: 0,
      deletions: 0,
    };
  }
  const params = new URLSearchParams({ cwd });
  if (sessionId) params.set("sessionId", sessionId);
  if (executionEngine) params.set("engine", executionEngine);
  if (connectionId && connectionId !== "legacy") params.set("connectionId", connectionId);
  const res = await fetch(`/api/git/status?${params.toString()}`);
  if (!res.ok) throw new Error(`Failed to load Git status (HTTP ${res.status})`);
  return res.json() as Promise<GitStatusResponse>;
}

const GIT_STATUS_KEYS: Record<GitFileStatusKind, string> = {
  modified: "files.modified",
  added: "files.added",
  deleted: "files.deleted",
  renamed: "files.renamed",
  untracked: "files.untracked",
  conflict: "files.conflict",
};

const GIT_STATUS_COLORS: Record<GitFileStatusKind, string> = {
  modified: "#d6a84b",
  added: "#4ade80",
  deleted: "#f87171",
  renamed: "var(--accent)",
  untracked: "#4ade80",
  conflict: "#f87171",
};

function GitStatusBadge({ status, t }: { status: GitFileStatus; t: Translate }) {
  return (
    <span
      title={t(GIT_STATUS_KEYS[status.status])}
      aria-label={t(GIT_STATUS_KEYS[status.status])}
      style={{
        width: 14,
        height: 14,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: GIT_STATUS_COLORS[status.status],
        fontFamily: "var(--font-mono)",
        fontSize: 11,
        fontWeight: 600,
      }}
    >
      {status.code}
    </span>
  );
}

function uploadFiles(
  targetDirectory: string,
  files: File[],
  strategy: UploadConflictStrategy,
  onProgress: (progress: number) => void,
  sessionId?: string | null,
  executionEngine?: "pi" | "codex" | "acp",
  connectionId?: string | null,
): Promise<{ status: number; data: UploadResponse }> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    files.forEach((file) => formData.append("files", file, file.name));

    const xhr = new XMLHttpRequest();
    const params = new URLSearchParams({ type: "upload", conflict: strategy });
    if (sessionId) params.set("sessionId", sessionId);
    if (executionEngine) params.set("engine", executionEngine);
    if (connectionId && connectionId !== "legacy") params.set("connectionId", connectionId);
    xhr.open("POST", `/api/files/${encodeFilePathForApi(targetDirectory)}?${params.toString()}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onerror = () => reject(new Error("Network error while uploading files"));
    xhr.onabort = () => reject(new Error("Upload cancelled"));
    xhr.onload = () => {
      let data: UploadResponse = {};
      try {
        data = JSON.parse(xhr.responseText) as UploadResponse;
      } catch {
        if (xhr.responseText) data.error = xhr.responseText;
      }
      resolve({ status: xhr.status, data });
    };
    xhr.send(formData);
  });
}

function MentionIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </svg>
  );
}

function DismissButton({ onClick, title }: { onClick: () => void; title: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      style={{ width: 24, height: 24, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, border: "none", borderRadius: 4, background: "none", color: "var(--text-dim)", cursor: "pointer" }}
      onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text-muted)"; event.currentTarget.style.background = "var(--bg-hover)"; }}
      onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; event.currentTarget.style.background = "none"; }}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
        <path d="m6 6 12 12" />
        <path d="m18 6-12 12" />
      </svg>
    </button>
  );
}

function TreeNode({
  node,
  depth,
  cwd,
  sessionId,
  executionEngine,
  connectionId,
  onOpenFile,
  onAtMention,
  expandedPaths,
  onToggleExpanded,
  refreshToken,
  highlightedPaths,
  gitStatusByPath,
  changedDirectoryPaths,
  dropTargetPath,
  onDropTargetChange,
  t,
}: {
  node: FileNode;
  depth: number;
  cwd: string;
  sessionId?: string | null;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  expandedPaths: Set<string>;
  onToggleExpanded: (fullPath: string, open: boolean) => void;
  refreshToken?: string;
  highlightedPaths: Set<string>;
  gitStatusByPath: Map<string, GitFileStatus>;
  changedDirectoryPaths: Set<string>;
  dropTargetPath?: string | null;
  onDropTargetChange?: (path: string | null) => void;
  t: Translate;
}) {
  const manage = useContext(FileManageContext);
  const renaming = manage?.renamingPath === node.fullPath;
  const open = expandedPaths.has(node.fullPath);
  const isDropTarget = node.isDir && dropTargetPath === node.fullPath;
  const highlighted = highlightedPaths.has(node.fullPath);
  const normalizedPath = normalizeFilePathSlashes(node.fullPath);
  const gitStatus = gitStatusByPath.get(normalizedPath);
  const containsGitChanges = node.isDir && (
    gitStatus !== undefined || changedDirectoryPaths.has(normalizedPath)
  );
  const downloadExtra = new URLSearchParams();
  if (sessionId) downloadExtra.set("sessionId", sessionId);
  if (executionEngine) downloadExtra.set("engine", executionEngine);
  if (connectionId && connectionId !== "legacy") downloadExtra.set("connectionId", connectionId);
  const downloadExtraStr = downloadExtra.toString();
  const downloadHref = `/api/files/${encodeFilePathForApi(node.fullPath)}?type=download${downloadExtraStr ? `&${downloadExtraStr}` : ""}`;
  const [children, setChildren] = useState<FileNode[]>(node.children ?? []);
  const [loaded, setLoaded] = useState(node.loaded ?? false);
  const [loading, setLoading] = useState(false);
  const [hovered, setHovered] = useState(false);
  const activeRequestRef = useRef(0);

  const loadChildren = useCallback(async (force = false) => {
    if (loaded && !force) return;
    const requestId = ++activeRequestRef.current;
    setLoading(true);
    try {
      const entries = await fetchEntries(node.fullPath, sessionId, executionEngine, connectionId);
      if (activeRequestRef.current === requestId) {
        setChildren(entries);
        setLoaded(true);
      }
    } catch {
      // ignore
    } finally {
      if (activeRequestRef.current === requestId) {
        setLoading(false);
      }
    }
  }, [executionEngine, connectionId, loaded, node.fullPath, sessionId]);

  useEffect(() => {
    return () => {
      activeRequestRef.current++;
    };
  }, []);

  // Re-fetch children when the tree refreshes and the directory is open.
  useEffect(() => {
    if (refreshToken !== undefined && open && loaded) {
      loadChildren(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const handleClick = useCallback(() => {
    if (node.isDir) {
      const next = !open;
      onToggleExpanded(node.fullPath, next);
      if (next && !loaded) loadChildren();
    } else {
      onOpenFile(node.fullPath, node.name, { sourceSessionId: sessionId, executionEngine, connectionId, cwd });
    }
  }, [cwd, executionEngine, connectionId, node.isDir, node.fullPath, node.name, loaded, open, loadChildren, onOpenFile, onToggleExpanded, sessionId]);

  const dragging = manage?.draggingPath != null;
  useEffect(() => {
    if (!isDropTarget || !dragging || open) return;
    const timer = setTimeout(() => onToggleExpanded(node.fullPath, true), DRAG_EXPAND_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isDropTarget, dragging, open, node.fullPath, onToggleExpanded]);

  const moveTargetDirectory = node.isDir ? node.fullPath : getFileDirectory(node.fullPath);

  return (
    <div>
      <div
        className={`file-tree-row${manage?.menuPath === node.fullPath ? " is-menu-open" : ""}`}
        onClick={handleClick}
        data-file-open={node.isDir ? undefined : "true"}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onContextMenu={manage && !renaming ? (event) => {
          event.preventDefault();
          event.stopPropagation();
          const row = event.currentTarget;
          const anchor: SidebarMenuAnchor = event.clientX === 0 && event.clientY === 0
            ? elementAnchor(row)
            : { kind: "point", x: event.clientX, y: event.clientY };
          manage.openMenu(node, anchor, null);
        } : undefined}
        draggable={Boolean(manage) && !renaming}
        onDragStart={manage ? (event) => {
          const mention = buildAtMentionText(getRelativeFilePath(node.fullPath, cwd), node.isDir);
          event.dataTransfer.setData(FILE_ENTRY_DRAG_MIME, fileEntryDragData(node.fullPath, mention));
          event.dataTransfer.setData("text/plain", mention);
          event.dataTransfer.effectAllowed = "copyMove";
          manage.startDrag(node.fullPath);
        } : undefined}
        onDragEnd={manage ? () => manage.endDrag() : undefined}
        onDragOver={(event) => {
          if (manage?.draggingPath && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
            event.stopPropagation();
            if (!manage.canDropInto(moveTargetDirectory)) {
              event.dataTransfer.dropEffect = "none";
              onDropTargetChange?.(null);
              return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            onDropTargetChange?.(moveTargetDirectory);
            return;
          }
        }}
        onDrop={(event) => {
          if (manage?.draggingPath && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
            event.preventDefault();
            event.stopPropagation();
            onDropTargetChange?.(null);
            if (manage.canDropInto(moveTargetDirectory)) manage.moveInto(moveTargetDirectory);
            else manage.endDrag();
          }
        }}
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          gap: 4,
          paddingLeft: 8 + depth * 14,
          paddingRight: 8,
          height: "var(--row-height-compact)",
          cursor: "pointer",
          opacity: manage?.draggingPath === node.fullPath ? 0.5 : 1,
          background: isDropTarget
            ? "color-mix(in srgb, var(--accent) 16%, transparent)"
            : hovered ? "var(--bg-hover)" : "transparent",
          outline: isDropTarget ? "1px dashed var(--accent)" : "none",
          outlineOffset: -1,
          borderRadius: 4,
          userSelect: "none",
        }}
      >
        {node.isDir && (
          <svg
            width="10" height="10" viewBox="0 0 10 10" fill="none"
            stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
            style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
          >
            <polyline points="3 2 7 5 3 8" />
          </svg>
        )}
        {!node.isDir && <span style={{ width: 10, flexShrink: 0 }} />}
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
          {node.isDir ? <FolderIcon size={14} open={open} /> : getFileIcon(node.name, 14)}
        </span>
        {renaming && manage ? (
          <InlineNameInput
            initial={node.name}
            isDir={node.isDir}
            onSubmit={(name) => manage.submitRename(node, name)}
            onCancel={manage.cancelEdit}
          />
        ) : (
        <span
          style={{
            fontSize: 12,
            color: "var(--text)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: 1,
          }}
          title={node.fullPath}
        >
          {node.name}
        </span>
        )}
        {highlighted && (
          <span
            title={t("files.newlyUploaded")}
            aria-label={t("files.newlyUploaded")}
            style={{ width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--accent)" }} />
          </span>
        )}
        {!hovered && !node.isDir && gitStatus && (
          <GitStatusBadge status={gitStatus} t={t} />
        )}
        {!hovered && containsGitChanges && (
          <span
            title={t("files.containsChangedFiles")}
            aria-label={t("files.containsChangedFiles")}
            style={{
              width: 14,
              height: 14,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#d6a84b" }} />
          </span>
        )}
        {loading && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
          </svg>
        )}
        {!renaming && (onAtMention || manage || !node.isDir) && (
          <span className="file-tree-actions" style={{ marginLeft: "auto" }}>
            {onAtMention && !manage?.mobile && (
              <button
                type="button"
                className="file-tree-action file-tree-quick-action"
                onClick={(e) => {
                  e.stopPropagation();
                  onAtMention(getRelativeFilePath(node.fullPath, cwd), node.isDir);
                }}
                title={t("files.insertPath")}
                aria-label={t("files.insertPath")}
              >
                <MentionIcon size={13} />
              </button>
            )}
            {!manage && !node.isDir && (
              <a
                href={downloadHref}
                download
                onClick={(e) => e.stopPropagation()}
                title={t("files.download")}
                className="file-tree-action"
                style={{ textDecoration: "none" }}
              >
                <DownloadIcon size={13} />
              </a>
            )}
            {manage && (
              <button
                type="button"
                className={`file-tree-action file-tree-more-action${manage.menuPath === node.fullPath ? " is-active" : ""}`}
                aria-haspopup="menu"
                aria-expanded={manage.menuPath === node.fullPath}
                onClick={(e) => {
                  e.stopPropagation();
                  manage.openMenu(node, elementAnchor(e.currentTarget), e.currentTarget);
                }}
                title={t("files.more")}
                aria-label={t("files.more")}
              >
                <MoreIcon size={14} />
              </button>
            )}
          </span>
        )}
      </div>
      {node.isDir && open && (
        <div>
          <NewFolderRow directory={node.fullPath} depth={depth + 1} />
          {children.map((child) => (
            <TreeNode
              key={`${executionEngine ?? "pi"}:${sessionId ?? ""}:${cwd}:${child.fullPath}`}
              node={child}
              depth={depth + 1}
              cwd={cwd}
              sessionId={sessionId}
              executionEngine={executionEngine}
              connectionId={connectionId}
              onOpenFile={onOpenFile}
              onAtMention={onAtMention}
              expandedPaths={expandedPaths}
              onToggleExpanded={onToggleExpanded}
              refreshToken={refreshToken}
              highlightedPaths={highlightedPaths}
              gitStatusByPath={gitStatusByPath}
              changedDirectoryPaths={changedDirectoryPaths}
              dropTargetPath={dropTargetPath}
              onDropTargetChange={onDropTargetChange}
              t={t}
            />
          ))}
          {children.length === 0 && loaded && (
            <div style={{ paddingLeft: 8 + (depth + 1) * 14, fontSize: 11, color: "var(--text-dim)", height: 22, display: "flex", alignItems: "center" }}>
              empty
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type OpenFileOptions = {
  sourceSessionId?: string | null;
  modeHint?: "diff";
  page?: number;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  cwd?: string;
};

type OpenFileHandler = (filePath: string, fileName: string, options?: OpenFileOptions) => void;

export function buildReviewAllChangesPrompt(
  files: readonly GitFileStatus[],
  cwd: string,
  stats: { additions: number; deletions: number },
): string {
  const fileLines = files.map((file, idx) => {
    const rel = getRelativeFilePath(file.filePath, cwd);
    const stagedFlag = file.indexStatus !== " " && file.indexStatus !== "?" ? "已暂存" : "未暂存";
    return `${idx + 1}. \`${rel}\` [${file.code} / ${stagedFlag}]`;
  });
  return [
    `请全面审阅当前工作区的 Git 变更（共 ${files.length} 个文件，+${stats.additions} / -${stats.deletions}）：`,
    ...fileLines,
    "",
    "请重点检查：",
    "1. 逻辑正确性与边界条件",
    "2. 潜在安全风险与权限边界",
    "3. 错误处理与代码可维护性",
  ].join("\n");
}

function ChangeRow({
  status,
  cwd,
  sessionId,
  executionEngine,
  connectionId,
  onOpenFile,
  onAtMention,
  canMutateGit,
  onGitActionComplete,
  onGitActionError,
  t,
}: {
  status: GitFileStatus;
  cwd: string;
  sessionId?: string | null;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  onOpenFile: OpenFileHandler;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  canMutateGit: boolean;
  onGitActionComplete: () => void;
  onGitActionError: (message: string | null) => void;
  t: Translate;
}) {
  const [hovered, setHovered] = useState(false);
  const [busyAction, setBusyAction] = useState<"stage" | "unstage" | "discard" | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!confirmDiscard || busyAction === "discard") return;
    const timer = window.setTimeout(() => setConfirmDiscard(false), 4500);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && actionsRef.current?.contains(target)) return;
      setConfirmDiscard(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      setConfirmDiscard(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [confirmDiscard, busyAction]);
  const isFullyStaged = status.indexStatus !== " " && status.indexStatus !== "?" && status.worktreeStatus === " ";
  const runFileAction = useCallback(async (action: "stage" | "unstage" | "discard") => {
    if (busyAction) return;
    setBusyAction(action);
    onGitActionError(null);
    try {
      const res = await fetch("/api/git/file-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, path: status.filePath, action }),
      });
      let payload: { error?: string } | null = null;
      try {
        payload = await res.json() as { error?: string };
      } catch {
        payload = null;
      }
      if (!res.ok) {
        throw new Error(payload?.error || `操作失败 (HTTP ${res.status})`);
      }
      setConfirmDiscard(false);
      onGitActionComplete();
    } catch (err) {
      onGitActionError(err instanceof Error ? err.message : "Git 文件操作失败");
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, cwd, onGitActionComplete, onGitActionError, status.filePath]);
  const name = getFileName(status.filePath);
  const rel = getRelativeFilePath(status.filePath, cwd);
  // Split the path so the directory part ellipsizes while the file name stays fully visible
  const lastSlash = rel.lastIndexOf("/");
  const dirPart = lastSlash >= 0 ? rel.slice(0, lastSlash + 1) : "";
  const baseName = lastSlash >= 0 ? rel.slice(lastSlash + 1) : rel;
  return (
    <div
      onClick={() => onOpenFile(status.filePath, name, { modeHint: "diff", sourceSessionId: sessionId, executionEngine, connectionId, cwd })}
      data-file-open="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={status.filePath}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        paddingLeft: 10,
        paddingRight: 8,
        height: 24,
        cursor: "pointer",
        background: hovered ? "var(--bg-hover)" : "transparent",
        borderRadius: 4,
        userSelect: "none",
        position: "relative",
      }}
    >
      <GitStatusBadge status={status} t={t} />
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.85 }}>
        {getFileIcon(name, 13)}
      </span>
      <span
        title={status.filePath}
        style={{
          fontSize: 12,
          color: "var(--text)",
          display: "flex",
          alignItems: "center",
          minWidth: 0,
          flex: 1,
        }}
      >
        {dirPart && (
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: "0 1 auto",
              minWidth: 0,
              color: "var(--text-dim)",
            }}
          >
            {dirPart}
          </span>
        )}
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flexShrink: 0,
            maxWidth: "100%",
          }}
        >
          {baseName}
        </span>
      </span>
      <div
        ref={actionsRef}
        onClick={(e) => e.stopPropagation()}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 3,
          flexShrink: 0,
        }}
      >
        {onAtMention && hovered && !confirmDiscard && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAtMention(rel, false);
            }}
            title={t("files.insertPath")}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 3,
              padding: "0 5px",
              height: 18,
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--accent)",
              cursor: "pointer",
              fontSize: 10,
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            <MentionIcon />
          </button>
        )}
        {canMutateGit && (confirmDiscard ? (
          <>
            <button
              type="button"
              data-git-file-discard-confirm="true"
              disabled={busyAction !== null}
              onClick={() => { void runFileAction("discard"); }}
              title="确认放弃该文件的本地更改"
              style={{
                padding: "0 5px",
                height: 18,
                borderRadius: 4,
                border: "1px solid rgba(248, 113, 113, 0.55)",
                background: "rgba(248, 113, 113, 0.16)",
                color: "#f87171",
                fontSize: 10,
                fontWeight: 600,
                cursor: busyAction ? "wait" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {busyAction === "discard" ? "处理中" : "确认放弃"}
            </button>
            <button
              type="button"
              data-git-file-discard-cancel="true"
              disabled={busyAction !== null}
              onClick={() => setConfirmDiscard(false)}
              style={{
                padding: "0 5px",
                height: 18,
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text-muted)",
                fontSize: 10,
                cursor: busyAction ? "not-allowed" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              取消
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              {...(isFullyStaged ? { "data-git-file-unstage": "true" } : { "data-git-file-stage": "true" })}
              disabled={busyAction !== null}
              onClick={() => { void runFileAction(isFullyStaged ? "unstage" : "stage"); }}
              title={isFullyStaged ? "取消暂存此文件" : "暂存此文件"}
              style={{
                padding: "0 5px",
                height: 18,
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: isFullyStaged ? "var(--text-muted)" : "var(--text)",
                fontSize: 10,
                cursor: busyAction ? "wait" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {busyAction === "stage" || busyAction === "unstage"
                ? "..."
                : isFullyStaged
                  ? "取消暂存"
                  : "暂存"}
            </button>
            <button
              type="button"
              data-git-file-discard="true"
              disabled={busyAction !== null}
              onClick={() => setConfirmDiscard(true)}
              title="放弃此文件更改"
              style={{
                padding: "0 5px",
                height: 18,
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "#f87171",
                fontSize: 10,
                cursor: busyAction ? "wait" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              放弃
            </button>
          </>
        ))}
      </div>
    </div>
  );
}

export const FileExplorer = forwardRef<FileExplorerHandle, Props>(function FileExplorer({
  cwd,
  sessionId,
  executionEngine,
  connectionId,
  onOpenFile,
  refreshKey,
  onAtMention,
  onAtMentions,
  onUploadBusyChange,
  changesCollapsed,
  onChangesCountChange,
  fileSearchOpen = false,
  onFileSearchOpenChange,
  onReviewAllChanges,
  onGitChanged,
  fileManager,
  onEntryMoved,
  onEntryDeleted,
}, ref) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  const canManageFiles = executionEngine !== "codex";
  const [roots, setRoots] = useState<FileNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [treeRefreshKey, setTreeRefreshKey] = useState(0);
  const [highlightedPaths, setHighlightedPaths] = useState<Set<string>>(new Set());
  const [gitFiles, setGitFiles] = useState<GitFileStatus[]>([]);
  const [isGitRepo, setIsGitRepo] = useState(false);
  const [gitLineStats, setGitLineStats] = useState({ additions: 0, deletions: 0 });
  const [gitActionError, setGitActionError] = useState<string | null>(null);
  const [uploadPhase, setUploadPhase] = useState<UploadPhase>("idle");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSummary, setUploadSummary] = useState<UploadSummary | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);
  const [menu, setMenu] = useState<{ node: FileNode; anchor: SidebarMenuAnchor; opener: HTMLElement | null; askDelete?: boolean } | null>(null);
  const menuPath = menu?.node.fullPath ?? null;
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [manageToast, setManageToast] = useState<(SidebarToastData & { id: number }) | null>(null);
  const toastIdRef = useRef(0);
  const notifyManage = useCallback((toast: Omit<SidebarToastData, "id">) => {
    const id = ++toastIdRef.current;
    setManageToast({ ...toast, id });
  }, []);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPaths, setSearchPaths] = useState<string[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState<Set<string>>(new Set());
  const searchInputRef = useRef<HTMLInputElement>(null);
  const prevScopeRef = useRef<{ key: string } | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const scopeKey = `${executionEngine ?? "pi"}:${connectionId ?? ""}:${sessionId ?? ""}:${cwd}`;
  const refreshToken = `${refreshKey ?? 0}:${treeRefreshKey}:${scopeKey}`;
  const uploadBusy = uploadPhase !== "idle";
  const hasSearchQuery = searchQuery.trim().length > 0;

  useEffect(() => () => { prevScopeRef.current = null; }, []);

  // Reuse the cached, bounded file index used by @ mentions.
  useEffect(() => {
    if (!fileSearchOpen) return;
    const query = searchQuery.trim();
    if (!query) {
      setSearchPaths([]);
      setSearchLoading(false);
      setSearchError(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError(false);
    const timer = setTimeout(() => {
      const searchExtra = new URLSearchParams();
      if (sessionId) searchExtra.set("sessionId", sessionId);
      if (executionEngine) searchExtra.set("engine", executionEngine);
      if (connectionId && connectionId !== "legacy") searchExtra.set("connectionId", connectionId);
      const searchExtraStr = searchExtra.toString();
      fetch(`/api/file-index?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(query)}${searchExtraStr ? `&${searchExtraStr}` : ""}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() as Promise<{ matches?: FileIndexEntry[] }> : Promise.reject(new Error("Search failed")))
        .then((data) => {
          if (!controller.signal.aborted) {
            setSearchPaths((data.matches ?? []).filter((entry) => !entry.isDir).map((entry) => entry.path));
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearchPaths([]);
            setSearchError(true);
          }
        })
        .finally(() => { if (!controller.signal.aborted) setSearchLoading(false); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [cwd, executionEngine, connectionId, fileSearchOpen, searchQuery, sessionId]);

  // Focus the search input whenever the search panel opens.
  useEffect(() => {
    if (fileSearchOpen) searchInputRef.current?.focus();
  }, [fileSearchOpen]);

  // Results render as a tree; keep every directory that contains a match
  // expanded, while preserving the user's manual collapses as they type.
  useEffect(() => {
    if (searchPaths.length === 0) return;
    const dirs = new Set<string>();
    for (const relative of searchPaths) {
      const parts = relative.split("/");
      let path = "";
      for (let i = 0; i < parts.length - 1; i++) {
        path = path ? `${path}/${parts[i]}` : parts[i];
        dirs.add(joinFilePath(cwd, path));
      }
    }
    setSearchExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const dir of dirs) {
        if (!next.has(dir)) { next.add(dir); changed = true; }
      }
      return changed ? next : prev;
    });
  }, [cwd, searchPaths]);

  const searchRoots = useMemo(() => {
    const toFileNode = (node: SearchTreeNode): FileNode => ({
      name: node.name,
      fullPath: joinFilePath(cwd, node.path),
      isDir: node.isDir,
      size: 0,
      children: node.children.map(toFileNode),
      loaded: true,
    });
    return buildSearchTree(searchPaths).map(toFileNode);
  }, [cwd, searchPaths]);

  const gitStatusByPath = useMemo(() => new Map(
    gitFiles.map((status) => [normalizeFilePathSlashes(status.filePath), status]),
  ), [gitFiles]);

  const changedDirectoryPaths = useMemo(() => {
    const directories = new Set<string>();
    const normalizedCwd = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
    for (const status of gitFiles) {
      let directory = getFileDirectory(normalizeFilePathSlashes(status.filePath));
      while (directory === normalizedCwd || directory.startsWith(`${normalizedCwd}/`)) {
        directories.add(directory);
        if (directory === normalizedCwd) break;
        const parent = getFileDirectory(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    return directories;
  }, [cwd, gitFiles]);

  const applyUploadResult = useCallback((data: UploadResponse) => {
    const uploaded = data.uploaded ?? [];
    const skipped = data.skipped ?? [];
    const errors = data.errors ?? [];
    setUploadSummary({ uploaded, skipped, errors });

    if (uploaded.length > 0) {
      setHighlightedPaths(new Set(uploaded.map((name) => joinFilePath(cwd, name))));
      setTreeRefreshKey((key) => key + 1);
    }
  }, [cwd]);

  const performUpload = useCallback(async (
    files: File[],
    strategy: UploadConflictStrategy,
  ) => {
    const owner = prevScopeRef.current;
    if (!owner || owner.key !== scopeKey) return;
    setPendingConflict(null);
    setUploadError(null);
    setUploadProgress(0);
    setUploadPhase("uploading");

    try {
      const { status, data } = await uploadFiles(cwd, files, strategy, (progress) => {
        if (prevScopeRef.current === owner) setUploadProgress(progress);
      }, sessionId, executionEngine, connectionId);
      if (prevScopeRef.current !== owner) return;
      if (status === 409 && data.conflicts?.length) {
        setPendingConflict({
          files,
          conflicts: data.conflicts,
          nonReplaceable: data.nonReplaceable ?? [],
        });
        return;
      }
      if (status < 200 || status >= 300) {
        throw new Error(data.error ?? `Upload failed (HTTP ${status})`);
      }
      setUploadProgress(100);
      applyUploadResult(data);
    } catch (uploadFailure) {
      if (prevScopeRef.current === owner) {
        setUploadError(uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure));
      }
    } finally {
      if (prevScopeRef.current === owner) setUploadPhase("idle");
    }
  }, [applyUploadResult, cwd, executionEngine, connectionId, scopeKey, sessionId]);

  const prepareUpload = useCallback(async (files: File[]) => {
    const owner = prevScopeRef.current;
    if (files.length === 0 || uploadBusy || !owner || owner.key !== scopeKey) return;
    setUploadSummary(null);
    setHighlightedPaths(new Set());
    setPendingConflict(null);
    setUploadError(null);
    setUploadProgress(0);
    setUploadPhase("checking");

    try {
      const params = new URLSearchParams({ type: "upload-check" });
      if (sessionId) params.set("sessionId", sessionId);
      if (executionEngine) params.set("engine", executionEngine);
      if (connectionId && connectionId !== "legacy") params.set("connectionId", connectionId);
      const res = await fetch(
        `/api/files/${encodeFilePathForApi(cwd)}?${params.toString()}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileNames: files.map((file) => file.name) }),
        },
      );
      const data = await res.json().catch(() => ({})) as UploadResponse;
      if (prevScopeRef.current !== owner) return;
      if (!res.ok) throw new Error(data.error ?? `Upload check failed (HTTP ${res.status})`);

      if (data.conflicts?.length) {
        setPendingConflict({
          files,
          conflicts: data.conflicts,
          nonReplaceable: data.nonReplaceable ?? [],
        });
        return;
      }

      await performUpload(files, "error");
    } catch (uploadFailure) {
      if (prevScopeRef.current === owner) {
        setUploadError(uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure));
      }
    } finally {
      if (prevScopeRef.current === owner) setUploadPhase("idle");
    }
  }, [cwd, executionEngine, connectionId, performUpload, scopeKey, sessionId, uploadBusy]);

  const handleUploadInput = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void prepareUpload(files);
  }, [prepareUpload]);

  useImperativeHandle(ref, () => ({
    openUploadPicker() {
      if (!uploadBusy) uploadInputRef.current?.click();
    },
    createFolder() {
      if (!canManageFiles) return;
      setSearchQuery("");
      setRenamingPath(null);
      setCreatingIn(cwd);
    },
  }), [canManageFiles, cwd, uploadBusy]);

  useEffect(() => {
    onUploadBusyChange?.(uploadBusy);
  }, [onUploadBusyChange, uploadBusy]);

  useEffect(() => () => onUploadBusyChange?.(false), [onUploadBusyChange]);

  useEffect(() => {
    const scopeChanged = prevScopeRef.current?.key !== scopeKey;
    if (scopeChanged) {
      prevScopeRef.current = { key: scopeKey };
      setRoots([]);
      setGitFiles([]);
      setGitLineStats({ additions: 0, deletions: 0 });
      setSearchPaths([]);
      setSearchExpanded(new Set());
      setUploadPhase("idle");
      setExpandedPaths(new Set());
      setHighlightedPaths(new Set());
      setUploadSummary(null);
      setPendingConflict(null);
      setUploadError(null);
      setRenamingPath(null);
      setCreatingIn(null);
      setMenu(null);
      setDraggingPath(null);
      setDropTargetPath(null);
      setManageToast(null);
    }

    setLoading(scopeChanged);
    setError(null);
    let cancelled = false;
    fetchEntries(cwd, sessionId, executionEngine, connectionId)
      .then((entries) => { if (!cancelled) setRoots(entries); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [cwd, executionEngine, connectionId, refreshKey, scopeKey, sessionId, treeRefreshKey]);

  useEffect(() => {
    let cancelled = false;
    fetchGitStatus(cwd, sessionId, executionEngine, connectionId)
      .then((status) => {
        if (!cancelled) {
          setIsGitRepo(status.isGitRepository);
          setGitFiles(status.isGitRepository ? status.files : []);
          setGitLineStats(status.isGitRepository
            ? { additions: status.additions, deletions: status.deletions }
            : { additions: 0, deletions: 0 });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setIsGitRepo(false);
          setGitFiles([]);
          setGitLineStats({ additions: 0, deletions: 0 });
        }
      });
    return () => { cancelled = true; };
  }, [cwd, executionEngine, connectionId, refreshKey, sessionId, treeRefreshKey]);

  useEffect(() => {
    onChangesCountChange?.(gitFiles.length);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pi-web:git-status-files", {
        detail: {
          cwd,
          files: gitFiles.map((item) => item.filePath),
        },
      }));
    }
  }, [cwd, gitFiles, onChangesCountChange]);

  const handleGitFileActionComplete = useCallback(() => {
    setTreeRefreshKey((k) => k + 1);
    onGitChanged?.();
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pi-web:git-changed", { detail: { cwd } }));
    }
  }, [cwd, onGitChanged]);

  const handleToggleExpanded = useCallback((fullPath: string, open: boolean) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (open) next.add(fullPath); else next.delete(fullPath);
      return next;
    });
  }, []);

  const remapExpanded = useCallback((from: string, to: string) => {
    setExpandedPaths((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const p of prev) {
        if (isSameOrInside(p, from)) {
          next.add(to + p.slice(from.length));
          changed = true;
        } else {
          next.add(p);
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const performMove = useCallback(async (from: string, directory: string, name: string, renamed: boolean, undo = false) => {
    const to = joinFilePath(directory, name);
    try {
      await moveFileEntry(from, directory, name);
      remapExpanded(from, to);
      onEntryMoved?.(from, to);
      setTreeRefreshKey((key) => key + 1);
      if (undo) return;
      notifyManage({
        message: renamed
          ? t("files.renamedTo", { name })
          : t("files.movedTo", { name, directory: getRelativeFilePath(directory, cwd) || getFileName(cwd) || cwd }),
        actions: [{
          id: "undo",
          label: t("files.undo"),
          onClick: () => void performMoveRef.current(to, getFileDirectory(from), getFileName(from), renamed, true),
        }],
      });
    } catch (failure) {
      notifyManage({ message: errorMessage(failure), actions: [] });
    }
  }, [cwd, notifyManage, onEntryMoved, remapExpanded, t]);
  const performMoveRef = useRef(performMove);
  performMoveRef.current = performMove;

  const manageApi = useMemo<FileManageApi | null>(() => {
    if (!canManageFiles) return null;
    return {
      menuPath,
      openMenu: (node, anchor, opener) => setMenu({ node, anchor, opener }),
      mobile,
      renamingPath,
      creatingIn,
      startRename: (targetPath) => { setCreatingIn(null); setRenamingPath(targetPath); },
      startCreateFolder: (directory) => { setRenamingPath(null); setCreatingIn(directory); },
      cancelEdit: () => { setRenamingPath(null); setCreatingIn(null); },
      submitRename: (node, name) => {
        setRenamingPath(null);
        void performMove(node.fullPath, getFileDirectory(node.fullPath), name, true);
      },
      submitCreateFolder: (directory, name) => {
        setCreatingIn(null);
        createFolder(directory, name)
          .then(() => {
            if (directory !== cwd) handleToggleExpanded(directory, true);
            setTreeRefreshKey((key) => key + 1);
          })
          .catch((failure) => notifyManage({ message: errorMessage(failure), actions: [] }));
      },
      draggingPath,
      startDrag: (targetPath) => { setMenu(null); setDraggingPath(targetPath); },
      endDrag: () => {
        setDraggingPath(null);
        setDropTargetPath(null);
      },
      canDropInto: (directory) => draggingPath !== null
        && !isSameOrInside(directory, draggingPath)
        && normalizeFilePathSlashes(directory) !== normalizeFilePathSlashes(getFileDirectory(draggingPath)),
      moveInto: (directory) => {
        const from = draggingPath;
        setDraggingPath(null);
        setDropTargetPath(null);
        if (from) void performMove(from, directory, getFileName(from), false);
      },
    };
  }, [canManageFiles, creatingIn, cwd, draggingPath, handleToggleExpanded, menuPath, mobile, notifyManage, performMove, renamingPath]);

  const deleteNode = useCallback((node: FileNode) => {
    deleteFileEntry(node.fullPath)
      .then(() => {
        onEntryDeleted?.(node.fullPath);
        setTreeRefreshKey((key) => key + 1);
        notifyManage({ message: t("files.deletedEntry", { name: node.name }), actions: [] });
      })
      .catch((failure) => notifyManage({ message: errorMessage(failure), actions: [] }));
  }, [notifyManage, onEntryDeleted, t]);

  const menuItems = useMemo<SidebarMenuItem[] | undefined>(() => {
    if (!menu || !canManageFiles) return undefined;
    const { node } = menu;
    const items: SidebarMenuItem[] = [];
    if (onAtMention) {
      items.push({
        type: "item",
        id: "mention",
        label: t("files.insertPath"),
        icon: <MentionIcon size={14} />,
        onSelect: () => onAtMention(getRelativeFilePath(node.fullPath, cwd), node.isDir),
      });
    }
    if (!node.isDir) {
      items.push({
        type: "item",
        id: "download",
        label: t("files.downloadItem"),
        icon: <DownloadIcon />,
        onSelect: () => {
          const link = document.createElement("a");
          link.href = `/api/files/${encodeFilePathForApi(node.fullPath)}?type=download`;
          link.download = node.name;
          link.click();
        },
      });
    }
    if (fileManager) {
      items.push({
        type: "item",
        id: "file-manager",
        label: fileManager.label,
        icon: <FolderOpenIcon />,
        onSelect: () => {
          void fileManager.reveal(node.fullPath).then((failure) => {
            if (failure) notifyManage({ message: failure, actions: [] });
          });
        },
      });
    }
    if (node.isDir) {
      items.push({
        type: "item",
        id: "new-folder",
        label: t("files.newFolder"),
        icon: <FolderPlusIcon />,
        onSelect: () => {
          setSearchQuery("");
          setRenamingPath(null);
          setCreatingIn(node.fullPath);
          handleToggleExpanded(node.fullPath, true);
        },
      });
    }
    items.push({
      type: "item",
      id: "rename",
      label: t("files.rename"),
      icon: <PencilIcon />,
      onSelect: () => {
        setCreatingIn(null);
        setRenamingPath(node.fullPath);
      },
    });
    items.push({ type: "separator", id: "sep-danger" });
    items.push({
      type: "item",
      id: "delete",
      label: t("files.delete"),
      icon: <TrashIcon />,
      danger: true,
      onSelect: (event) => {
        if (event.shiftKey) { deleteNode(node); return; }
        event.keepOpen();
        setMenu((current) => (current ? { ...current, askDelete: true } : current));
      },
    });
    return items;
  }, [canManageFiles, cwd, deleteNode, fileManager, handleToggleExpanded, menu, notifyManage, onAtMention, t]);

  const showUploadFeedback = uploadBusy || pendingConflict !== null || uploadError !== null || uploadSummary !== null;

  const addUploadedFilesToChat = useCallback(() => {
    if (!uploadSummary || uploadSummary.uploaded.length === 0) return;
    onAtMentions?.(
      uploadSummary.uploaded.map((name) => getRelativeFilePath(joinFilePath(cwd, name), cwd)),
    );
  }, [cwd, onAtMentions, uploadSummary]);

  return (
    <FileManageContext.Provider value={manageApi}>
    <div
      className={`file-tree${mobile ? " is-mobile" : ""}`}
      style={{ display: "flex", flexDirection: "column", minHeight: "100%" }}
      onDragOver={(event) => {
        if (manageApi?.draggingPath && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
          setDropTargetPath((prev) => (prev === null ? prev : null));
          if (!manageApi.canDropInto(cwd)) {
            event.dataTransfer.dropEffect = "none";
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }
      }}
      onDrop={(event) => {
        if (manageApi?.draggingPath && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
          event.preventDefault();
          const target = dropTargetPath ?? cwd;
          if (manageApi.canDropInto(target)) manageApi.moveInto(target);
          else manageApi.endDrag();
        }
      }}
    >
      <input ref={uploadInputRef} type="file" multiple hidden onChange={handleUploadInput} />
      {showUploadFeedback && (
        <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
        {uploadBusy && (
          <div role="status" aria-live="polite" aria-label={uploadPhase === "checking" ? t("files.checking") : t("files.uploading", { progress: uploadProgress })}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 14, color: "var(--text-muted)" }}>
              {uploadPhase === "checking" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite" }} aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-5.7-8.4" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 16V4" />
                  <path d="m7 9 5-5 5 5" />
                  <path d="M5 20h14" />
                </svg>
              )}
              {uploadPhase === "uploading" && <span style={{ fontSize: 10 }}>{uploadProgress}%</span>}
            </div>
            {uploadPhase === "uploading" && (
              <div style={{ height: 3, marginTop: 4, overflow: "hidden", borderRadius: 2, background: "var(--border)" }}>
                <div style={{ width: `${uploadProgress}%`, height: "100%", background: "var(--text-muted)", transition: "width 120ms ease" }} />
              </div>
            )}
          </div>
        )}

        {pendingConflict && (
          <div role="alert" style={{ padding: 7, border: "1px solid color-mix(in srgb, #f59e0b 55%, var(--border))", borderRadius: 4, background: "color-mix(in srgb, #f59e0b 9%, var(--bg-panel))" }}>
            <div style={{ fontSize: 11, color: "var(--text)", lineHeight: 1.35, overflowWrap: "anywhere" }}>
              {t("files.conflictSummary", { count: pendingConflict.conflicts.length, countSuffix: pendingConflict.conflicts.length === 1 ? "" : "s", files: pendingConflict.conflicts.join(", ") })}
            </div>
            {pendingConflict.nonReplaceable.length > 0 && (
              <div style={{ marginTop: 3, fontSize: 10, color: "#f59e0b", lineHeight: 1.35, overflowWrap: "anywhere" }}>
                {t("files.cannotReplace", { files: pendingConflict.nonReplaceable.join(", ") })}
              </div>
            )}
            <div style={{ display: "flex", gap: 5, marginTop: 7 }}>
              <button type="button" onClick={() => void performUpload(pendingConflict.files, "overwrite")} style={{ height: 22, padding: "0 7px", border: "1px solid #ef4444", borderRadius: 4, background: "transparent", color: "#ef4444", cursor: "pointer", fontSize: 10 }}>
                {t("files.replace")}
              </button>
              <button type="button" onClick={() => void performUpload(pendingConflict.files, "skip")} style={{ height: 22, padding: "0 7px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 10 }}>
                {t("files.skipExisting")}
              </button>
              <button type="button" onClick={() => setPendingConflict(null)} style={{ height: 22, padding: "0 7px", border: "none", borderRadius: 4, background: "transparent", color: "var(--text-muted)", cursor: "pointer", fontSize: 10 }}>
                {t("files.cancel")}
              </button>
            </div>
          </div>
        )}

        {uploadError && (
          <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 11, lineHeight: 1.35, color: "#f87171" }}>
            <span style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{uploadError}</span>
            <DismissButton onClick={() => setUploadError(null)} title={t("files.dismissError")} />
          </div>
        )}

        {uploadSummary && (
          <div aria-live="polite">
            <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 22, fontSize: 11 }}>
              <div style={{ minWidth: 0, flex: 1, display: "flex", alignItems: "center", gap: 8 }}>
                {uploadSummary.uploaded.length > 0 && (
                  <span title={`${uploadSummary.uploaded.length} uploaded`} aria-label={`${uploadSummary.uploaded.length} uploaded`} style={{ display: "flex", alignItems: "center", gap: 3, color: "#22c55e" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m5 12 4 4L19 6" />
                    </svg>
                    <span>{uploadSummary.uploaded.length}</span>
                  </span>
                )}
                {uploadSummary.skipped.length > 0 && (
                  <span title={`${uploadSummary.skipped.length} skipped`} aria-label={`${uploadSummary.skipped.length} skipped`} style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--text-dim)" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M8 12h8" />
                    </svg>
                    <span>{uploadSummary.skipped.length}</span>
                  </span>
                )}
                {uploadSummary.errors.length > 0 && (
                  <span title={`${uploadSummary.errors.length} failed`} aria-label={`${uploadSummary.errors.length} failed`} style={{ display: "flex", alignItems: "center", gap: 3, color: "#f87171" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3 2.5 20h19L12 3Z" />
                      <path d="M12 9v4" />
                      <path d="M12 17h.01" />
                    </svg>
                    <span>{uploadSummary.errors.length}</span>
                  </span>
                )}
              </div>
              {uploadSummary.uploaded.length > 0 && onAtMentions && (
                <button
                  type="button"
                  onClick={addUploadedFilesToChat}
                  title={uploadSummary.uploaded.length === 1 ? t("files.addUploadedFile") : t("files.addAllUploadedFiles")}
                  aria-label={uploadSummary.uploaded.length === 1 ? t("files.addUploadedFile") : t("files.addAllUploadedFiles")}
                  style={{ height: 22, padding: "0 7px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4, flexShrink: 0, border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--accent)", cursor: "pointer", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" }}
                >
                  <MentionIcon />
                  {t("files.mention")}
                </button>
              )}
              <DismissButton onClick={() => setUploadSummary(null)} title={t("files.dismissUploadResults")} />
            </div>
            {uploadSummary.errors.map((item) => (
              <div key={item.name} title={item.error} style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 3, minWidth: 0, fontSize: 10, color: "#f87171" }}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 8v5" />
                  <path d="M12 17h.01" />
                </svg>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
              </div>
            ))}
          </div>
        )}
        </div>
      )}

      {fileSearchOpen && (
      <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
        <div style={{ position: "relative" }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", color: "var(--text-dim)", pointerEvents: "none" }}>
            <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
          </svg>
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") onFileSearchOpenChange?.(false); }}
            placeholder={t("sidebar.searchFilesPlaceholder")}
            aria-label={t("sidebar.searchFiles")}
            style={{ width: "100%", boxSizing: "border-box", padding: "6px 24px", border: "1px solid var(--border)", borderRadius: 5, outline: "none", background: "var(--bg)", color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 11 }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              title={t("sidebar.clearSearch")}
              aria-label={t("sidebar.clearSearch")}
              style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, padding: 0, border: "none", borderRadius: 4, background: "none", color: "var(--text-dim)", cursor: "pointer" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "none"; e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" /><path d="m6 6 12 12" />
              </svg>
            </button>
          )}
        </div>
        {hasSearchQuery && (
          <div style={{ paddingTop: 3 }}>
            {searchLoading && <div role="status" style={{ padding: "6px 2px", fontSize: 10, color: "var(--text-dim)" }}>{t("sidebar.searchingFiles")}</div>}
            {!searchLoading && searchError && <div role="alert" style={{ padding: "6px 2px", fontSize: 10, color: "#f87171" }}>{t("i18n.networkError")}</div>}
            {!searchLoading && !searchError && searchPaths.length === 0 && <div style={{ padding: "6px 2px", fontSize: 10, color: "var(--text-dim)" }}>{t("sidebar.noMatchingFiles")}</div>}
            {!searchLoading && !searchError && searchPaths.length > 0 && (
              <div>
                {searchRoots.map((node) => (
                  <TreeNode
                    key={`${searchQuery}:${scopeKey}:${node.fullPath}`}
                    node={node}
                    depth={0}
                    cwd={cwd}
                    sessionId={sessionId}
                    executionEngine={executionEngine}
                    connectionId={connectionId}
                    onOpenFile={onOpenFile}
                    onAtMention={onAtMention}
                    expandedPaths={searchExpanded}
                    onToggleExpanded={(fullPath, open) => {
                      setSearchExpanded((prev) => {
                        const next = new Set(prev);
                        if (open) next.add(fullPath); else next.delete(fullPath);
                        return next;
                      });
                    }}
                    highlightedPaths={highlightedPaths}
                    gitStatusByPath={gitStatusByPath}
                    changedDirectoryPaths={changedDirectoryPaths}
                    t={t}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      )}

      {!changesCollapsed && isGitRepo && !connectionId && (
        <GitDeliveryPanel
          cwd={cwd}
          gitFiles={gitFiles}
          refreshToken={treeRefreshKey + (refreshKey ?? 0)}
          onDeliveryComplete={handleGitFileActionComplete}
          onOpenDiffReview={() => {
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("pi:open-git-diff-modal"));
            }
          }}
        />
      )}

      {!changesCollapsed && gitFiles.length > 0 && (
        <div style={{ padding: "0 4px 2px" }}>
          <div
            aria-label={t("files.changeStats", {
              count: gitFiles.length,
              additions: gitLineStats.additions,
              deletions: gitLineStats.deletions,
            })}
            style={{ display: "flex", alignItems: "center", gap: 6, height: 24, padding: "0 10px", fontSize: 12 }}
          >
            <span style={{ color: "var(--text-dim)" }}>
              {t("files.changedCount", { count: gitFiles.length })}
            </span>
            <span style={{ color: GIT_STATUS_COLORS.added, fontFamily: "var(--font-mono)" }}>+{gitLineStats.additions}</span>
            <span style={{ color: GIT_STATUS_COLORS.deleted, fontFamily: "var(--font-mono)" }}>-{gitLineStats.deletions}</span>
            <button
              type="button"
              data-git-review-all="true"
              onClick={() => {
                const prompt = buildReviewAllChangesPrompt(gitFiles, cwd, gitLineStats);
                if (onReviewAllChanges) {
                  onReviewAllChanges(prompt);
                } else if (typeof window !== "undefined") {
                  window.dispatchEvent(new CustomEvent("pi-web:review-all-changes", { detail: { cwd, prompt } }));
                }
              }}
              title="汇总全部变更并填入审阅提示词"
              style={{
                marginLeft: "auto",
                padding: "0 7px",
                height: 20,
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--accent)",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              审阅全部
            </button>
          </div>
          {gitActionError && (
            <div role="alert" style={{ padding: "3px 10px", fontSize: 11, color: "#f87171" }}>
              {gitActionError}
            </div>
          )}
          {gitFiles.map((status) => (
            <ChangeRow
              key={status.filePath}
              status={status}
              cwd={cwd}
              sessionId={sessionId}
              executionEngine={executionEngine}
              connectionId={connectionId}
              onOpenFile={onOpenFile}
              onAtMention={onAtMention}
              canMutateGit={executionEngine !== "codex"}
              onGitActionComplete={handleGitFileActionComplete}
              onGitActionError={setGitActionError}
              t={t}
            />
          ))}
        </div>
      )}

      {(changesCollapsed || gitFiles.length === 0) && (!fileSearchOpen || !hasSearchQuery) && (
        <div style={{ padding: "2px 4px" }}>
          {loading ? (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>Loading files...</div>
          ) : error ? (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "#f87171" }}>{error}</div>
          ) : (
            <NewFolderRow directory={cwd} depth={0} />
          )}
          {!loading && !error && (
            roots.map((node) => (
              <TreeNode
                key={`${scopeKey}:${node.fullPath}`}
                node={node}
                depth={0}
                cwd={cwd}
                sessionId={sessionId}
                executionEngine={executionEngine}
                connectionId={connectionId}
                onOpenFile={onOpenFile}
                onAtMention={onAtMention}
                expandedPaths={expandedPaths}
                onToggleExpanded={handleToggleExpanded}
                refreshToken={refreshToken}
                highlightedPaths={highlightedPaths}
                gitStatusByPath={gitStatusByPath}
                changedDirectoryPaths={changedDirectoryPaths}
                dropTargetPath={dropTargetPath}
                onDropTargetChange={setDropTargetPath}
                t={t}
              />
            ))
          )}
          {!loading && !error && roots.length === 0 && (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>
              {t("files.noFiles")}
            </div>
          )}
        </div>
      )}
      {draggingPath && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "sticky",
            bottom: 0,
            zIndex: 1,
            marginTop: "auto",
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 8px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-panel)",
            fontSize: 11,
            color: "var(--accent)",
            userSelect: "none",
            pointerEvents: "none",
          }}
        >
          {t("files.dropToMove", {
            directory: dropTargetPath
              ? (getRelativeFilePath(dropTargetPath, cwd) || dropTargetPath)
              : (getFileName(cwd) || cwd),
          })}
        </div>
      )}
      <SidebarToast
        toast={manageToast}
        onDismiss={() => setManageToast(null)}
        dismissLabel={t("files.dismissError")}
        regionClassName="sidebar-files-toast-region"
      />
      <SidebarMenu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        sheet={mobile}
        ariaLabel={t("sidebar.fileActions")}
        title={menu?.node.name}
        items={menu?.askDelete ? undefined : menuItems}
        cancelLabel={t("sidebar.cancel")}
        focusCancel={Boolean(menu?.askDelete)}
        focusKey={menu?.askDelete ? "ask-delete" : "items"}
        onClose={() => setMenu(null)}
        returnFocusTo={menu?.opener ?? null}
      >
        {menu?.askDelete && (
          <SidebarMenuQuestion
            heading={t("files.deleteHeading", { name: menu.node.name })}
            headingTitle={menu.node.fullPath}
            notes={[t(menu.node.isDir ? "files.deleteFolderNote" : "files.deleteNote")]}
            confirmLabel={t("files.delete")}
            cancelLabel={t("sidebar.cancel")}
            sheet={mobile}
            onConfirm={() => {
              const { node } = menu;
              setMenu(null);
              deleteNode(node);
            }}
            onCancel={() => setMenu((current) => (current ? { ...current, askDelete: false } : current))}
          />
        )}
      </SidebarMenu>
    </div>
    </FileManageContext.Provider>
  );
});
