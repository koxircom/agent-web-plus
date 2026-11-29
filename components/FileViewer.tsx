"use client";

import { useFileWatch } from "@/lib/file-watch-client";

import { useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo, type CSSProperties, type MouseEvent } from "react";
import dynamic from "next/dynamic";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-async-light";
import renderSyntaxNode from "react-syntax-highlighter/dist/esm/create-element";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import vscDarkPlus from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";
import ReactMarkdown from "react-markdown";
import { useTheme } from "@/hooks/useTheme";
import { NativeCodeScanGuardContext, useNativeCodeScanGuard } from "@/hooks/useNativeCodeScanGuard";
import {
  DOCX_PREVIEW_MAX_BYTES,
  getFileExt,
  isAudioPath,
  isDocumentPreviewPath,
  isImagePath,
  isVideoPath,
} from "@/lib/file-types";
import { getFileApiUrl, getFileDirectory, getFileName, getRelativeFilePath, normalizeFilePathSlashes } from "@/lib/file-paths";
import { resolveLocalFileHref, resolveLocalFileLink, shouldOpenLocalFileInApp, type FileLineRange, type FileLinkTarget } from "@/lib/file-links";
import { ExcelSheetPreview } from "./ExcelSheetPreview";
import { parseFrontmatter } from "@/lib/frontmatter";
import { isMarkdownMathCode, markdownUrlTransform, normalizeDisplayMath } from "@/lib/markdown-math";
import { CodeBlock, MermaidBlock, NativeCodePre } from "./MermaidBlock";
import { useMarkdownMathPlugins } from "./useMarkdownMathPlugins";
import { FrontmatterCard } from "./FrontmatterCard";
import { parseUnifiedPatch, type SplitDiffCell, type SplitDiffCellType, type SplitDiffRow } from "@/lib/patch";
import type { GitFileDiffResponse, GitStatusResponse } from "@/lib/git-types";
import { useI18n } from "@/hooks/useI18n";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { loadNativeReadonlyImageGallery } from "@/lib/image-capabilities";
import {
  resolveInitialFileDisplayMode,
  resolveInitialWrapLines,
  type FileViewerDisplayMode as DisplayMode,
  type FileViewerState,
} from "@/lib/file-viewer-state";

const PdfViewer = dynamic(() => import("./PdfViewer"), { ssr: false, loading: () => <div role="status" style={{ padding: 16 }}>正在加载 PDF 阅读器…</div> });

export type { FileViewerState } from "@/lib/file-viewer-state";

interface Props {
  filePath: string;
  cwd?: string;
  sourceSessionId?: string | null;
  executionEngine?: "pi" | "codex";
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
}

