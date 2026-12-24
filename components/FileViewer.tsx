"use client";

import { useFileWatch } from "@/lib/file-watch-client";

import { startTransition, useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo, type CSSProperties, type MouseEvent } from "react";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-async-light";
import renderSyntaxNode from "react-syntax-highlighter/dist/esm/create-element";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import vscDarkPlus from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";
import ReactMarkdown from "react-markdown";
import { useTheme } from "@/hooks/useTheme";
import { getCachedWebUserCapabilities } from "@/lib/web-user-client";
import { NativeCodeScanGuardContext, useNativeCodeScanGuard } from "@/hooks/useNativeCodeScanGuard";
import {
  getFileExt,
  isAudioPath,
  isDocumentPreviewPath,
  isImagePath,
  isVideoPath,
} from "@/lib/file-types";
import { getFileApiUrl, getFileDirectory, getFileName, getRelativeFilePath, joinFilePath, normalizeFilePathSlashes } from "@/lib/file-paths";
import { FolderIcon, getFileIcon } from "./FileIcons";
import { resolveLocalFileHref, resolveLocalFileLink, shouldOpenLocalFileInApp, type FileLineRange, type FileLinkTarget } from "@/lib/file-links";
import { ExcelSheetPreview } from "./ExcelSheetPreview";
import { parseFrontmatter } from "@/lib/frontmatter";
import { isMarkdownMathCode, markdownUrlTransform, normalizeDisplayMath } from "@/lib/markdown-math";
import { isExternalHttpHref, sanitizeMarkdownHref, sanitizeMarkdownImageSrc } from "@/lib/markdown-link-safety";
import { isPlantUmlLang } from "@/lib/plantuml";
import { CodeBlock, MermaidBlock, NativeCodePre } from "./MermaidBlock";
import { PlantUmlBlock } from "./PlantUmlBlock";
import { useMarkdownMathPlugins } from "./useMarkdownMathPlugins";
import { FrontmatterCard } from "./FrontmatterCard";
import type { GitFileDiffResponse, GitStatusResponse } from "@/lib/git-types";
import { useI18n } from "@/hooks/useI18n";
import { isEnhancementPluginEnabled, subscribeEnhancementPreferences } from "@/lib/enhancement-preferences-store";
import { loadNativeReadonlyImageGallery } from "@/lib/image-capabilities";
import {
  resolveInitialFileDisplayMode,
  resolveInitialWrapLines,
  type FileViewerDisplayMode as DisplayMode,
  type FileViewerState,
} from "@/lib/file-viewer-state";
import {
  DownloadLink,
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  FileLoadError,
  IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT,
  formatSize,
  isEligibleFileImagePreview,
  useIsPageVisible,
  type FileViewerProps as Props,
} from "./file-viewer/viewer-shared";
import {
  DiffView,
  buildDiffReviewPrompt,
  groupDiffHunks,
  useDiffLayout,
  type DiffReviewComment,
} from "./file-viewer/DiffViewSection";
import {
  AudioViewer,
  DocumentViewer,
  ImageViewer,
  VideoViewer,
} from "./file-viewer/MediaAndDocViewers";

export { getFileApiUrl } from "@/lib/file-paths";
export type { FileViewerState } from "@/lib/file-viewer-state";
export { DiffView, buildDiffReviewPrompt, groupDiffHunks, type DiffReviewComment };

interface FileData {
  content: string;
  language: string;
  size: number;
  nextOffset: number;
  truncated: boolean;
}

const SOURCE_HIGHLIGHT_MAX_LINES = 1_000;
const DISPLAY_MODE_LABELS: Record<DisplayMode, string> = {
  source: "Source",
  preview: "Preview",
  diff: "Diff",
};

function renderDisplayModeContent(mode: DisplayMode) {
  if (mode === "source") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="16 18 22 12 16 6" />
        <polyline points="8 6 2 12 8 18" />
      </svg>
    );
  }
  if (mode === "preview") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    );
  }
  return DISPLAY_MODE_LABELS[mode];
}

async function copyTextWithLanFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand copy for HTTP LAN origins or restricted permissions.
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return ok;
}



type SourceCodeRendererProps = Parameters<NonNullable<SyntaxHighlighterProps["renderer"]>>[0] & {
  wrapLines: boolean;
  targetLines?: FileLineRange;
};

function sourceLineClassName(lineNumber: number, targetLines: FileLineRange | undefined): string {
  return targetLines && lineNumber >= targetLines.start && lineNumber <= targetLines.end
    ? "file-source-line is-link-target"
    : "file-source-line";
}

function scrollToSourceLines(content: HTMLElement, lines: FileLineRange): boolean {
  const row = (line: number) => content.querySelector<HTMLElement>(`.file-source-line[data-line-number="${line}"]`);
  const first = row(lines.start);
  if (!first) return false;
  content.querySelectorAll<HTMLElement>(".file-source-line.is-link-target").forEach((el) => {
    el.classList.remove("is-link-target");
  });
  for (let line = lines.start; line <= lines.end; line += 1) {
    row(line)?.classList.add("is-link-target");
  }
  const last = row(lines.end) ?? first;
  const box = content.getBoundingClientRect();
  const top = first.getBoundingClientRect().top - box.top + content.scrollTop;
  const height = last.getBoundingClientRect().bottom - box.top + content.scrollTop - top;
  const room = content.clientHeight;
  content.scrollTop = Math.max(0, height <= room ? top - (room - height) / 2 : top - first.offsetHeight);
  content.scrollLeft = 0;
  return true;
}

interface SelectedLineRange {
  startLine: number;
  endLine: number;
}

function MentionIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </svg>
  );
}

function closestSourceLine(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE
    ? node as Element
    : node.parentElement;
  return element?.closest<HTMLElement>(".file-source-line[data-line-number]") ?? null;
}

