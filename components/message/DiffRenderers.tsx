"use client";

import { memo, useEffect, useMemo, useState } from "react";
import { NativeCodeScanPre } from "../NativeCodeScanPre";
import { useI18n } from "@/hooks/useI18n";
import {
  DEFAULT_CHUNK_STEP_LINES,
  DEFAULT_DIFF_CHUNK_STEP_ROWS,
  formatCompactBytes,
  sliceSplitDiffFiles,
  sliceTextChunks,
  summarizeSplitDiffFiles,
  summarizeTextPayload,
} from "@/lib/large-diff-chunks";
import { parseUnifiedPatch, type SplitDiffCell, type SplitDiffFile } from "@/lib/patch";
import { applyPatchPreviewToFiles, getApplyPatchInputText, parseApplyPatchInput } from "@/lib/apply-patch";
import { isApplyPatchToolName } from "@/lib/tool-names";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";

export const LARGE_CHUNK_BTN_STYLE: React.CSSProperties = {
  padding: "2px 8px",
  borderRadius: 5,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 11,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

export const ChunkedPreBlock = memo(function ChunkedPreBlock({
  text,
  kindLabel,
  borderTop,
  background,
  color,
  maxHeight,
  isEmpty = false,
  emptyLabel,
}: {
  text: string;
  kindLabel: string;
  borderTop: string;
  background: string;
  color: string;
  maxHeight?: number;
  isEmpty?: boolean;
  emptyLabel?: string;
}) {
  const summary = useMemo(() => summarizeTextPayload(text), [text]);
  const [visibleLines, setVisibleLines] = useState<number>(() => summary.initialVisibleLines);
  const [summaryOnly, setSummaryOnly] = useState(false);

  useEffect(() => {
    setVisibleLines(summary.initialVisibleLines);
    setSummaryOnly(false);
  }, [text, summary.initialVisibleLines]);

  const chunk = useMemo(
    () => (summary.isLarge ? sliceTextChunks(summary.lines, visibleLines, DEFAULT_CHUNK_STEP_LINES) : null),
    [summary, visibleLines],
  );
  const renderedText = isEmpty
    ? (emptyLabel ?? "")
    : (chunk ? chunk.visibleLines.join("\n") : text);

  return (
    <div style={{ borderTop, background }}>
      {summary.isLarge && !isEmpty && (
        <div
          data-large-output-summary="true"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "6px 10px",
            background: "var(--bg-panel)",
            borderBottom: "1px solid var(--border)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span>
            {kindLabel}已自动分块 · {summary.totalLines} 行 · {formatCompactBytes(summary.totalBytes)}
            {summaryOnly ? "（已折叠为摘要）" : `（已显示 ${chunk?.shownCount ?? summary.totalLines}/${summary.totalLines} 行）`}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setSummaryOnly((v) => !v)}>
              {summaryOnly ? "展开预览" : "折叠摘要"}
            </button>
            {!summaryOnly && chunk?.truncated && (
              <>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(chunk.nextVisibleCount)}>
                  继续展开 {chunk.nextStepCount} 行
                </button>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(summary.totalLines)}>
                  展开全部
                </button>
              </>
            )}
          </span>
        </div>
      )}
      {!summaryOnly && (
        <NativeCodeScanPre
          style={{
            margin: 0,
            padding: "8px 10px",
            color,
            fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.5,
            overflow: "auto",
            maxHeight,
            background,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            fontStyle: isEmpty ? "italic" : "normal",
            opacity: isEmpty ? 0.6 : 1,
          }}
        >
          {renderedText}
        </NativeCodeScanPre>
      )}
      {!summaryOnly && chunk?.truncated && (
        <div
          data-large-output-more="true"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "6px 10px",
            background: "var(--bg-panel)",
            borderTop: "1px solid var(--border)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span>剩余 {chunk.remainingCount} 行未渲染，按需分块加载避免主线程卡顿</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(chunk.nextVisibleCount)}>
              继续展开 {chunk.nextStepCount} 行
            </button>
            <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(summary.totalLines)}>
              展开全部（{summary.totalLines} 行）
            </button>
          </span>
        </div>
      )}
    </div>
  );
});

export interface ResultDiff {
  text: string;
}

export const PairedDiffResult = memo(function PairedDiffResult({ diff }: {
  diff: ResultDiff;
}) {
  return (
    <div
      style={{
        borderTop: "1px solid rgba(34,197,94,0.15)",
        background: "var(--bg)",
      }}
    >
      <SplitPatchView text={diff.text} />
    </div>
  );
});