function FileLoadError({ error, onRetry, fill = false }: { error: string; onRetry: () => void; fill?: boolean }) {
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

const IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT = "pi:image-dblclick-preview-preferences-change";

function isEligibleFileImagePreview(img: HTMLImageElement | null): img is HTMLImageElement {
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

interface FileData {
  content: string;
  language: string;
  size: number;
  nextOffset: number;
  truncated: boolean;
}

type ExcelPreviewWindow = Window & {
  __PI_ENH_IS_PLUGIN_ENABLED__?: (pluginId: string) => boolean;
};

const SOURCE_HIGHLIGHT_MAX_LINES = 1_000;
const DISPLAY_MODE_LABELS: Record<DisplayMode, string> = {
  source: "Source",
  preview: "Preview",
  diff: "Diff",
};

const FILE_CODE_STYLE: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  lineHeight: 1.6,
};

const FILE_LINE_NUMBER_STYLE: CSSProperties = {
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

export { getFileApiUrl } from "@/lib/file-paths";

function DownloadLink({
  filePath,
  sourceSessionId,
  executionEngine,
  connectionId,
}: {
  filePath: string;
  sourceSessionId?: string | null;
  executionEngine?: "pi" | "codex";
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

type DiffLine = {
  type: "unchanged" | "removed" | "added";
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type DiffLayout = "split" | "stacked";
const SPLIT_DIFF_MIN_WIDTH = 520;

function useDiffLayout(box: HTMLElement | null): DiffLayout {
  const [layout, setLayout] = useState<DiffLayout>("stacked");
  useLayoutEffect(() => {
    if (!box) return;
    const update = () => setLayout(box.clientWidth >= SPLIT_DIFF_MIN_WIDTH ? "split" : "stacked");
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);
  return layout;
}

type DiffRow = Extract<SplitDiffRow, { type: "line" }>;

interface DiffHunkBlock {
  index: number;
  header: string;
  rows: DiffRow[];
}

export interface DiffReviewComment {
  key: string;
  hunkIndex: number;
  side: "old" | "new";
  lineNo: number;
  snippetLines: string[];
  comment: string;
}

interface ActiveCommentDraft {
  key: string;
  hunkIndex: number;
  side: "old" | "new";
  lineNo: number;
  snippetLines: string[];
  initialText: string;
}

export function groupDiffHunks(patch: string): DiffHunkBlock[] {
  const files = parseUnifiedPatch(patch);
  if (!files) return [];
  const hunks: DiffHunkBlock[] = [];
  let current: DiffHunkBlock | null = null;
  for (const file of files) {
    for (const row of file.rows) {
      if (row.type === "hunk") {
        if (row.text.startsWith("@@ ")) {
          current = { index: hunks.length, header: row.text, rows: [] };
          hunks.push(current);
        }
        continue;
      }
      if (!current) {
        current = { index: hunks.length, header: "@@", rows: [] };
        hunks.push(current);
      }
      current.rows.push(row);
    }
  }
  return hunks;
}

export function buildDiffReviewPrompt(
  relativePath: string,
  comments: readonly DiffReviewComment[],
): string {
  const items = comments.map((item, idx) => {
    const lineLabel = item.side === "old" ? `旧版 L${item.lineNo}` : `L${item.lineNo}`;
    return [
      `${idx + 1}. \`${relativePath}:${lineLabel}\``,
      `   批注：${item.comment}`,
      "   ```diff",
      ...item.snippetLines.map((line) => `   ${line}`),
      "   ```",
    ].join("\n");
  });
  return [
    `请根据以下针对 \`${relativePath}\` 的 Diff 审阅批注进行修改：`,
    "",
    ...items,
  ].join("\n");
}

function hunkRowsToDiffLines(rows: readonly DiffRow[]): DiffLine[] {
  return rows.flatMap((row): DiffLine[] => {
    if (row.left.type === "context" && row.right.type === "context") {
      return [{
        type: "unchanged",
        text: row.right.text,
        oldLineNo: row.left.lineNo,
        newLineNo: row.right.lineNo,
      }];
    }
    const lines: DiffLine[] = [];
    if (row.left.type === "removed") {
      lines.push({
        type: "removed",
        text: row.left.text,
        oldLineNo: row.left.lineNo,
        newLineNo: null,
      });
    }
    if (row.right.type === "added") {
      lines.push({
        type: "added",
        text: row.right.text,
        oldLineNo: null,
        newLineNo: row.right.lineNo,
      });
    }
    return lines;
  });
}

function diffChangeBackground(type: SplitDiffCellType): string {
  return type === "added"
    ? "rgba(0,200,80,0.12)"
    : type === "removed"
    ? "rgba(240,60,60,0.14)"
    : type === "empty"
    ? "var(--bg-subtle)"
    : "transparent";
}

function diffChangeBorder(type: SplitDiffCellType): string {
  return type === "added"
    ? "3px solid #4ade80"
    : type === "removed"
    ? "3px solid #f87171"
    : "3px solid transparent";
}

const DIFF_ACTION_BTN_STYLE: CSSProperties = {
  padding: "2px 8px",
  borderRadius: 4,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 11,
  cursor: "pointer",
  lineHeight: 1.4,
};

function DiffHunkHeaderBar({
  hunk,
  canMutate,
  busyAction,
  onHunkAction,
  gridSpan = false,
}: {
  hunk: DiffHunkBlock;
  canMutate: boolean;
  busyAction: { index: number; action: "accept" | "reject" } | null;
  onHunkAction: (action: "accept" | "reject", hunkIndex: number) => void;
  gridSpan?: boolean;
}) {
  const isBusy = busyAction !== null;
  const isThisAccepting = busyAction?.index === hunk.index && busyAction.action === "accept";
  const isThisRejecting = busyAction?.index === hunk.index && busyAction.action === "reject";

  return (
    <div
      className="file-diff-hunk-header"
      data-diff-hunk-index={hunk.index}
      style={{
        ...(gridSpan ? { gridColumn: "1 / -1" } : {}),
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        padding: "4px 12px",
        background: "var(--bg-panel)",
        borderTop: "1px solid var(--border)",
        borderBottom: "1px solid var(--border)",
        fontSize: 11,
        color: "var(--text-dim)",
        fontFamily: "var(--font-mono)",
      }}
    >
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={hunk.header}>
        {hunk.header}
      </span>
      {canMutate && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            data-diff-hunk-accept={String(hunk.index)}
            disabled={isBusy}
            onClick={() => onHunkAction("accept", hunk.index)}
            style={{
              ...DIFF_ACTION_BTN_STYLE,
              color: "#4ade80",
              borderColor: "rgba(74, 222, 128, 0.35)",
              opacity: isBusy ? 0.6 : 1,
            }}
          >
            {isThisAccepting ? "处理中…" : "接受此块"}
          </button>
          <button
            type="button"
            data-diff-hunk-reject={String(hunk.index)}
            disabled={isBusy}
            onClick={() => onHunkAction("reject", hunk.index)}
            style={{
              ...DIFF_ACTION_BTN_STYLE,
              color: "#f87171",
              borderColor: "rgba(248, 113, 113, 0.35)",
              opacity: isBusy ? 0.6 : 1,
            }}
          >
            {isThisRejecting ? "处理中…" : "撤销此块"}
          </button>
        </div>
      )}
    </div>
  );
}

function DiffCommentEditorBox({
  draft,
  onSave,
  onCancel,
  gridSpan = false,
}: {
  draft: ActiveCommentDraft;
  onSave: (text: string) => void;
  onCancel: () => void;
  gridSpan?: boolean;
}) {
  const [text, setText] = useState(draft.initialText);
  return (
    <div
      data-diff-comment-editor="true"
      style={{
        ...(gridSpan ? { gridColumn: "1 / -1" } : {}),
        padding: "8px 12px",
        background: "var(--bg-panel)",
        borderTop: "1px solid var(--border)",
        borderBottom: "1px solid var(--border)",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div style={{ fontSize: 11, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        行内批注 · {draft.side === "old" ? `旧版 L${draft.lineNo}` : `L${draft.lineNo}`}
      </div>
      <textarea
        autoFocus
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && text.trim()) {
            e.preventDefault();
            onSave(text.trim());
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder="输入针对此行的审阅批注…"
        aria-label="审阅批注内容"
        style={{
          width: "100%",
          padding: "6px 8px",
          borderRadius: 4,
          border: "1px solid var(--border)",
          background: "var(--bg)",
          color: "var(--text)",
          fontSize: 12,
          fontFamily: "var(--font-sans)",
          resize: "vertical",
        }}
      />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
        <button type="button" onClick={onCancel} style={DIFF_ACTION_BTN_STYLE}>
          取消
        </button>
        <button
          type="button"
          disabled={!text.trim()}
          onClick={() => {
            if (text.trim()) onSave(text.trim());
          }}
          style={{
            ...DIFF_ACTION_BTN_STYLE,
            background: "var(--accent)",
            color: "#fff",
            borderColor: "var(--accent)",
            opacity: text.trim() ? 1 : 0.5,
          }}
        >
          保存批注
        </button>
      </div>
    </div>
  );
}

function DiffCommentCard({
  comment,
  onEdit,
  onDelete,
  gridSpan = false,
}: {
  comment: DiffReviewComment;
  onEdit: () => void;
  onDelete: () => void;
  gridSpan?: boolean;
}) {
  return (
    <div
      data-diff-comment-item="true"
      style={{
        ...(gridSpan ? { gridColumn: "1 / -1" } : {}),
        padding: "6px 12px",
        background: "rgba(59, 130, 246, 0.08)",
        borderLeft: "3px solid var(--accent)",
        borderTop: "1px solid var(--border)",
        borderBottom: "1px solid var(--border)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "space-between",
        gap: 10,
        fontSize: 12,
        fontFamily: "var(--font-sans)",
      }}
    >
      <div style={{ minWidth: 0, flex: 1 }}>
        <span style={{ fontSize: 11, color: "var(--text-dim)", fontFamily: "var(--font-mono)", marginRight: 8 }}>
          批注 · {comment.side === "old" ? `旧版 L${comment.lineNo}` : `L${comment.lineNo}`}
        </span>
        <span style={{ color: "var(--text)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {comment.comment}
        </span>
      </div>
      <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
        <button type="button" onClick={onEdit} style={DIFF_ACTION_BTN_STYLE}>
          编辑
        </button>
        <button type="button" onClick={onDelete} style={{ ...DIFF_ACTION_BTN_STYLE, color: "#f87171" }}>
          删除
        </button>
      </div>
    </div>
  );
}

interface DiffViewProps {
  patch: string;
  relativePath: string;
  wrapLines?: boolean;
  layout?: DiffLayout;
  canMutateHunks?: boolean;
  onMutateHunk?: (action: "accept" | "reject", hunkIndex: number) => Promise<void>;
  onInsertReviewPrompt?: (prompt: string) => void;
  onSendReviewPrompt?: (prompt: string) => Promise<void> | void;
}

function SplitDiffHunkRows({
  hunks,
  canMutate,
  busyAction,
  onHunkAction,
  commentsByKey,
  activeDraft,
  onOpenDraft,
  onSaveDraft,
  onCancelDraft,
  onDeleteComment,
}: {
  hunks: DiffHunkBlock[];
  canMutate: boolean;
  busyAction: { index: number; action: "accept" | "reject" } | null;
  onHunkAction: (action: "accept" | "reject", hunkIndex: number) => void;
  commentsByKey: Record<string, DiffReviewComment>;
  activeDraft: ActiveCommentDraft | null;
  onOpenDraft: (draft: ActiveCommentDraft) => void;
  onSaveDraft: (text: string) => void;
  onCancelDraft: () => void;
  onDeleteComment: (key: string) => void;
}) {
  const buildSplitSnippet = (hunk: DiffHunkBlock, ri: number, side: "old" | "new"): string[] => {
    const start = Math.max(0, ri - 1);
    const end = Math.min(hunk.rows.length - 1, ri + 1);
    const out: string[] = [];
    for (let i = start; i <= end; i += 1) {
      const r = hunk.rows[i];
      if (side === "old" && r.left.type !== "empty") {
        const p = r.left.type === "removed" ? "-" : " ";
        out.push(`${p}${r.left.text}`);
      } else if (side === "new" && r.right.type !== "empty") {
        const p = r.right.type === "added" ? "+" : " ";
        out.push(`${p}${r.right.text}`);
      }
    }
    return out;
  };

  const renderCell = (
    cell: SplitDiffCell,
    side: "left" | "right",
    hunk: DiffHunkBlock,
    ri: number,
    key: string,
  ) => {
    const commentSide: "old" | "new" = side === "left" ? "old" : "new";
    const commentable = cell.type !== "empty" && cell.lineNo !== null;
    const lineKey = commentable ? `${hunk.index}:${commentSide}:${cell.lineNo}:${ri}` : "";
    const openLineComment = () => {
      if (!commentable || cell.lineNo === null) return;
      onOpenDraft({
        key: lineKey,
        hunkIndex: hunk.index,
        side: commentSide,
        lineNo: cell.lineNo,
        snippetLines: buildSplitSnippet(hunk, ri, commentSide),
        initialText: commentsByKey[lineKey]?.comment ?? "",
      });
    };

    return (
      <div
        key={key}
        className="file-diff-line"
        style={{
          display: "flex",
          minWidth: 0,
          background: diffChangeBackground(cell.type),
          borderLeft: diffChangeBorder(cell.type),
          borderRight: side === "left" ? "1px solid var(--border)" : undefined,
        }}
      >
        <span style={FILE_LINE_NUMBER_STYLE}>{cell.lineNo ?? ""}</span>
        {commentable ? (
          <button
            type="button"
            data-diff-comment-trigger="true"
            title="点击添加行内批注"
            aria-label={`为第 ${cell.lineNo} 行添加批注`}
            onClick={openLineComment}
            style={{
              border: "none",
              background: "transparent",
              color: commentsByKey[lineKey] ? "var(--accent)" : "var(--text-dim)",
              cursor: "pointer",
              padding: "0 4px",
              fontSize: 11,
              flexShrink: 0,
            }}
          >
            +
          </button>
        ) : (
          <span style={{ width: 16, flexShrink: 0 }} />
        )}
        <span
          style={{
            minWidth: 16,
            padding: "0 6px",
            color: cell.type === "added" ? "#4ade80" : cell.type === "removed" ? "#f87171" : "var(--text-dim)",
            userSelect: "none",
            flexShrink: 0,
            fontWeight: 600,
          }}
        >
          {cell.type === "added" ? "+" : cell.type === "removed" ? "-" : " "}
        </span>
        <span
          className="file-diff-line-content"
          onClick={commentable ? openLineComment : undefined}
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            padding: "0 8px 0 0",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            color: "var(--text)",
            cursor: commentable ? "pointer" : "default",
          }}
        >
          {cell.text || "\u00a0"}
        </span>
      </div>
    );
  };

  return (
    <div
      className="file-diff-view is-split"
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
        ...FILE_CODE_STYLE,
      }}
    >
      {hunks.flatMap((hunk) => [
        <DiffHunkHeaderBar
          key={`hunk-hdr-${hunk.index}`}
          hunk={hunk}
          canMutate={canMutate}
          busyAction={busyAction}
          onHunkAction={onHunkAction}
          gridSpan
        />,
        ...hunk.rows.flatMap((row, ri) => {
          const leftKey = row.left.type !== "empty" && row.left.lineNo !== null
            ? `${hunk.index}:old:${row.left.lineNo}:${ri}`
            : "";
          const rightKey = row.right.type !== "empty" && row.right.lineNo !== null
            ? `${hunk.index}:new:${row.right.lineNo}:${ri}`
            : "";
          const rowNodes = [
            renderCell(row.left, "left", hunk, ri, `${hunk.index}-${ri}-left`),
            renderCell(row.right, "right", hunk, ri, `${hunk.index}-${ri}-right`),
          ];
          for (const k of [leftKey, rightKey]) {
            if (!k) continue;
            if (commentsByKey[k] && activeDraft?.key !== k) {
              const saved = commentsByKey[k];
              rowNodes.push(
                <DiffCommentCard
                  key={`comment-${k}`}
                  comment={saved}
                  gridSpan
                  onEdit={() => onOpenDraft({
                    key: saved.key,
                    hunkIndex: saved.hunkIndex,
                    side: saved.side,
                    lineNo: saved.lineNo,
                    snippetLines: saved.snippetLines,
                    initialText: saved.comment,
                  })}
                  onDelete={() => onDeleteComment(saved.key)}
                />,
              );
            }
            if (activeDraft?.key === k) {
              rowNodes.push(
                <DiffCommentEditorBox
                  key={`editor-${k}`}
                  draft={activeDraft}
                  gridSpan
                  onSave={onSaveDraft}
                  onCancel={onCancelDraft}
                />,
              );
            }
          }
          return rowNodes;
        }),
      ])}
    </div>
  );
}

function DiffView({
  patch,
  relativePath,
  wrapLines = false,
  layout = "stacked",
  canMutateHunks = false,
  onMutateHunk,
  onInsertReviewPrompt,
  onSendReviewPrompt,
}: DiffViewProps) {
  const { t } = useI18n();
  const hunks = useMemo(() => groupDiffHunks(patch), [patch]);
  const [busyAction, setBusyAction] = useState<{ index: number; action: "accept" | "reject" } | null>(null);
  const [hunkError, setHunkError] = useState<string | null>(null);
  const [hunkNotice, setHunkNotice] = useState<string | null>(null);
  const [commentsByKey, setCommentsByKey] = useState<Record<string, DiffReviewComment>>({});
  const [activeDraft, setActiveDraft] = useState<ActiveCommentDraft | null>(null);
  const [sendingReview, setSendingReview] = useState(false);

  useEffect(() => {
    setCommentsByKey({});
    setActiveDraft(null);
    setHunkError(null);
    setHunkNotice(null);
  }, [relativePath]);

  const hasChanges = hunks.some((hunk) =>
    hunk.rows.some((row) => row.left.type !== "context" || row.right.type !== "context"),
  );
  if (!hasChanges) {
    return (
      <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {t("i18n.noChanges")}
      </div>
    );
  }

  const handleHunkAction = async (action: "accept" | "reject", hunkIndex: number) => {
    if (!onMutateHunk || busyAction) return;
    setBusyAction({ index: hunkIndex, action });
    setHunkError(null);
    setHunkNotice(null);
    try {
      await onMutateHunk(action, hunkIndex);
      setHunkNotice(action === "accept" ? `已暂存第 ${hunkIndex + 1} 个代码块` : `已撤销第 ${hunkIndex + 1} 个代码块`);
      if (action === "reject") {
        setCommentsByKey((prev) => {
          const next: Record<string, DiffReviewComment> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (v.hunkIndex !== hunkIndex) next[k] = v;
          }
          return next;
        });
        setActiveDraft((prev) => (prev?.hunkIndex === hunkIndex ? null : prev));
      }
    } catch (error) {
      setHunkError(error instanceof Error ? error.message : "操作代码块失败");
    } finally {
      setBusyAction(null);
    }
  };

  const commentsList = Object.values(commentsByKey);

  const handleSaveDraft = (text: string) => {
    if (!activeDraft) return;
    setCommentsByKey((prev) => ({
      ...prev,
      [activeDraft.key]: {
        key: activeDraft.key,
        hunkIndex: activeDraft.hunkIndex,
        side: activeDraft.side,
        lineNo: activeDraft.lineNo,
        snippetLines: activeDraft.snippetLines,
        comment: text,
      },
    }));
    setActiveDraft(null);
  };

  const handleDeleteComment = (key: string) => {
    setCommentsByKey((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleSendReview = async () => {
    if (commentsList.length === 0 || sendingReview) return;
    const prompt = buildDiffReviewPrompt(relativePath, commentsList);
    if (!onSendReviewPrompt) {
      onInsertReviewPrompt?.(prompt);
      return;
    }
    setSendingReview(true);
    setHunkError(null);
    try {
      await onSendReviewPrompt(prompt);
      setCommentsByKey({});
      setActiveDraft(null);
      setHunkNotice("已将 Diff 审阅批注发送给 Agent");
    } catch (error) {
      setHunkError(error instanceof Error ? error.message : "发送审阅批注失败");
    } finally {
      setSendingReview(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", minWidth: "100%" }}>
      {commentsList.length > 0 && (
        <div
          data-diff-review-bar="true"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "6px 12px",
            background: "var(--bg-panel)",
            borderBottom: "1px solid var(--border)",
            fontSize: 12,
          }}
        >
          <span style={{ color: "var(--text)", fontWeight: 500 }}>
            已添加 {commentsList.length} 条批注
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              onClick={() => {
                setCommentsByKey({});
                setActiveDraft(null);
              }}
              style={DIFF_ACTION_BTN_STYLE}
            >
              清空批注
            </button>
            {onInsertReviewPrompt && (
              <button
                type="button"
                onClick={() => onInsertReviewPrompt(buildDiffReviewPrompt(relativePath, commentsList))}
                style={DIFF_ACTION_BTN_STYLE}
              >
                插入到输入框
              </button>
            )}
            <button
              type="button"
              data-diff-send-review="true"
              disabled={sendingReview}
              onClick={() => void handleSendReview()}
              style={{
                ...DIFF_ACTION_BTN_STYLE,
                background: "var(--accent)",
                color: "#fff",
                borderColor: "var(--accent)",
                opacity: sendingReview ? 0.6 : 1,
              }}
            >
              {sendingReview ? "发送中…" : "发送给 Agent 修改"}
            </button>
          </div>
        </div>
      )}

      {hunkError && (
        <div
          role="alert"
          data-diff-hunk-error="true"
          style={{
            padding: "6px 12px",
            background: "rgba(240, 60, 60, 0.14)",
            borderBottom: "1px solid rgba(248, 113, 113, 0.4)",
            color: "#f87171",
            fontSize: 12,
          }}
        >
          {hunkError}
        </div>
      )}

      {hunkNotice && !hunkError && (
        <div
          role="status"
          data-diff-hunk-notice="true"
          style={{
            padding: "5px 12px",
            background: "rgba(0, 200, 80, 0.1)",
            borderBottom: "1px solid rgba(74, 222, 128, 0.3)",
            color: "#4ade80",
            fontSize: 12,
          }}
        >
          {hunkNotice}
        </div>
      )}

      {layout === "split" ? (
        <SplitDiffHunkRows
          hunks={hunks}
          canMutate={canMutateHunks}
          busyAction={busyAction}
          onHunkAction={(action, idx) => void handleHunkAction(action, idx)}
          commentsByKey={commentsByKey}
          activeDraft={activeDraft}
          onOpenDraft={setActiveDraft}
          onSaveDraft={handleSaveDraft}
          onCancelDraft={() => setActiveDraft(null)}
          onDeleteComment={handleDeleteComment}
        />
      ) : (
        <div
          className="file-diff-view"
          style={{
            width: wrapLines ? "100%" : "max-content",
            minWidth: "100%",
            ...FILE_CODE_STYLE,
          }}
        >
          {hunks.map((hunk) => {
            const lines = hunkRowsToDiffLines(hunk.rows);
            return (
              <div key={`hunk-${hunk.index}`}>
                <DiffHunkHeaderBar
                  hunk={hunk}
                  canMutate={canMutateHunks}
                  busyAction={busyAction}
                  onHunkAction={(action, idx) => void handleHunkAction(action, idx)}
                />
                {lines.map((line, li) => {
                  const bg =
                    line.type === "added"
                      ? "rgba(0,200,80,0.12)"
                      : line.type === "removed"
                      ? "rgba(240,60,60,0.14)"
                      : "transparent";
                  const prefix = line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
                  const prefixColor =
                    line.type === "added" ? "#4ade80" : line.type === "removed" ? "#f87171" : "var(--text-dim)";
                  const side: "old" | "new" = line.type === "removed" ? "old" : "new";
                  const lineNo = (line.type === "removed" ? line.oldLineNo : line.newLineNo) ?? 0;
                  const lineKey = `${hunk.index}:${side}:${lineNo}:${li}`;
                  const openLineComment = () => {
                    const start = Math.max(0, li - 1);
                    const end = Math.min(lines.length - 1, li + 1);
                    const snippetLines = lines.slice(start, end + 1).map((item) => {
                      const p = item.type === "added" ? "+" : item.type === "removed" ? "-" : " ";
                      return `${p}${item.text}`;
                    });
                    setActiveDraft({
                      key: lineKey,
                      hunkIndex: hunk.index,
                      side,
                      lineNo,
                      snippetLines,
                      initialText: commentsByKey[lineKey]?.comment ?? "",
                    });
                  };
                  const savedComment = commentsByKey[lineKey];

                  return (
                    <div key={lineKey}>
                      <div
                        className="file-diff-line"
                        style={{
                          display: "flex",
                          minWidth: "100%",
                          background: bg,
                          borderLeft: line.type === "added"
                            ? "3px solid #4ade80"
                            : line.type === "removed"
                            ? "3px solid #f87171"
                            : "3px solid transparent",
                        }}
                      >
                        <span style={FILE_LINE_NUMBER_STYLE}>
                          {line.type === "removed" ? line.oldLineNo : line.newLineNo}
                        </span>
                        <button
                          type="button"
                          data-diff-comment-trigger="true"
                          title="点击添加行内批注"
                          aria-label={`为第 ${lineNo} 行添加批注`}
                          onClick={openLineComment}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: savedComment ? "var(--accent)" : "var(--text-dim)",
                            cursor: "pointer",
                            padding: "0 4px",
                            fontSize: 11,
                            flexShrink: 0,
                          }}
                        >
                          +
                        </button>
                        <span
                          style={{
                            minWidth: 16,
                            padding: "0 6px",
                            color: prefixColor,
                            userSelect: "none",
                            flexShrink: 0,
                            fontWeight: 600,
                          }}
                        >
                          {prefix}
                        </span>
                        <span
                          className="file-diff-line-content"
                          onClick={openLineComment}
                          style={{
                            flexShrink: wrapLines ? 1 : 0,
                            minWidth: 0,
                            padding: "0 8px 0 0",
                            whiteSpace: wrapLines ? "pre-wrap" : "pre",
                            overflowWrap: wrapLines ? "anywhere" : "normal",
                            color: "var(--text)",
                            cursor: "pointer",
                          }}
                        >
                          {line.text || "\u00a0"}
                        </span>
                      </div>
                      {savedComment && activeDraft?.key !== lineKey && (
                        <DiffCommentCard
                          comment={savedComment}
                          onEdit={openLineComment}
                          onDelete={() => handleDeleteComment(lineKey)}
                        />
                      )}
                      {activeDraft?.key === lineKey && (
                        <DiffCommentEditorBox
                          draft={activeDraft}
                          onSave={handleSaveDraft}
                          onCancel={() => setActiveDraft(null)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export { DiffView };

function useIsPageVisible(): boolean {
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

function ImageViewer({ filePath, cwd, sourceSessionId, executionEngine, connectionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const isPageVisible = useIsPageVisible();
  const [imagePreviewEnabled, setImagePreviewEnabled] = useState(() => isEnhancementPluginEnabled("image-dblclick-preview"));
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [imagePreviewEligible, setImagePreviewEligible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ key: string; src: string; alt: string } | null>(null);
  const [previewLoadFailed, setPreviewLoadFailed] = useState(false);
  const [Gallery, setGallery] = useState<typeof import("./NativeReadonlyImageGallery").NativeReadonlyImageGallery | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const previewTriggerRef = useRef<HTMLButtonElement>(null);
  const syncRequestRef = useRef(0);
  const previewKey = JSON.stringify([filePath, sourceSessionId ?? null, executionEngine ?? null, connectionId ?? null]);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    const syncFromRuntime = (event: Event) => {
      const enabled = (event as CustomEvent<{ enabled?: unknown }>).detail?.enabled;
      setImagePreviewEnabled(typeof enabled === "boolean" ? enabled : isEnhancementPluginEnabled("image-dblclick-preview"));
    };
    const syncFromStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== "pi-enh-settings-v1" && event.key !== "pi-enh-plugin-image-dblclick-preview") return;
      setImagePreviewEnabled(isEnhancementPluginEnabled("image-dblclick-preview"));
    };

    window.addEventListener(IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT, syncFromRuntime);
    window.addEventListener("storage", syncFromStorage);
    setImagePreviewEnabled(isEnhancementPluginEnabled("image-dblclick-preview"));
    return () => {
      window.removeEventListener(IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT, syncFromRuntime);
      window.removeEventListener("storage", syncFromStorage);
    };
  }, []);

  useEffect(() => {
    setBust(0);
    setSize(null);
    setNaturalSize(null);
    setImagePreviewEligible(false);
    setError(null);
    setWatching(false);
    setPreview(null);
    setPreviewLoadFailed(false);
    return () => { syncRequestRef.current++; };
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  useEffect(() => {
    if (!imagePreviewEnabled) setPreview(null);
  }, [imagePreviewEnabled]);

  useEffect(() => {
    if (!preview || preview.key !== previewKey || Gallery) return;
    let cancelled = false;
    const cancelPending = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
    };
    document.addEventListener("keydown", cancelPending);
    loadNativeReadonlyImageGallery().then(module => {
      if (!cancelled) setGallery(() => module.NativeReadonlyImageGallery);
    }).catch(() => {
      if (!cancelled) { setPreview(null); setPreviewLoadFailed(true); }
    });
    return () => { cancelled = true; document.removeEventListener("keydown", cancelPending); };
  }, [preview, previewKey, Gallery]);

  const openImagePreview = (event: MouseEvent<HTMLButtonElement>) => {
    const enabled = isEnhancementPluginEnabled("image-dblclick-preview");
    setImagePreviewEnabled(enabled);
    if (!enabled || event.detail > 1) return;

    const image = imageRef.current;
    if (!isEligibleFileImagePreview(image)) return;
    const currentSrc = image.currentSrc || image.src || image.getAttribute("src") || "";
    const alt = image.alt || "图片预览";
    setPreviewLoadFailed(false);
    setPreview({ key: previewKey, src: currentSrc, alt });
  };

  const synchronizeImage = useCallback(() => {
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((response) => response.json())
      .then((next: { size?: number; error?: string }) => {
        if (requestId !== syncRequestRef.current) return;
        if (next.error) {
          setError(next.error);
          return;
        }
        if (typeof next.size === "number") setSize(next.size);
        setNaturalSize(null);
        setError(null);
        setBust((value) => value + 1);
      })
      .catch((nextError) => {
        if (requestId === syncRequestRef.current) setError(String(nextError));
      });
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  useFileWatch({
    filePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (fp) => {
      if (!fp.exists) {
        setError("File deleted");
        setWatching(false);
        return;
      }
      synchronizeImage();
    },
  });

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  const formatSizeStr = size != null ? formatSize(size) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "image"}</span>
        {naturalSize && <span>{naturalSize.w} × {naturalSize.h}</span>}
        {formatSizeStr && <span>{formatSizeStr}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "#4ade80" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "#4ade80" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />
      </div>
      <div
        data-pi-native-file-image-stage="true"
        style={{
          flex: 1,
          overflow: "auto",
          background: "var(--bg-panel)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
          backgroundImage:
            "linear-gradient(45deg, var(--bg) 25%, transparent 25%), linear-gradient(-45deg, var(--bg) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg) 75%), linear-gradient(-45deg, transparent 75%, var(--bg) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
        }}
      >
        {error ? (
          <FileLoadError error={error} onRetry={synchronizeImage} />
        ) : (
          <button
            ref={previewTriggerRef}
            type="button"
            data-pi-native-file-image-preview="true"
            aria-haspopup="dialog"
            aria-expanded={Boolean(preview && preview.key === previewKey)}
            aria-busy={Boolean(preview && preview.key === previewKey && !Gallery)}
            aria-label={`${t("chat.previewImage")}: ${getFileName(filePath)}`}
            aria-disabled={!imagePreviewEnabled || !imagePreviewEligible}
            tabIndex={imagePreviewEnabled && imagePreviewEligible ? 0 : -1}
            title={imagePreviewEnabled && imagePreviewEligible ? "点击全屏预览" : undefined}
            onClick={openImagePreview}
            style={{
              display: "inline-flex",
              minWidth: 0,
              minHeight: 0,
              maxWidth: "100%",
              maxHeight: "100%",
              padding: 0,
              border: "none",
              background: "transparent",
              cursor: imagePreviewEnabled && imagePreviewEligible ? "zoom-in" : "default",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={imageRef}
              src={src}
              alt={filePath}
              className={imagePreviewEnabled && imagePreviewEligible ? "pi-enh-dblclick-zoomable" : undefined}
              title={imagePreviewEnabled && imagePreviewEligible ? "点击全屏预览" : undefined}
              onLoad={(e) => {
                const img = e.currentTarget;
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                setImagePreviewEligible(isEligibleFileImagePreview(img));
              }}
              onError={() => {
                setImagePreviewEligible(false);
                setError("Failed to load image");
              }}
              style={{
                maxWidth: "100%",
                maxHeight: "100%",
                objectFit: "contain",
                boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
              }}
            />
          </button>
        )}
      </div>
      {preview && preview.key === previewKey && Gallery && <Gallery items={[{ src: preview.src, alt: preview.alt }]} initialIndex={0} triggerRef={previewTriggerRef} onClose={() => setPreview(null)} />}
      {previewLoadFailed && <span role="alert">图片预览加载失败，请重试</span>}
    </div>
  );
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const totalSeconds = Math.round(seconds);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function AudioViewer({ filePath, cwd, sourceSessionId, executionEngine, connectionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const isPageVisible = useIsPageVisible();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);
    return () => { syncRequestRef.current++; };
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  const synchronizeAudio = useCallback(() => {
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((response) => response.json())
      .then((next: { size?: number; error?: string }) => {
        if (requestId !== syncRequestRef.current) return;
        if (next.error) {
          setError(next.error);
          return;
        }
        if (typeof next.size === "number") setSize(next.size);
        setDuration(null);
        setError(null);
        setBust((value) => value + 1);
      })
      .catch((nextError) => {
        if (requestId === syncRequestRef.current) setError(String(nextError));
      });
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  useFileWatch({
    filePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (fp) => {
      if (!fp.exists) {
        setError("File deleted");
        setWatching(false);
        return;
      }
      synchronizeAudio();
    },
  });

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "audio"}</span>
        {duration != null && <span>{formatDuration(duration)}</span>}
        {size != null && <span>{formatSize(size)}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "#4ade80" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "#4ade80" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />
      </div>
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
        }}
      >
        <div style={{ width: "min(680px, 100%)" }}>
          {error && (
            <FileLoadError error={error} onRetry={synchronizeAudio} />
          )}
          <audio
            key={src}
            controls
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError("Failed to load audio")}
            style={{ width: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}

function VideoViewer({ filePath, cwd, sourceSessionId, executionEngine, connectionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const isPageVisible = useIsPageVisible();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);
    return () => { syncRequestRef.current++; };
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  const synchronizeVideo = useCallback(() => {
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((response) => response.json())
      .then((next: { size?: number; error?: string }) => {
        if (requestId !== syncRequestRef.current) return;
        if (next.error) {
          setError(next.error);
          return;
        }
        if (typeof next.size === "number") setSize(next.size);
        setDuration(null);
        setError(null);
        setBust((value) => value + 1);
      })
      .catch((nextError) => {
        if (requestId === syncRequestRef.current) setError(String(nextError));
      });
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  useFileWatch({
    filePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (fp) => {
      if (!fp.exists) {
        setError("File deleted");
        setWatching(false);
        return;
      }
      synchronizeVideo();
    },
  });

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "video"}</span>
        {duration != null && <span>{formatDuration(duration)}</span>}
        {size != null && <span>{formatSize(size)}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "#4ade80" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "#4ade80" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />
      </div>
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
          minHeight: 0,
        }}
      >
        <div style={{ width: "min(960px, 100%)", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: 0 }}>
          {error && (
            <FileLoadError error={error} onRetry={synchronizeVideo} />
          )}
          <video
            key={src}
            controls
            playsInline
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError("Failed to load video")}
            style={{ maxWidth: "100%", maxHeight: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}

function DocumentViewer({ filePath, cwd, sourceSessionId, executionEngine, connectionId, initialPage, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const isPageVisible = useIsPageVisible();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);

  const ext = getFileExt(filePath);
  const isPdf = ext === "pdf";
  const previewUrl = isPdf
    ? `${getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId)}`
    : getFileApiUrl(filePath, "preview", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  useEffect(() => {
    setBust(0);
    setSize(null);
    setError(null);
    setWatching(false);

    let active = true;
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((r) => r.json())
      .then((d: { size?: number; error?: string }) => {
        if (!active || requestId !== syncRequestRef.current) return;
        if (d.error) setError(d.error);
        if (typeof d.size === "number") {
          setSize(d.size);
          if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
            setError("DOCX too large for preview (>10MB)");
          }
        }
      })
      .catch((nextError) => {
        if (active && requestId === syncRequestRef.current) setError(String(nextError));
      });

    return () => {
      active = false;
      syncRequestRef.current++;
    };
  }, [executionEngine, connectionId, filePath, isPdf, sourceSessionId]);

  const synchronizeDocument = useCallback(() => {
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((r) => r.json())
      .then((d: { size?: number; error?: string }) => {
        if (requestId !== syncRequestRef.current) return;
        if (d.error) {
          setError(d.error);
          return;
        }
        if (typeof d.size === "number") {
          setSize(d.size);
          if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
            setError("DOCX too large for preview (>10MB)");
            return;
          }
        }
        setError(null);
        setBust((value) => value + 1);
      })
      .catch((nextError) => {
        if (requestId === syncRequestRef.current) setError(String(nextError));
      });
  }, [executionEngine, connectionId, filePath, isPdf, sourceSessionId]);

  useFileWatch({
    filePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (fp) => {
      if (!fp.exists) {
        setError("File deleted");
        setWatching(false);
        return;
      }
      synchronizeDocument();
    },
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext === "docx" ? "docx preview" : "pdf"}</span>
        {size != null && <span>{formatSize(size)}</span>}
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "#4ade80" : "var(--text-dim)", flexShrink: 0 }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "#4ade80" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0, background: "var(--bg-panel)" }}>
        {error ? (
          <FileLoadError error={error} onRetry={synchronizeDocument} fill />
        ) : isPdf ? (
          <PdfViewer key={`${executionEngine}:${sourceSessionId}:${filePath}`} url={previewUrl} initialPage={initialPage} />
        ) : (
          <iframe
            key={previewUrl}
            src={previewUrl}
            sandbox="allow-same-origin"
            title={t("i18n.previewFile", { file: getFileName(filePath) })}
            style={{ width: "100%", height: "100%", border: "none", background: "#eef1f5" }}
          />
        )}
      </div>
    </div>
  );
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
  watchEnabled = true,
}: Props) {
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
}: Props) {
  const isPageVisible = useIsPageVisible();
  const { isDark } = useTheme();
  const scanGuard = useNativeCodeScanGuard();
  const { t } = useI18n();
  const isExcelFile = /\.(xlsx|xls|csv|tsv)$/i.test(filePath);
  const [excelPreviewEnabled, setExcelPreviewEnabled] = useState(() => {
    if (typeof window === "undefined") return false;
    const isPluginEnabled = (window as ExcelPreviewWindow).__PI_ENH_IS_PLUGIN_ENABLED__;
    return typeof isPluginEnabled === "function" && isPluginEnabled("excel-sheet-preview");
  });
  const [showExcelSource, setShowExcelSource] = useState(false);
  const [data, setData] = useState<FileData | null>(null);
  const [gitDiff, setGitDiff] = useState<GitFileDiffResponse | null>(null);
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [gitDiffResolved, setGitDiffResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
      const isPluginEnabled = (window as ExcelPreviewWindow).__PI_ENH_IS_PLUGIN_ENABLED__;
      setExcelPreviewEnabled(typeof isPluginEnabled === "function" && isPluginEnabled("excel-sheet-preview"));
    };
    window.addEventListener("pi:excel-sheet-preview-preferences-change", handleExcelPreviewPreferenceChange);
    return () => window.removeEventListener("pi:excel-sheet-preview-preferences-change", handleExcelPreviewPreferenceChange);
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
      .then((d: FileData & { error?: string }) => {
        if (requestId !== contentRequestRef.current) return null;
        if (d.error) {
          setError(d.error);
          return null;
        }
        setError(null);
        setData((current) => offset && current
          ? { ...d, content: current.content + d.content }
          : d);
        return d;
      })
      .catch((e) => {
        if (requestId !== contentRequestRef.current) return null;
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
    filePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (_fp) => {
      synchronizeText();
    },
  });

  useEffect(() => {
    void fetchGitDiff(filePath);
  }, [fetchGitDiff, filePath, gitRefreshKey]);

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
    () => useLightweightSource ? sourceLines.map((line, lineIndex) => (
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
    [sourceLines, useLightweightSource, wrapLines],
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
                    title={mode === "diff" ? t("i18n.compareHead") : undefined}
                    aria-pressed={active}
                    className="file-viewer-mode-button"
                    style={{
                      background: active ? "var(--bg-selected)" : "transparent",
                      color: active ? "var(--text)" : "var(--text-muted)",
                    }}
                  >
                    {DISPLAY_MODE_LABELS[mode]}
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
                    return <a href={href} {...props}>{children}</a>;
                  }

                  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
                    if (!shouldOpenLocalFileInApp(event)) return;
                    event.preventDefault();
                    onOpenFile(linkedFile.path, linkedFile.target);
                  };

                  return <a href={href} {...props} onClick={handleClick}>{children}</a>;
                },
                img({ src, alt, ...props }) {
                  delete props.node;
                  const imagePath = typeof src === "string"
                    ? resolveLocalFileHref(src, markdownDirectory, cwd ?? markdownDirectory)
                    : null;
                  const imageSrc = imagePath
                    ? getFileApiUrl(imagePath, "read", sourceSessionId, undefined, executionEngine, connectionId)
                    : src;
                  // Dynamic local paths are served directly by the file API.
                  // eslint-disable-next-line @next/next/no-img-element
                  return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
                },
              }}
            >
              {markdownPreview}
            </ReactMarkdown>
          </div>
        ) : useLightweightSource ? (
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