function getSelectedSourceLineRange(root: HTMLElement, selection: Selection | null): SelectedLineRange | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;

  let startElement = closestSourceLine(range.startContainer);
  let endElement = closestSourceLine(range.endContainer);
  if (!startElement || !endElement || !root.contains(startElement) || !root.contains(endElement)) return null;

  let startLine = Number(startElement.dataset.lineNumber);
  let endLine = Number(endElement.dataset.lineNumber);
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) return null;

  if (startLine < endLine) {
    // Browser ranges can start at the end of the preceding line or end at the
    // start of the following line. Exclude either boundary line when none of
    // its source text is actually selected.
    const startContent = startElement.querySelector<HTMLElement>(".file-source-line-content");
    if (startContent?.contains(range.startContainer)) {
      const selectedSuffix = document.createRange();
      selectedSuffix.selectNodeContents(startContent);
      selectedSuffix.setStart(range.startContainer, range.startOffset);
      if (selectedSuffix.toString().length === 0) {
        const nextLine = startElement.nextElementSibling;
        if (nextLine instanceof HTMLElement && nextLine.matches(".file-source-line[data-line-number]")) {
          startElement = nextLine;
          startLine = Number(startElement.dataset.lineNumber);
        }
      }
    }

    const endContent = endElement.querySelector<HTMLElement>(".file-source-line-content");
    if (endContent?.contains(range.endContainer)) {
      const selectedPrefix = document.createRange();
      selectedPrefix.selectNodeContents(endContent);
      selectedPrefix.setEnd(range.endContainer, range.endOffset);
      if (selectedPrefix.toString().length === 0) {
        const previousLine = endElement.previousElementSibling;
        if (previousLine instanceof HTMLElement && previousLine.matches(".file-source-line[data-line-number]")) {
          endElement = previousLine;
          endLine = Number(endElement.dataset.lineNumber);
        }
      }
    }
  }

  if (startLine > endLine) return null;
  return { startLine, endLine };
}

function SourceCodeRenderer({ rows, stylesheet, useInlineStyles, wrapLines, targetLines }: SourceCodeRendererProps) {
  return rows.map((row, lineIndex) => {
    const children = row.children ?? [];
    const firstChildClasses = children[0]?.properties?.className;
    const hasLineNumber = Array.isArray(firstChildClasses)
      && firstChildClasses.includes("react-syntax-highlighter-line-number");
    const lineNumberNode = hasLineNumber ? children[0] : null;
    const contentNodes = hasLineNumber ? children.slice(1) : children;

    return (
      <span
        className={sourceLineClassName(lineIndex + 1, targetLines)}
        data-line-number={lineIndex + 1}
        key={`source-line-${lineIndex}`}
        style={{ display: "flex", minWidth: "100%" }}
      >
        {lineNumberNode && renderSyntaxNode({
          node: lineNumberNode,
          stylesheet,
          useInlineStyles,
          key: `source-line-number-${lineIndex}`,
        })}
        <span
          className="file-source-line-content"
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            overflowWrap: wrapLines ? "anywhere" : "normal",
            whiteSpace: wrapLines ? "pre-wrap" : "pre",
          }}
        >
          {contentNodes.map((node, tokenIndex) => renderSyntaxNode({
            node,
            stylesheet,
            useInlineStyles,
            key: `source-token-${lineIndex}-${tokenIndex}`,
          }))}
        </span>
      </span>
    );
  });
}


export interface DiffFileNavigation {
  displayIndex: number;
  total: number;
  prevFile: string;
  nextFile: string;
}

export function resolveDiffNavigation(
  diffFiles: readonly string[] | undefined,
  currentFilePath: string,
): DiffFileNavigation | null {
  if (!diffFiles || diffFiles.length < 2) return null;
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of diffFiles) {
    if (typeof item !== "string" || !item.trim()) continue;
    const norm = normalizeFilePathSlashes(item);
    if (seen.has(norm)) continue;
    seen.add(norm);
    deduped.push(item);
  }
  if (deduped.length < 2) return null;
  const currentNorm = normalizeFilePathSlashes(currentFilePath);
  const currentIndex = deduped.findIndex((item) => normalizeFilePathSlashes(item) === currentNorm);
  const displayIndex = currentIndex >= 0 ? currentIndex + 1 : 1;
  const prevIndex = currentIndex > 0 ? currentIndex - 1 : deduped.length - 1;
  const nextIndex = currentIndex >= 0 && currentIndex < deduped.length - 1 ? currentIndex + 1 : 0;
  return {
    displayIndex,
    total: deduped.length,
    prevFile: deduped[prevIndex]!,
    nextFile: deduped[nextIndex]!,
  };
}

export function FileViewer({
  filePath,
  cwd,
  sourceSessionId,
  executionEngine,
  connectionId,
  onOpenFile,
  onMentionLines,
  onAtMention,
  onInsertReviewPrompt,
  onSendReviewPrompt,
  onGitChanged,
  gitRefreshKey,
  diffFiles,
  onSelectDiffFile,
  initialDisplayMode,
  initialState,
  initialPage,
  initialLines,
  onStateChange,
  watchEnabled: watchEnabledProp = true,
  active = true,
}: Props) {
  const watchEnabled = watchEnabledProp && active;
  if (isImagePath(filePath)) {
    return <ImageViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} watchEnabled={watchEnabled} />;
  }
  if (isAudioPath(filePath)) {
    return <AudioViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} watchEnabled={watchEnabled} />;
  }
  if (isVideoPath(filePath)) {
    return <VideoViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} watchEnabled={watchEnabled} />;
  }
  if (isDocumentPreviewPath(filePath)) {
    return <DocumentViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} initialPage={initialPage} watchEnabled={watchEnabled} />;
  }
  return (
    <TextFileViewer
      filePath={filePath}
      cwd={cwd}
      sourceSessionId={sourceSessionId}
      executionEngine={executionEngine}
      connectionId={connectionId}
      onOpenFile={onOpenFile}
      onMentionLines={onMentionLines}
      onAtMention={onAtMention}
      onInsertReviewPrompt={onInsertReviewPrompt}
      onSendReviewPrompt={onSendReviewPrompt}
      onGitChanged={onGitChanged}
      gitRefreshKey={gitRefreshKey}
      diffFiles={diffFiles}
      onSelectDiffFile={onSelectDiffFile}
      initialDisplayMode={initialDisplayMode}
      initialState={initialState}
      initialLines={initialLines}
      onStateChange={onStateChange}
      watchEnabled={watchEnabled}
      active={active}
    />
  );
}