export const SplitPatchView = memo(function SplitPatchView({ text }: { text: string }) {
  const files = useMemo(() => parseUnifiedPatch(text), [text]);
  if (!files) return <PatchTextView text={text} />;
  return <SplitFilesView files={files} />;
});

export const SplitFilesView = memo(function SplitFilesView({ files }: { files: SplitDiffFile[] }) {
  const { t } = useI18n();
  const summary = useMemo(() => summarizeSplitDiffFiles(files), [files]);
  const [visibleRowBudget, setVisibleRowBudget] = useState<number>(() => summary.initialVisibleRows);
  const [summaryCollapsed, setSummaryCollapsed] = useState(false);
  const [collapsedFiles, setCollapsedFiles] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    setVisibleRowBudget(summary.initialVisibleRows);
    setSummaryCollapsed(false);
    setCollapsedFiles(new Set());
  }, [files, summary.initialVisibleRows]);

  const showFileHeaders = files.length > 1;
  const chunk = useMemo(
    () => (summary.isLarge ? sliceSplitDiffFiles(files, visibleRowBudget, DEFAULT_DIFF_CHUNK_STEP_ROWS) : null),
    [files, summary.isLarge, visibleRowBudget],
  );

  const toggleFileCollapsed = (fileIndex: number) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(fileIndex)) next.delete(fileIndex);
      else next.add(fileIndex);
      return next;
    });
  };

  if (!summary.isLarge) {
    return (
      <div style={{ maxHeight: 560, overflowY: "auto", overflowX: "hidden", background: "var(--bg)" }}>
        {files.map((file, fileIndex) => (
          <div
            key={fileIndex}
            style={{
              minWidth: 0,
              borderTop: fileIndex === 0 ? "none" : "1px solid var(--border)",
              fontFamily: "var(--font-mono)",
              fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
              lineHeight: 1.55,
            }}
          >
            {showFileHeaders && (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                  position: "sticky",
                  top: 0,
                  zIndex: 1,
                  background: "var(--bg-panel)",
                  borderBottom: "1px solid var(--border)",
                }}
              >
                 <SplitDiffHeader title={file.oldPath || t("i18n.before")} side="left" />
                 <SplitDiffHeader title={file.newPath || t("i18n.after")} side="right" />
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" }}>
              {file.rows.map((row, rowIndex) => {
                if (row.type === "hunk") {
                  return null;
                }

                return (
                  <div key={rowIndex} style={{ display: "contents" }}>
                    <SplitDiffCellView cell={row.left} side="left" />
                    <SplitDiffCellView cell={row.right} side="right" />
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div style={{ background: "var(--bg)" }}>
      <div
        data-large-diff-summary="true"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          padding: "6px 10px",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-muted)",
        }}
      >
        <span>
          大型变更已分块 · {summary.totalFiles} 个文件 · {summary.totalRows} 行（
          <span style={{ color: "#22c55e" }}>+{summary.addedRows}</span>
          {" / "}
          <span style={{ color: "#f87171" }}>-{summary.removedRows}</span>
          ）· {formatCompactBytes(summary.totalBytes)}
          {summaryCollapsed ? " · 已折叠摘要" : ` · 已显示 ${chunk?.shownRows ?? 0}/${summary.totalRows} 行`}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setSummaryCollapsed((v) => !v)}>
            {summaryCollapsed ? "展开变更" : "折叠摘要"}
          </button>
          {!summaryCollapsed && chunk?.truncated && (
            <>
              <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleRowBudget(chunk.nextVisibleBudget)}>
                继续展开 {chunk.nextStepRows} 行
              </button>
              <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleRowBudget(summary.totalRows)}>
                展开全部
              </button>
            </>
          )}
        </span>
      </div>

      {!summaryCollapsed && chunk && (
        <div style={{ maxHeight: 560, overflowY: "auto", overflowX: "hidden", background: "var(--bg)" }}>
          {chunk.visibleFiles.map((vf) => {
            const fileCollapsed = collapsedFiles.has(vf.fileIndex);
            return (
              <div
                key={vf.fileIndex}
                style={{
                  minWidth: 0,
                  borderTop: vf.fileIndex === 0 ? "none" : "1px solid var(--border)",
                  fontFamily: "var(--font-mono)",
                  fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
                  lineHeight: 1.55,
                }}
              >
                {showFileHeaders && (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                      position: "sticky",
                      top: 0,
                      zIndex: 1,
                      background: "var(--bg-panel)",
                      borderBottom: "1px solid var(--border)",
                    }}
                  >
                    <SplitDiffHeader title={vf.file.oldPath || t("i18n.before")} side="left" />
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", minWidth: 0 }}>
                      <SplitDiffHeader title={vf.file.newPath || t("i18n.after")} side="right" />
                      <button
                        type="button"
                        onClick={() => toggleFileCollapsed(vf.fileIndex)}
                        style={{
                          marginRight: 8,
                          padding: "1px 6px",
                          borderRadius: 4,
                          border: "1px solid var(--border)",
                          background: "var(--bg)",
                          color: "var(--text-dim)",
                          fontSize: 10,
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        {fileCollapsed ? `展开 (+${vf.addedRows}/-${vf.removedRows})` : "收起"}
                      </button>
                    </div>
                  </div>
                )}

                {!fileCollapsed && (
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" }}>
                    {vf.rows.map((row, rowIndex) => {
                      if (row.type === "hunk") return null;
                      return (
                        <div key={rowIndex} style={{ display: "contents" }}>
                          <SplitDiffCellView cell={row.left} side="left" />
                          <SplitDiffCellView cell={row.right} side="right" />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {chunk.truncated && (
            <div
              data-large-diff-more="true"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
                padding: "8px 10px",
                background: "var(--bg-panel)",
                borderTop: "1px solid var(--border)",
                fontSize: 11,
                color: "var(--text-muted)",
              }}
            >
              <span>
                还有 {chunk.remainingRows} 行变更{chunk.hiddenFileCount > 0 ? `（含后续 ${chunk.hiddenFileCount} 个文件）` : ""}未渲染
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleRowBudget(chunk.nextVisibleBudget)}>
                  继续展开 {chunk.nextStepRows} 行
                </button>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleRowBudget(summary.totalRows)}>
                  展开全部（{summary.totalRows} 行）
                </button>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

const SplitDiffHeader = memo(function SplitDiffHeader({ title, side }: { title: string; side: "left" | "right" }) {
  return (
    <div
      title={title}
      style={{
        padding: "5px 10px",
        color: "var(--text-dim)",
        borderRight: side === "left" ? "1px solid var(--border)" : "none",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {title}
    </div>
  );
});

const SplitDiffCellView = memo(function SplitDiffCellView({ cell, side }: { cell: SplitDiffCell; side: "left" | "right" }) {
  const bg =
    cell.type === "added"
      ? "rgba(34,197,94,0.12)"
      : cell.type === "removed"
      ? "rgba(248,113,113,0.13)"
      : cell.type === "empty"
      ? "var(--bg-subtle)"
      : "transparent";
  const marker =
    cell.type === "added" ? "+" : cell.type === "removed" ? "-" : " ";
  const markerColor =
    cell.type === "added" ? "#22c55e" : cell.type === "removed" ? "#f87171" : "var(--text-dim)";

  return (
    <div
      style={{
        display: "flex",
        minWidth: 0,
        background: bg,
        borderRight: side === "left" ? "1px solid var(--border)" : "none",
      }}
    >
      <span
        style={{
          width: 42,
          padding: "0 6px",
          textAlign: "right",
          color: "var(--text-dim)",
          userSelect: "none",
          background: "var(--bg-panel)",
          borderRight: "1px solid var(--border)",
          flexShrink: 0,
        }}
      >
        {cell.lineNo ?? ""}
      </span>
      <span
        style={{
          width: 18,
          padding: "0 5px",
          color: markerColor,
          userSelect: "none",
          fontWeight: cell.type === "context" || cell.type === "empty" ? 400 : 700,
          flexShrink: 0,
        }}
      >
        {marker}
      </span>
      <span
        style={{
          flex: 1,
          minWidth: 0,
          padding: "0 10px 0 0",
          color: cell.type === "empty" ? "var(--text-dim)" : "var(--text)",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        {cell.text || "\u00a0"}
      </span>
    </div>
  );
});

const PatchTextView = memo(function PatchTextView({ text }: { text: string }) {
  const summary = useMemo(() => summarizeTextPayload(text, { isDiff: true }), [text]);
  const [visibleLines, setVisibleLines] = useState<number>(() => summary.initialVisibleLines);
  const [summaryCollapsed, setSummaryCollapsed] = useState(false);

  useEffect(() => {
    setVisibleLines(summary.initialVisibleLines);
    setSummaryCollapsed(false);
  }, [text, summary.initialVisibleLines]);

  const chunk = useMemo(
    () => (summary.isLarge ? sliceTextChunks(summary.lines, visibleLines, DEFAULT_CHUNK_STEP_LINES) : null),
    [summary, visibleLines],
  );
  const lines = chunk ? chunk.visibleLines : summary.lines;

  return (
    <div style={{ minWidth: 0 }}>
      {summary.isLarge && (
        <div
          data-large-diff-summary="true"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "6px 10px",
            background: "var(--bg-panel)",
            borderBottom: "1px solid var(--border)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span>
            大型补丁已分块 · {summary.totalLines} 行（
            <span style={{ color: "#22c55e" }}>+{summary.addedLines}</span>
            {" / "}
            <span style={{ color: "#f87171" }}>-{summary.removedLines}</span>
            ）· {formatCompactBytes(summary.totalBytes)}
            {summaryCollapsed ? " · 已折叠摘要" : ` · 已显示 ${chunk?.shownCount ?? summary.totalLines}/${summary.totalLines} 行`}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setSummaryCollapsed((v) => !v)}>
              {summaryCollapsed ? "展开补丁" : "折叠摘要"}
            </button>
            {!summaryCollapsed && chunk?.truncated && (
              <>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(chunk.nextVisibleCount)}>
                  继续展开 {chunk.nextStepCount} 行
                </button>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(summary.totalLines)}>
                  展开全部
                </button>
              </>
            )}
          </span>
        </div>
      )}
      {!summaryCollapsed && (
        <div style={{ maxHeight: 520, overflowY: "auto", overflowX: "hidden", fontFamily: "var(--font-mono)", fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.55, minWidth: 0 }}>
          {lines.map((line, i) => {
        const kind =
          line.startsWith("@@") ? "hunk" :
          line.startsWith("+") && !line.startsWith("+++") ? "added" :
          line.startsWith("-") && !line.startsWith("---") ? "removed" :
          "context";
        const bg =
          kind === "added" ? "rgba(34,197,94,0.12)" :
          kind === "removed" ? "rgba(248,113,113,0.13)" :
          kind === "hunk" ? "color-mix(in srgb, var(--accent) 10%, transparent)" :
          "transparent";
        const color =
          kind === "added" ? "#22c55e" :
          kind === "removed" ? "#f87171" :
          kind === "hunk" ? "var(--accent)" :
          "var(--text)";

        return (
          <div
            key={i}
            style={{
              display: "flex",
              background: bg,
              borderLeft: kind === "added"
                ? "3px solid #22c55e"
                : kind === "removed"
                ? "3px solid #f87171"
                : kind === "hunk"
                ? "3px solid var(--accent)"
                : "3px solid transparent",
            }}
          >
            <span
              style={{
                width: 48,
                padding: "0 8px",
                color: "var(--text-dim)",
                background: "var(--bg-panel)",
                borderRight: "1px solid var(--border)",
                textAlign: "right",
                userSelect: "none",
                flexShrink: 0,
              }}
            >
              {i + 1}
            </span>
            <span style={{ padding: "0 10px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", color }}>
              {line || "\u00a0"}
            </span>
          </div>
        );
      })}
          {chunk?.truncated && (
            <div
              data-large-diff-more="true"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
                padding: "8px 10px",
                background: "var(--bg-panel)",
                borderTop: "1px solid var(--border)",
                fontSize: 11,
                fontFamily: "var(--font-sans, sans-serif)",
                color: "var(--text-muted)",
              }}
            >
              <span>还有 {chunk.remainingCount} 行补丁未渲染</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(chunk.nextVisibleCount)}>
                  继续展开 {chunk.nextStepCount} 行
                </button>
                <button type="button" style={LARGE_CHUNK_BTN_STYLE} onClick={() => setVisibleLines(summary.totalLines)}>
                  展开全部（{summary.totalLines} 行）
                </button>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Split diff rows for an apply_patch-style tool call.
 *
 * Prefers parsing the V4A patch document from the call input. The extension's
 * applied result preview contains the complete old/new file with unchanged
 * lines, so it is only used as a fallback when the call input is unavailable.
 * A single call may contain several file operations — each becomes its own
 * file section.
 */
export function getApplyPatchFiles(block: ToolCallContent, result?: ToolResultMessage): SplitDiffFile[] | null {
  if (!isApplyPatchToolName(block.toolName)) return null;

  const fromInput = parseApplyPatchInput(getApplyPatchInputText(block.input, block.rawInput));
  if (fromInput) return fromInput;

  const details = result && !result.isError ? (result as ToolResultMessage & { details?: unknown }).details : undefined;
  if (isRecord(details)) {
    const fromPreview = applyPatchPreviewToFiles(details.preview);
    if (fromPreview) return fromPreview;
  }

  return null;
}

/** Header label listing the files targeted by an apply_patch call. */
export function getResultDiff(result: ToolResultMessage): ResultDiff | null {
  const details = (result as ToolResultMessage & { details?: unknown }).details;
  if (!isRecord(details)) return null;

  const patch = typeof details.patch === "string" ? details.patch : null;
  if (patch) return { text: patch };

  const diff = typeof details.diff === "string" ? details.diff : null;
  if (diff) return { text: diff };

  return null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
