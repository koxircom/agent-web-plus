"use client";

import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getRelativeFilePath } from "@/lib/file-paths";
import { parseUnifiedPatch, type SplitDiffCell, type SplitDiffCellType, type SplitDiffRow } from "@/lib/patch";
import type { GitFileDiffResponse } from "@/lib/git-types";
import { FILE_CODE_STYLE, FILE_LINE_NUMBER_STYLE } from "./viewer-shared";

type DiffLine = {
  type: "unchanged" | "removed" | "added";
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
};

type DiffLayout = "split" | "stacked";
const SPLIT_DIFF_MIN_WIDTH = 520;

export function useDiffLayout(box: HTMLElement | null): DiffLayout {
  const [layout, setLayout] = useState<DiffLayout>("stacked");
  useLayoutEffect(() => {
    if (!box) return;
    const update = () => {
      if (box.clientWidth === 0) return;
      setLayout(box.clientWidth >= SPLIT_DIFF_MIN_WIDTH ? "split" : "stacked");
    };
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
            color: "var(--accent-contrast)",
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
        background: "color-mix(in srgb, var(--accent) 8%, transparent)",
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
    const lineKey = commentable ? `${hunk.index}:${commentSide}:${cell.lineNo}` : "";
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
            ? `${hunk.index}:old:${row.left.lineNo}`
            : "";
          const rightKey = row.right.type !== "empty" && row.right.lineNo !== null
            ? `${hunk.index}:new:${row.right.lineNo}`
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
                  key={`comment-${k}-${ri}`}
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
                  key={`editor-${k}-${ri}`}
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
      setCommentsByKey((prev) => {
        const next: Record<string, DiffReviewComment> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (v.hunkIndex === hunkIndex) continue;
          if (v.hunkIndex > hunkIndex) {
            const shiftedHunkIndex = v.hunkIndex - 1;
            const shiftedKey = `${shiftedHunkIndex}:${v.side}:${v.lineNo}`;
            next[shiftedKey] = { ...v, key: shiftedKey, hunkIndex: shiftedHunkIndex };
          } else {
            next[k] = v;
          }
        }
        return next;
      });
      setActiveDraft((prev) => {
        if (!prev || prev.hunkIndex === hunkIndex) return null;
        if (prev.hunkIndex > hunkIndex) {
          const shiftedHunkIndex = prev.hunkIndex - 1;
          return {
            ...prev,
            key: `${shiftedHunkIndex}:${prev.side}:${prev.lineNo}`,
            hunkIndex: shiftedHunkIndex,
          };
        }
        return prev;
      });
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
                color: "var(--accent-contrast)",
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
                  const lineKey = `${hunk.index}:${side}:${lineNo}`;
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
                    <div key={`${lineKey}:${li}`}>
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