function TextFileViewer({
  filePath,
  cwd,
  sourceSessionId,
  executionEngine,
  connectionId,
  onOpenFile,
  onMentionLines,
  onAtMention,
  onInsertReviewPrompt,
  onSendReviewPrompt,
  onGitChanged,
  gitRefreshKey,
  diffFiles,
  onSelectDiffFile,
  initialDisplayMode,
  initialState,
  initialLines,
  onStateChange,
  watchEnabled = true,
  active = true,
}: Props) {
  const isPageVisible = useIsPageVisible();
  const { isDark } = useTheme();
  const scanGuard = useNativeCodeScanGuard();
  const { t } = useI18n();
  const isExcelFile = /\.(xlsx|xls|csv|tsv)$/i.test(filePath);
  const [excelPreviewEnabled, setExcelPreviewEnabled] = useState(() =>
    isEnhancementPluginEnabled("excel-sheet-preview"),
  );
  const [showExcelSource, setShowExcelSource] = useState(false);
  const [data, setData] = useState<FileData | null>(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
    };
  }, []);
  useEffect(() => {
    setCopyStatus("idle");
  }, [filePath]);
  const handleCopyFullSource = useCallback(async () => {
    if (!data || copyStatus === "copying") return;
    if (copyResetTimerRef.current) {
      clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
    setCopyStatus("copying");
    try {
      let fullText = data.content;
      if (data.truncated) {
        let nextOffset = data.nextOffset;
        let truncated = true;
        let pages = 0;
        const maxPages = 100;
        const maxChars = 10 * 1024 * 1024;
        while (truncated && nextOffset > 0 && pages < maxPages && fullText.length < maxChars) {
          pages += 1;
          const res = await fetch(getFileApiUrl(filePath, "read", sourceSessionId, { offset: nextOffset }, executionEngine, connectionId));
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const chunk = await res.json() as FileData;
          if (typeof chunk.content !== "string") throw new Error("Invalid file chunk");
          fullText += chunk.content;
          if (!chunk.truncated || chunk.nextOffset <= nextOffset) {
            truncated = false;
            break;
          }
          nextOffset = chunk.nextOffset;
        }
      }
      const ok = await copyTextWithLanFallback(fullText);
      setCopyStatus(ok ? "copied" : "error");
    } catch {
      setCopyStatus("error");
    }
    copyResetTimerRef.current = setTimeout(() => {
      setCopyStatus("idle");
      copyResetTimerRef.current = null;
    }, 2200);
  }, [connectionId, copyStatus, data, executionEngine, filePath, sourceSessionId]);
  const [gitDiff, setGitDiff] = useState<GitFileDiffResponse | null>(null);
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [gitDiffResolved, setGitDiffResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dirEntries, setDirEntries] = useState<Array<{ name: string; isDir: boolean; size?: number; modified?: string }> | null>(null);
  const requestedInitialDisplayMode = resolveInitialFileDisplayMode(initialState, initialDisplayMode);
  const initialWrapLines = resolveInitialWrapLines(initialState, filePath);
  const initialScrollTop = initialState?.scrollTop ?? 0;
  const initialScrollLeft = initialState?.scrollLeft ?? 0;
  const [displayMode, setDisplayMode] = useState<DisplayMode>(requestedInitialDisplayMode);
  const [wrapLines, setWrapLines] = useState(initialWrapLines);
  const [watching, setWatching] = useState(false);
  const contentRequestRef = useRef(0);
  const gitDiffRequestRef = useRef(0);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [contentBox, setContentBox] = useState<HTMLDivElement | null>(null);
  const attachContentBox = useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element;
    setContentBox(element);
  }, []);
  const diffLayout = useDiffLayout(contentBox);
  const [targetLines] = useState(initialLines);
  const autoDiffAppliedRef = useRef(false);
  const defaultPreviewEligibleRef = useRef(
    initialState === undefined && initialDisplayMode === undefined,
  );
  const scrollRestorePendingRef = useRef(true);
  const viewerStateRef = useRef<FileViewerState>({
    displayMode: requestedInitialDisplayMode,
    wrapLines: initialWrapLines,
    scrollTop: initialScrollTop,
    scrollLeft: initialScrollLeft,
  });
  const onStateChangeRef = useRef(onStateChange);
  const [selectedLineRange, setSelectedLineRange] = useState<SelectedLineRange | null>(null);

  useEffect(() => {
    const handleExcelPreviewPreferenceChange = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: unknown }>).detail;
      if (typeof detail?.enabled === "boolean") {
        setExcelPreviewEnabled(detail.enabled);
        return;
      }
      setExcelPreviewEnabled(isEnhancementPluginEnabled("excel-sheet-preview"));
    };
    const unsubscribe = subscribeEnhancementPreferences(() => {
      setExcelPreviewEnabled(isEnhancementPluginEnabled("excel-sheet-preview"));
    });
    window.addEventListener("pi:excel-sheet-preview-preferences-change", handleExcelPreviewPreferenceChange);
    return () => {
      unsubscribe();
      window.removeEventListener("pi:excel-sheet-preview-preferences-change", handleExcelPreviewPreferenceChange);
    };
  }, []);

  onStateChangeRef.current = onStateChange;

  const updateDisplayMode = useCallback((nextDisplayMode: DisplayMode) => {
    viewerStateRef.current.displayMode = nextDisplayMode;
    setDisplayMode(nextDisplayMode);
  }, []);

  const toggleWrapLines = useCallback(() => {
    setWrapLines((current) => {
      const next = !current;
      viewerStateRef.current.wrapLines = next;
      return next;
    });
  }, []);

  useEffect(() => {
    const nextState: FileViewerState = {
      displayMode: requestedInitialDisplayMode,
      wrapLines: initialWrapLines,
      scrollTop: initialScrollTop,
      scrollLeft: initialScrollLeft,
    };

    viewerStateRef.current = nextState;
    scrollRestorePendingRef.current = true;
    autoDiffAppliedRef.current = false;
    setDisplayMode(requestedInitialDisplayMode);
    setWrapLines(initialWrapLines);

    return () => {
      onStateChangeRef.current?.({ ...viewerStateRef.current });
    };
  }, [
    filePath,
    sourceSessionId,
    requestedInitialDisplayMode,
    initialWrapLines,
    initialScrollTop,
    initialScrollLeft,
  ]);

  const fetchContent = useCallback((filePath: string, offset = 0) => {
    const requestId = ++contentRequestRef.current;
    return fetch(getFileApiUrl(filePath, "read", sourceSessionId, { offset: offset || undefined }, executionEngine, connectionId))
      .then((r) => r.json())
      .then(async (d: FileData & { error?: string }) => {
        if (requestId !== contentRequestRef.current) return null;
        if (d.error === "Not a file" && offset === 0) {
          try {
            const listResp = await fetch(getFileApiUrl(filePath, "list", sourceSessionId, undefined, executionEngine, connectionId));
            const listData = await listResp.json() as { entries?: Array<{ name: string; isDir: boolean; size?: number; modified?: string }>; error?: string };
            if (requestId !== contentRequestRef.current) return null;
            if (listResp.ok && Array.isArray(listData.entries)) {
              setError(null);
              setData(null);
              setDirEntries(listData.entries);
              return null;
            }
          } catch {
            // Fall through to showing the original error
          }
        }
        if (d.error) {
          setDirEntries(null);
          setError(d.error);
          return null;
        }
        setDirEntries(null);
        setError(null);
        setData((current) => offset && current
          ? { ...d, content: current.content + d.content }
          : d);
        return d;
      })
      .catch((e) => {
        if (requestId !== contentRequestRef.current) return null;
        setDirEntries(null);
        setError(String(e));
        return null;
      });
  }, [executionEngine, connectionId, sourceSessionId]);

  const fetchGitDiff = useCallback(async (targetPath: string) => {
    const requestId = ++gitDiffRequestRef.current;
    setGitDiffLoading(true);
    if (!cwd) {
      setGitDiff(null);
      setGitDiffLoading(false);
      setGitDiffResolved(true);
      return;
    }

    try {
      const params = new URLSearchParams({ cwd, path: targetPath });
      if (sourceSessionId) params.set("sessionId", sourceSessionId);
      if (executionEngine) params.set("engine", executionEngine);
      if (connectionId && connectionId !== "legacy") params.set("connectionId", connectionId);
      const response = await fetch(`/api/git/diff?${params.toString()}`);
      const next = await response.json() as GitFileDiffResponse & { error?: string };
      if (requestId !== gitDiffRequestRef.current) return;
      setGitDiff(response.ok && next.supported && typeof next.patch === "string" ? next : null);
    } catch {
      if (requestId === gitDiffRequestRef.current) setGitDiff(null);
    } finally {
      if (requestId === gitDiffRequestRef.current) {
        setGitDiffLoading(false);
        setGitDiffResolved(true);
      }
    }
  }, [cwd, executionEngine, connectionId, sourceSessionId]);

  // Reset and load the file itself when its identity changes. Live watching is
  // managed separately so pausing it never clears the displayed content.
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setData(null);
    setDirEntries(null);
    setGitDiff(null);
    setGitDiffResolved(false);
    setWatching(false);

    fetchContent(filePath).finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
      contentRequestRef.current++;
    };
  }, [cwd, executionEngine, connectionId, fetchContent, filePath, sourceSessionId]);

  const synchronizeText = useCallback(() => {
    void fetchContent(filePath);
    void fetchGitDiff(filePath);
  }, [fetchContent, fetchGitDiff, filePath]);

  useFileWatch({
    filePath: dirEntries === null ? filePath : "",
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (_fp, reason) => {
      // The first fingerprint only establishes the baseline; the mount effect
      // already loaded the file and git diff, so refreshing here duplicated both.
      if (reason === "connected") return;
      synchronizeText();
    },
  });

  const diffReadForRef = useRef<{ key: unknown; read: typeof fetchGitDiff; path: string } | null>(null);
  useEffect(() => {
    if (!active) return;
    const seen = diffReadForRef.current;
    if (seen && seen.key === gitRefreshKey && seen.read === fetchGitDiff && seen.path === filePath) return;
    diffReadForRef.current = { key: gitRefreshKey, read: fetchGitDiff, path: filePath };
    void fetchGitDiff(filePath);
  }, [active, fetchGitDiff, filePath, gitRefreshKey]);

  useEffect(() => {
    // HTML gets the same rendered-first treatment as markdown: a generated page
    // is usually more useful viewed than read as source. Both have a preview
    // mode already; the source tab stays one click away. A restored choice or
    // explicit mode hint always wins over this default.
    if (
      defaultPreviewEligibleRef.current
      && !data?.truncated
      && (data?.language === "markdown" || data?.language === "html")
    ) {
      defaultPreviewEligibleRef.current = false;
      updateDisplayMode("preview");
    }
  }, [data?.language, data?.truncated, updateDisplayMode]);

  const hasGitDiff = gitDiff?.supported === true && typeof gitDiff.patch === "string";
  const isDeletedDiff = hasGitDiff && gitDiff.status === "deleted";

  useEffect(() => {
    if (gitDiffResolved && !hasGitDiff && displayMode === "diff") updateDisplayMode("source");
  }, [displayMode, gitDiffResolved, hasGitDiff, updateDisplayMode]);

  // Wait for the git request before restoring diff mode so the unresolved
  // placeholder cannot immediately demote it back to source.
  useEffect(() => {
    if (requestedInitialDisplayMode === "diff" && hasGitDiff && !autoDiffAppliedRef.current) {
      autoDiffAppliedRef.current = true;
      updateDisplayMode("diff");
    }
  }, [requestedInitialDisplayMode, hasGitDiff, updateDisplayMode]);

  const markdownPreview = useMemo(
    () => (data?.language === "markdown" ? normalizeDisplayMath(data.content) : ""),
    [data],
  );
  const { remarkPlugins: markdownPreviewRemarkPlugins, rehypePlugins: markdownPreviewRehypePlugins } =
    useMarkdownMathPlugins();

  const frontmatter = useMemo(
    () => (data?.language === "markdown" ? parseFrontmatter(data.content) : null),
    [data],
  );

  const viewerContent = data?.content ?? "";
  const sourceLines = useMemo(() => viewerContent.split("\n"), [viewerContent]);
  const language = data?.language ?? "text";
  const isHtml = language === "html";
  const isMarkdown = language === "markdown";
  const hasPreview = !data?.truncated && (isHtml || isMarkdown);
  const effectiveDisplayMode = isDeletedDiff ? "diff" : displayMode;
  const [fallbackDiffFiles, setFallbackDiffFiles] = useState<string[]>([]);
  useEffect(() => {
    if (diffFiles !== undefined || effectiveDisplayMode !== "diff" || !cwd) return;
    const caps = getCachedWebUserCapabilities();
    if (caps.loaded && !caps.permissions.allowGit) return;
    let cancelled = false;
    const params = new URLSearchParams({ cwd });
    if (sourceSessionId) params.set("sessionId", sourceSessionId);
    if (executionEngine) params.set("engine", executionEngine);
    if (connectionId && connectionId !== "legacy") params.set("connectionId", connectionId);
    fetch(`/api/git/status?${params.toString()}`)
      .then((res) => (res.ok ? res.json() as Promise<GitStatusResponse> : null))
      .then((status) => {
        if (!cancelled && status?.isGitRepository) {
          setFallbackDiffFiles(status.files.map((item) => item.filePath));
        }
      })
      .catch(() => {
        if (!cancelled) setFallbackDiffFiles([]);
      });
    return () => { cancelled = true; };
  }, [connectionId, cwd, diffFiles, effectiveDisplayMode, executionEngine, gitRefreshKey, sourceSessionId]);
  const diffNav = useMemo(
    () => (effectiveDisplayMode === "diff" ? resolveDiffNavigation(diffFiles ?? fallbackDiffFiles, filePath) : null),
    [diffFiles, effectiveDisplayMode, fallbackDiffFiles, filePath],
  );
  const showExcelPreview = isExcelFile && excelPreviewEnabled && !showExcelSource && effectiveDisplayMode === "source";
  const useLightweightSource = sourceLines.length > SOURCE_HIGHLIGHT_MAX_LINES
    && !(effectiveDisplayMode === "diff" && hasGitDiff)
    && !(effectiveDisplayMode === "preview" && hasPreview);
  // Render plain source first and upgrade to syntax highlighting after the
  // browser is idle, so tokenization does not block the first file paint.
  const highlightKey = `${filePath}\0${sourceSessionId ?? ""}\0${viewerContent.length}\0${viewerContent.slice(0, 32)}\0${viewerContent.slice(-32)}`;
  const [highlightReadyKey, setHighlightReadyKey] = useState<string | null>(null);
  const highlightReady = highlightReadyKey === highlightKey;
  useEffect(() => {
    if (useLightweightSource) return;
    let cancelled = false;
    const enable = () => { if (!cancelled) startTransition(() => setHighlightReadyKey(highlightKey)); };
    const idleWindow = window as unknown as {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof idleWindow.requestIdleCallback === "function") {
      const handle = idleWindow.requestIdleCallback(enable, { timeout: 250 });
      return () => { cancelled = true; idleWindow.cancelIdleCallback?.(handle); };
    }
    const timer = window.setTimeout(enable, 60);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [highlightKey, useLightweightSource]);
  // react-syntax-highlighter rebuilds every token element on each render, which
  // costs hundreds of milliseconds on large files. Cache the rendered trees so
  // unrelated re-renders (panel open/close, selection changes) reuse them as-is.
  const highlightedSource = useMemo(
    () => (
      <NativeCodeScanGuardContext.Provider value={scanGuard}>
        <SyntaxHighlighter
          PreTag={NativeCodePre}
          className={wrapLines ? "file-source-view is-wrapped" : "file-source-view"}
          language={language === "text" ? "plaintext" : language}
          style={isDark ? vscDarkPlus : vs}
          showLineNumbers
          lineNumberStyle={{
            ...FILE_LINE_NUMBER_STYLE,
          }}
          customStyle={{
            margin: 0,
            padding: 0,
            border: 0,
            background: "var(--bg)",
            ...FILE_CODE_STYLE,
            width: wrapLines ? "100%" : "max-content",
            minWidth: "100%",
            minHeight: "100%",
            overflow: "visible",
          }}
          codeTagProps={{
            ...scanGuard,
            style: {
              fontFamily: "var(--font-mono)",
              overflowWrap: wrapLines ? "anywhere" : "normal",
            },
          }}
          renderer={(rendererProps) => (
            <SourceCodeRenderer {...rendererProps} wrapLines={wrapLines} targetLines={targetLines} />
          )}
          wrapLongLines={wrapLines}
        >
          {viewerContent}
        </SyntaxHighlighter>
      </NativeCodeScanGuardContext.Provider>
    ),
    [isDark, language, scanGuard, targetLines, viewerContent, wrapLines],
  );
  const lightweightSourceLines = useMemo(
    () => (useLightweightSource || !highlightReady) ? sourceLines.map((line, lineIndex) => (
      <span
        className="file-source-line"
        data-line-number={lineIndex + 1}
        key={`source-line-${lineIndex}`}
        style={{ display: "flex", minWidth: "100%" }}
      >
        <span aria-hidden="true" style={FILE_LINE_NUMBER_STYLE}>
          {lineIndex + 1}
        </span>
        <span
          className="file-source-line-content"
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            overflowWrap: wrapLines ? "anywhere" : "normal",
            whiteSpace: wrapLines ? "pre-wrap" : "pre",
          }}
        >
          {line}
        </span>
      </span>
    )) : null,
    [sourceLines, useLightweightSource, highlightReady, wrapLines],
  );

  useEffect(() => {
    const updateSelectedLineRange = () => {
      const root = contentRef.current;
      setSelectedLineRange((current) => {
        const next = onMentionLines && displayMode === "source" && root
          ? getSelectedSourceLineRange(root, window.getSelection())
          : null;
        // Skip no-op updates: selectionchange fires continuously while dragging,
        // and a fresh-but-equal range object would re-render the whole viewer.
        if (current === null && next === null) return current;
        if (current && next && current.startLine === next.startLine && current.endLine === next.endLine) return current;
        return next;
      });
    };

    updateSelectedLineRange();
    if (!onMentionLines || displayMode !== "source") return;

    document.addEventListener("selectionchange", updateSelectedLineRange);
    return () => document.removeEventListener("selectionchange", updateSelectedLineRange);
  }, [data?.content, displayMode, onMentionLines]);

  const mentionLineRange = useCallback((lineRange: SelectedLineRange | null) => {
    if (!onMentionLines || !lineRange) return;
    onMentionLines(
      getRelativeFilePath(filePath, cwd),
      lineRange.startLine,
      lineRange.endLine,
    );
  }, [cwd, filePath, onMentionLines]);

  useEffect(() => {
    if (!onMentionLines || displayMode !== "source") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.key.toLowerCase() !== "i" || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return;

      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;

      const root = contentRef.current;
      const lineRange = root ? getSelectedSourceLineRange(root, window.getSelection()) : null;
      if (!lineRange) return;

      event.preventDefault();
      mentionLineRange(lineRange);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [displayMode, mentionLineRange, onMentionLines]);

  useLayoutEffect(() => {
    if (!scrollRestorePendingRef.current || loading) return;
    if (error && !isDeletedDiff) return;
    if (requestedInitialDisplayMode === "diff" && !gitDiffResolved) return;
    if (requestedInitialDisplayMode === "diff" && hasGitDiff && displayMode !== "diff") return;

    const content = contentRef.current;
    if (!content) return;

    if (targetLines && effectiveDisplayMode === "source") {
      if (scrollToSourceLines(content, targetLines)) {
        scrollRestorePendingRef.current = false;
        return;
      }
      if (data?.truncated) return;
    }

    content.scrollTop = viewerStateRef.current.scrollTop;
    content.scrollLeft = viewerStateRef.current.scrollLeft;
    scrollRestorePendingRef.current = false;
  }, [
    data?.content,
    data?.truncated,
    displayMode,
    effectiveDisplayMode,
    error,
    gitDiffResolved,
    hasGitDiff,
    isDeletedDiff,
    loading,
    requestedInitialDisplayMode,
    targetLines,
  ]);

  const targetLineLoaded = !targetLines || !data?.truncated || sourceLines.length > targetLines.start;
  useEffect(() => {
    if (targetLineLoaded || error || !scrollRestorePendingRef.current || loadingMore || !data?.truncated) return;
    setLoadingMore(true);
    void fetchContent(filePath, data.nextOffset).finally(() => setLoadingMore(false));
  }, [data, error, fetchContent, filePath, loadingMore, targetLineLoaded]);

  if (loading || (requestedInitialDisplayMode === "diff" && gitDiffLoading && !data)) {
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>
        {t("i18n.loading")}
      </div>
    );
  }

  if (dirEntries !== null) {
    const parentDir = getFileDirectory(filePath);
    const canGoParent = Boolean(parentDir && parentDir !== filePath && parentDir !== "/");
    return (
      <div
        className="file-viewer-shell"
        data-file-viewer-directory="true"
        style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden", position: "relative" }}
      >
        <div
          className="file-viewer-toolbar"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "5px 12px",
            borderBottom: "1px solid var(--border)",
            fontSize: 11,
            color: "var(--text-dim)",
            background: "var(--bg)",
            flexShrink: 0,
          }}
        >
          <span className="file-viewer-path" style={{ fontFamily: "var(--font-mono)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={filePath}>
            {filePath}
          </span>
          <span className="file-viewer-meta" style={{ flexShrink: 0 }}>{dirEntries.length} 项</span>
          <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            {canGoParent && onOpenFile && (
              <button
                type="button"
                className="file-viewer-mode-button"
                title={parentDir}
                onClick={() => onOpenFile(parentDir)}
              >
                上级
              </button>
            )}
            <button
              type="button"
              className="file-viewer-mode-button"
              onClick={() => { void fetchContent(filePath); }}
            >
              刷新
            </button>
          </div>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "6px 8px" }}>
          {dirEntries.length === 0 ? (
            <div style={{ padding: "24px 12px", textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
              空目录
            </div>
          ) : (
            dirEntries.map((entry) => {
              const targetPath = joinFilePath(filePath, entry.name);
              return (
                <button
                  key={`${entry.isDir ? "d" : "f"}:${entry.name}`}
                  type="button"
                  data-dir-entry={entry.name}
                  data-dir-entry-kind={entry.isDir ? "dir" : "file"}
                  onClick={() => onOpenFile?.(targetPath)}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 8px",
                    border: "none",
                    borderRadius: 6,
                    background: "transparent",
                    color: "var(--text)",
                    fontSize: 12.5,
                    textAlign: "left",
                    cursor: onOpenFile ? "pointer" : "default",
                  }}
                >
                  <span style={{ flexShrink: 0, display: "inline-flex", alignItems: "center" }}>
                    {entry.isDir ? <FolderIcon size={14} /> : getFileIcon(entry.name, 14)}
                  </span>
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {entry.name}{entry.isDir ? "/" : ""}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    );
  }

  if (error && !isDeletedDiff) {
    return (
      <FileLoadError error={error} onRetry={() => { void fetchContent(filePath); }} fill />
    );
  }

  if (!data && !isDeletedDiff) return null;

  const content = viewerContent;
  const markdownDirectory = getFileDirectory(filePath);
  const lines = sourceLines;
  const displayModes: DisplayMode[] = isDeletedDiff
    ? ["diff"]
    : [
        "source",
        ...(hasPreview ? ["preview" as const] : []),
        ...(hasGitDiff ? ["diff" as const] : []),
      ];
  const metadata = isDeletedDiff
    ? t("files.deleted")
    : `${language} · ${lines.length} lines · ${formatSize(data!.size)}`;

  return (
    <div className="file-viewer-shell" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden", position: "relative" }}>
      <div
        className="file-viewer-toolbar"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "5px 12px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span className="file-viewer-path" style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>

        <span className="file-viewer-meta" title={metadata}>{metadata}</span>
        {!isDeletedDiff && (
          <span
            title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
            aria-label={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
            className="file-viewer-live-indicator"
            style={{
              background: watching ? "#4ade80" : "var(--border)",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
        )}

        <div className="file-viewer-controls">
          {displayModes.length > 1 && (
            <div className="file-viewer-mode-switch" aria-label={t("i18n.fileViewMode")}>
              {displayModes.map((mode) => {
                const active = effectiveDisplayMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateDisplayMode(mode)}
                    title={mode === "diff" ? t("i18n.compareHead") : DISPLAY_MODE_LABELS[mode]}
                    aria-label={DISPLAY_MODE_LABELS[mode]}
                    aria-pressed={active}
                    data-file-view-mode={mode}
                    className="file-viewer-mode-button"
                    style={{
                      background: active ? "var(--bg-selected)" : "transparent",
                      color: active ? "var(--text)" : "var(--text-muted)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {renderDisplayModeContent(mode)}
                  </button>
                );
              })}
            </div>
          )}

          {diffNav && (onSelectDiffFile || onOpenFile) && (
            <div className="file-viewer-diff-nav" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                data-diff-prev-file="true"
                className="file-viewer-mode-button"
                title="上一个变更文件"
                onClick={() => (onSelectDiffFile ? onSelectDiffFile(diffNav.prevFile) : onOpenFile?.(diffNav.prevFile))}
              >
                上一变更
              </button>
              <span
                data-diff-file-index="true"
                style={{ fontSize: 11, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums", padding: "0 2px", whiteSpace: "nowrap" }}
              >
                {diffNav.displayIndex}/{diffNav.total}
              </span>
              <button
                type="button"
                data-diff-next-file="true"
                className="file-viewer-mode-button"
                title="下一个变更文件"
                onClick={() => (onSelectDiffFile ? onSelectDiffFile(diffNav.nextFile) : onOpenFile?.(diffNav.nextFile))}
              >
                下一变更
              </button>
            </div>
          )}

          {isExcelFile && excelPreviewEnabled && (
            <button
              type="button"
              className="file-viewer-mode-button pi-enh-excel-switch-btn pi-enh-excel-btn"
              data-action="toggle-source"
              data-testid="excel-source-toggle"
              aria-pressed={showExcelPreview}
              onClick={() => {
                if (showExcelPreview) {
                  setShowExcelSource(true);
                  return;
                }
                setShowExcelSource(false);
                if (effectiveDisplayMode !== "source") updateDisplayMode("source");
              }}
            >
              {showExcelPreview ? "文本源码" : "📊 表格预览"}
            </button>
          )}

        <div className="file-viewer-actions">
          {!isDeletedDiff && data && (
            <button
              type="button"
              data-file-viewer-copy="true"
              onClick={() => { void handleCopyFullSource(); }}
              disabled={copyStatus === "copying"}
              title={
                copyStatus === "copying"
                  ? "复制中…"
                  : copyStatus === "copied"
                    ? "已复制源码全文"
                    : copyStatus === "error"
                      ? "复制失败，请重试"
                      : "复制源码全文"
              }
              aria-label={
                copyStatus === "copying"
                  ? "复制中…"
                  : copyStatus === "copied"
                    ? "已复制源码全文"
                    : copyStatus === "error"
                      ? "复制失败，请重试"
                      : "复制源码全文"
              }
              className="file-viewer-icon-button"
              style={{
                color: copyStatus === "copied" ? "#4ade80" : copyStatus === "error" ? "#f87171" : undefined,
              }}
            >
              {copyStatus === "copied" ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                  <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                </svg>
              )}
            </button>
          )}
          {(onAtMention || onMentionLines) && (
              <button
                type="button"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  // Mention selected lines when a range is active (and line
                  // mention is wired up); otherwise fall back to a whole-file
                  // @mention. Same button, behavior follows the selection.
                  if (selectedLineRange && onMentionLines) {
                    mentionLineRange(selectedLineRange);
                  } else {
                    onAtMention?.(getRelativeFilePath(filePath, cwd), false);
                  }
                }}
                title={
                  selectedLineRange && onMentionLines
                    ? `${t("i18n.mentionSelectedLines")} (L${selectedLineRange.startLine}${selectedLineRange.startLine !== selectedLineRange.endLine ? `-L${selectedLineRange.endLine}` : ""})`
                    : t("files.insertPath")
                }
                aria-label={t("files.mention")}
                disabled={!onAtMention && !onMentionLines}
                className="file-viewer-icon-button"
              >
                <MentionIcon />
              </button>
            )}
            {(effectiveDisplayMode === "source" || (effectiveDisplayMode === "diff" && diffLayout === "stacked")) && (
              <>
                <button
                  type="button"
                  onClick={toggleWrapLines}
                  title={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
                  aria-label={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
                  aria-pressed={wrapLines}
                  className="file-viewer-icon-button"
                  style={{
                    background: wrapLines ? "var(--bg-selected)" : "transparent",
                    color: wrapLines ? "var(--text)" : "var(--text-muted)",
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 6h18" />
                    <path d="M3 12h15a3 3 0 1 1 0 6h-4" />
                    <path d="m16 16-2 2 2 2" />
                    <path d="M3 18h7" />
                  </svg>
                </button>
              </>
            )}
          </div>

          {!isDeletedDiff && <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />}
        </div>
      </div>

      {data?.truncated && (
        <div
          className="file-viewer-load-more"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: "5px 8px",
            border: "1px solid var(--border)",
            borderRadius: 6,
            color: "var(--text-dim)",
            fontSize: 11,
          }}
        >
          <span>{formatSize(data.nextOffset)} / {formatSize(data.size)}</span>
          <button
            type="button"
            className="file-viewer-mode-button"
            disabled={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              void fetchContent(filePath, data.nextOffset).finally(() => setLoadingMore(false));
            }}
          >
            {loadingMore ? t("i18n.loading") : t("i18n.loadMore")}
          </button>
        </div>
      )}

      {/* Content area */}
      <div
        ref={attachContentBox}
        className="file-viewer-content"
        onScroll={(event) => {
          viewerStateRef.current.scrollTop = event.currentTarget.scrollTop;
          viewerStateRef.current.scrollLeft = event.currentTarget.scrollLeft;
        }}
        style={{ flex: 1, overflow: "auto", background: "var(--bg)", paddingBottom: data?.truncated ? 48 : undefined }}
      >
        {showExcelPreview ? (
          <ExcelSheetPreview
            key={JSON.stringify([filePath, sourceSessionId ?? "", executionEngine ?? "", connectionId ?? ""])}
            filePath={filePath}
            downloadUrl={getFileApiUrl(filePath, "download", sourceSessionId, undefined, executionEngine, connectionId)}
            onShowSource={() => setShowExcelSource(true)}
          />
        ) : effectiveDisplayMode === "diff" && hasGitDiff ? (
          <DiffView
            patch={gitDiff.patch!}
            relativePath={getRelativeFilePath(filePath, cwd)}
            wrapLines={wrapLines}
            layout={diffLayout}
            canMutateHunks={Boolean(cwd) && executionEngine !== "codex"}
            onMutateHunk={async (action, hunkIndex) => {
              if (!cwd) throw new Error("工作区路径不可用");
              const response = await fetch("/api/git/hunk", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  cwd,
                  path: filePath,
                  action,
                  hunkIndex,
                  patch: gitDiff.patch,
                }),
              });
              let payload: { error?: string } | null = null;
              try {
                payload = await response.json();
              } catch {
                payload = null;
              }
              if (!response.ok) {
                throw new Error(payload?.error || `操作失败 (HTTP ${response.status})`);
              }
              await Promise.all([fetchGitDiff(filePath), fetchContent(filePath)]);
              onGitChanged?.();
            }}
            onInsertReviewPrompt={onInsertReviewPrompt}
            onSendReviewPrompt={onSendReviewPrompt}
          />
        ) : isHtml && effectiveDisplayMode === "preview" ? (
          <iframe srcDoc={content} sandbox="allow-scripts" title={t("i18n.htmlPreview")} style={{ width: "100%", height: "100%", border: "none", background: "var(--bg)" }} />
        ) : isMarkdown && effectiveDisplayMode === "preview" ? (
          <div
            className="markdown-body markdown-file-preview"
            style={{ padding: "24px 32px" }}
          >
            {frontmatter?.data && <FrontmatterCard data={frontmatter.data} />}
            <ReactMarkdown
              remarkPlugins={markdownPreviewRemarkPlugins}
              rehypePlugins={markdownPreviewRehypePlugins}
              urlTransform={markdownUrlTransform}
              components={{
                code({ className, children, ...props }) {
                  delete props.node;
                  if (isMarkdownMathCode(className)) {
                    return <code className={className} {...props} {...scanGuard}>{children}</code>;
                  }
                  const lang = className?.replace("language-", "").toLowerCase() ?? "";
                  const raw = String(children);
                  const isBlock = className?.includes("language-") || raw.includes("\n");
                  if (isBlock) {
                    if (lang === "mermaid") {
                      return <MermaidBlock code={raw.replace(/\n$/, "")} defaultPreview />;
                    }
                    if (isPlantUmlLang(lang)) {
                      return <PlantUmlBlock code={raw.replace(/\n$/, "")} lang={lang} />;
                    }
                    return <CodeBlock code={raw.replace(/\n$/, "")} lang={lang} />;
                  }
                  return (
                    <code className={className} {...props} {...scanGuard}>
                      {children}
                    </code>
                  );
                },
                pre({ children }) {
                  // Render the code block directly — CodeBlock provides its own wrapping.
                  // For non-mermaid blocks, pass through to default pre rendering.
                  return <>{children}</>;
                },
                a({ href, children, ...props }) {
                  delete props.node;
                  const linkedFile = onOpenFile
                    ? resolveLocalFileLink(href, markdownDirectory, cwd ?? markdownDirectory)
                    : null;
                  if (!linkedFile || !onOpenFile) {
                    const safeHref = sanitizeMarkdownHref(href, { allowFileScheme: false });
                    const isExternal = isExternalHttpHref(safeHref);
                    return (
                      <a
                        href={safeHref}
                        {...(isExternal ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                        {...props}
                      >
                        {children}
                      </a>
                    );
                  }

                  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
                    if (!shouldOpenLocalFileInApp(event)) return;
                    event.preventDefault();
                    onOpenFile(linkedFile.path, linkedFile.target);
                  };

                  return <a href={sanitizeMarkdownHref(href, { allowFileScheme: true })} {...props} onClick={handleClick}>{children}</a>;
                },
                img({ src, alt, ...props }) {
                  delete props.node;
                  const imagePath = typeof src === "string"
                    ? resolveLocalFileHref(src, markdownDirectory, cwd ?? markdownDirectory)
                    : null;
                  const imageSrc = imagePath
                    ? getFileApiUrl(imagePath, "read", sourceSessionId, undefined, executionEngine, connectionId)
                    : sanitizeMarkdownImageSrc(typeof src === "string" ? src : undefined);
                  // Dynamic local paths are served directly by the file API.
                  // eslint-disable-next-line @next/next/no-img-element
                  return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
                },
              }}
            >
              {markdownPreview}
            </ReactMarkdown>
          </div>
        ) : (useLightweightSource || !highlightReady) ? (
          <div
            className="file-source-view is-lightweight"
            style={{
              width: wrapLines ? "100%" : "max-content",
              minWidth: "100%",
              minHeight: "100%",
              background: "var(--bg)",
              ...FILE_CODE_STYLE,
            }}
          >
            {lightweightSourceLines}
          </div>
        ) : (
          highlightedSource
        )}
      </div>
    </div>
  );
}
