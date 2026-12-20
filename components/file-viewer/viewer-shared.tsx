"use client";

import { useEffect, useState, type CSSProperties } from "react";
import dynamic from "next/dynamic";
import { getFileApiUrl, getFileName } from "@/lib/file-paths";
import type { FileLineRange, FileLinkTarget } from "@/lib/file-links";
import { useI18n } from "@/hooks/useI18n";
import type { FileViewerDisplayMode as DisplayMode, FileViewerState } from "@/lib/file-viewer-state";

export const PdfViewer = dynamic(() => import("../PdfViewer"), {
  ssr: false,
  loading: () => <div role="status" style={{ padding: 16 }}>正在加载 PDF 阅读器…</div>,
});

export interface FileViewerProps {
  filePath: string;
  cwd?: string;
  sourceSessionId?: string | null;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  onMentionLines?: (relativePath: string, startLine: number, endLine: number) => void;
  /** Insert this file's relative path into the chat input (@ mention). */
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onInsertReviewPrompt?: (prompt: string) => void;
  onSendReviewPrompt?: (prompt: string) => Promise<void> | void;
  onGitChanged?: () => void;
  gitRefreshKey?: number;
  diffFiles?: readonly string[];
  onSelectDiffFile?: (filePath: string) => void;
  initialDisplayMode?: DisplayMode;
  /** PDF page to open on first render (`#page=N` from a markdown link). */
  initialPage?: number;
  /** Source lines to show and mark on first render (`:42`, `:10-20` from a link). */
  initialLines?: FileLineRange;
  initialState?: FileViewerState;
  onStateChange?: (state: FileViewerState) => void;
  watchEnabled?: boolean;
  active?: boolean;
}

export function FileLoadError({ error, onRetry, fill = false }: { error: string; onRetry: () => void; fill?: boolean }) {
  const { t } = useI18n();
  return (
    <div data-pi-native-file-error="true" role="alert" style={{ height: fill ? "100%" : undefined, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, color: "#f87171", fontSize: 13, textAlign: "center" }}>
      <span>{error}</span>
      <button type="button" className="px-3 py-1.5 rounded border border-border hover:bg-bg-hover text-text" onClick={onRetry}>
        {t("chat.retrySync")}
      </button>
    </div>
  );
}

export const IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT = "pi:image-dblclick-preview-preferences-change";

export function isEligibleFileImagePreview(img: HTMLImageElement | null): img is HTMLImageElement {
  if (!img) return false;
  const naturalWidth = img.naturalWidth || img.width || 0;
  const naturalHeight = img.naturalHeight || img.height || 0;
  const clientWidth = img.clientWidth || 0;
  const clientHeight = img.clientHeight || 0;
  if ((naturalWidth > 0 && naturalWidth <= 24 && naturalHeight > 0 && naturalHeight <= 24)
    || (clientWidth > 0 && clientWidth <= 24 && clientHeight > 0 && clientHeight <= 24)) return false;
  const src = img.currentSrc || img.src || img.getAttribute("src") || "";
  if (!src || (src.startsWith("data:image/svg+xml") && src.length < 100)) return false;
  return !img.hasAttribute("data-no-zoom") && !img.hasAttribute("data-pi-enh-no-zoom");
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MentionIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94" />
    </svg>
  );
}

export function DownloadLink({
  filePath,
  sourceSessionId,
  executionEngine,
  connectionId,
}: {
  filePath: string;
  sourceSessionId?: string | null;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
}) {
  const { t } = useI18n();
  return (
    <a
      href={getFileApiUrl(filePath, "download", sourceSessionId, undefined, executionEngine, connectionId)}
      download={getFileName(filePath)}
      title={t("i18n.downloadFile")}
      aria-label={t("i18n.downloadFile")}
      className="file-viewer-icon-button"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </svg>
    </a>
  );
}

export function useIsPageVisible(): boolean {
  const [isVisible, setIsVisible] = useState(() => (
    typeof document !== "undefined" ? document.visibilityState !== "hidden" : true
  ));

  useEffect(() => {
    const handleVisibility = () => {
      setIsVisible(typeof document !== "undefined" ? document.visibilityState !== "hidden" : true);
    };
    const handleHide = () => setIsVisible(false);
    const handleShow = () => {
      setIsVisible(typeof document !== "undefined" ? document.visibilityState !== "hidden" : true);
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", handleShow);
      window.addEventListener("pagehide", handleHide);
    }

    handleVisibility();

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pageshow", handleShow);
        window.removeEventListener("pagehide", handleHide);
      }
    };
  }, []);

  return isVisible;
}

export const FILE_CODE_STYLE: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  lineHeight: 1.6,
};

export const FILE_LINE_NUMBER_STYLE: CSSProperties = {
  width: 48,
  minWidth: 48,
  padding: "0 10px",
  textAlign: "right",
  color: "var(--text-dim)",
  background: "var(--bg-panel)",
  borderRight: "1px solid var(--border)",
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  fontStyle: "normal",
  fontVariantNumeric: "tabular-nums",
  lineHeight: "20.8px",
  userSelect: "none",
  flexShrink: 0,
  verticalAlign: "top",
};
