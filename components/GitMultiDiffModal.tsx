"use client";

import { Component, Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  invalidateGitDiffBundleCache,
  readCachedGitDiffBundle,
  writeCachedGitDiffBundle,
} from "@/lib/modal-data-prefetch";
import { listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import { GitDeliveryPanel } from "./GitDeliveryPanel";
import {
  buildMultiDiffReviewPrompt,
  type GitDiffBundleFile,
  type GitDiffBundleResult,
  type GitDiffBundleScope,
} from "@/lib/git-delivery-logic";
import {
  createDiffAnnotationId,
  formatDiffAnnotationsPrompt,
  parseUnifiedDiffLines,
  type DiffAnnotation,
  type DiffLineSide,
  type ParsedDiffLine,
} from "@/lib/diff-annotations";
import styles from "./GitMultiDiffModal.module.css";

export interface GitMultiDiffModalProps {
  open: boolean;
  cwd: string;
  refreshToken: number;
  onClose: () => void;
  onDeliveryComplete: () => void;
  onReviewWithAi?: (prompt: string) => void;
  onSendAnnotations?: (prompt: string) => void;
  initialBundle?: GitDiffBundleResult | null;
  initialAnnotations?: DiffAnnotation[];
}

interface AnnotationDraft {
  filePath: string;
  lineNumber: number;
  side: DiffLineSide;
  lineContent: string;
  comment: string;
}

const STATUS_META: Record<string, { badge: string; color: string }> = {
  added: { badge: "A", color: "#4ade80" },
  untracked: { badge: "??", color: "#4ade80" },
  modified: { badge: "M", color: "#fbbf24" },
  deleted: { badge: "D", color: "#f87171" },
  renamed: { badge: "R", color: "var(--accent)" },
};

function isImeComposingEvent(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return Boolean(event.nativeEvent.isComposing || event.keyCode === 229);
}

function lineSideTag(side: DiffLineSide): string {
  if (side === "add") return "+新增";
  if (side === "del") return "-删除";
  return "上下文";
}

const EMPTY_FILE_ANNOTATIONS = new Map<string, DiffAnnotation[]>();

interface DiffCodeStreamProps {
  file: GitDiffBundleFile;
  annotationsByKey: ReadonlyMap<string, DiffAnnotation[]>;
  activeDraft: AnnotationDraft | null;
  editingAnnotationId: string | null;
  editingComment: string;
  onStartDraft: (filePath: string, line: ParsedDiffLine) => void;
  onDraftChange: (comment: string) => void;
  onSaveDraft: () => void;
  onCancelDraft: () => void;
  onStartEdit: (ann: DiffAnnotation) => void;
  onEditChange: (comment: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDeleteAnnotation: (id: string) => void;
}

function annotationKey(filePath: string, side: DiffLineSide, lineNumber: number): string {
  return `${filePath}::${side}:${lineNumber}`;
}

const DiffCodeStream = memo(function DiffCodeStream({
  file,
  annotationsByKey,
  activeDraft,
  editingAnnotationId,
  editingComment,
  onStartDraft,
  onDraftChange,
  onSaveDraft,
  onCancelDraft,
  onStartEdit,
  onEditChange,
  onSaveEdit,
  onCancelEdit,
  onDeleteAnnotation,
}: DiffCodeStreamProps) {
  const parsedLines = useMemo(() => (file.diff ? parseUnifiedDiffLines(file.diff) : []), [file.diff]);

  if (!file.diff) {
    return (
      <div style={{ padding: "10px 12px", color: "var(--text-dim)", fontSize: 12 }}>
        {file.binary ? "二进制文件已修改，无文本差异预览。" : "无文本行变更（仅文件模式或空变更）。"}
      </div>
    );
  }

  return (
    <div className={styles.diffStream}>
      {parsedLines.map((line) => {
        const annotatable = line.side !== null && line.displayLineNumber !== null;
        const key = annotatable ? annotationKey(file.filePath, line.side!, line.displayLineNumber!) : "";
        const lineAnnotations = annotatable ? annotationsByKey.get(key) ?? [] : [];
        const isDraftTarget =
          annotatable &&
          activeDraft !== null &&
          activeDraft.filePath === file.filePath &&
          activeDraft.side === line.side &&
          activeDraft.lineNumber === line.displayLineNumber;

        const rowClass = [
          styles.diffRow,
          annotatable ? styles.diffRowInteractive : "",
          line.kind === "add"
            ? styles.diffRowAdd
            : line.kind === "del"
              ? styles.diffRowDel
              : line.kind === "hunk"
                ? styles.diffRowHunk
                : line.kind === "meta"
                  ? styles.diffRowMeta
                  : styles.diffRowCtx,
          isDraftTarget || lineAnnotations.length > 0 ? styles.diffRowSelected : "",
        ]
          .filter(Boolean)
          .join(" ");

        const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : line.kind === "ctx" ? " " : "";
        const displayText = line.kind === "add" || line.kind === "del" || line.kind === "ctx" ? `${prefix}${line.content}` : line.raw;

        return (
          <Fragment key={line.index}>
            <div
              className={rowClass}
              data-diff-line={annotatable ? `${line.side}:${line.displayLineNumber}` : undefined}
              onClick={
                annotatable
                  ? () => onStartDraft(file.filePath, line)
                  : undefined
              }
            >
              <span className={styles.gutter}>
                {annotatable ? (
                  <button
                    type="button"
                    className={`${styles.addBtn} ${isDraftTarget ? styles.addBtnActive : ""}`}
                    data-diff-annotate-trigger={`${line.side}:${line.displayLineNumber}`}
                    aria-label={`为第 ${line.displayLineNumber} 行添加批注`}
                    title="添加行批注"
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartDraft(file.filePath, line);
                    }}
                  >
                    +
                  </button>
                ) : (
                  <span style={{ width: 18, display: "inline-block" }} aria-hidden="true" />
                )}
                <span className={styles.lineNum}>{line.oldLine ?? ""}</span>
                <span className={styles.lineNum}>{line.newLine ?? ""}</span>
              </span>
              <span className={styles.lineText}>{displayText || " "}</span>
            </div>

            {(lineAnnotations.length > 0 || isDraftTarget) && (
              <div className={styles.inlineSlot} onClick={(e) => e.stopPropagation()}>
                {lineAnnotations.map((ann) => {
                  const isEditing = editingAnnotationId === ann.id;
                  return (
                    <div key={ann.id} className={styles.annotationCard} data-diff-annotation-id={ann.id}>
                      <div className={styles.annotationMeta}>
                        <span className={styles.annotationBadge}>
                          L{ann.lineNumber} · {lineSideTag(ann.side)}
                        </span>
                        <div className={styles.annotationActionRow}>
                          {!isEditing && (
                            <button
                              type="button"
                              className={styles.miniBtn}
                              data-diff-annotation-edit={ann.id}
                              onClick={() => onStartEdit(ann)}
                            >
                              编辑
                            </button>
                          )}
                          <button
                            type="button"
                            className={`${styles.miniBtn} ${styles.miniBtnDanger}`}
                            data-diff-annotation-delete={ann.id}
                            onClick={() => onDeleteAnnotation(ann.id)}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                      {isEditing ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
                          <textarea
                            className={styles.composerTextarea}
                            value={editingComment}
                            autoFocus
                            aria-label="编辑行批注"
                            onChange={(e) => onEditChange(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                onCancelEdit();
                                return;
                              }
                              if (e.key === "Enter" && !e.shiftKey && !isImeComposingEvent(e)) {
                                e.preventDefault();
                                onSaveEdit();
                              }
                            }}
                          />
                          <div className={styles.composerFooter}>
                            <span>Enter 保存 · Esc 取消</span>
                            <div className={styles.composerButtons}>
                              <button type="button" className={styles.cancelBtn} onClick={onCancelEdit}>
                                取消
                              </button>
                              <button
                                type="button"
                                className={styles.saveBtn}
                                disabled={!editingComment.trim()}
                                onClick={onSaveEdit}
                              >
                                保存
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className={styles.annotationBody}>{ann.comment}</div>
                      )}
                    </div>
                  );
                })}

                {isDraftTarget && activeDraft && (
                  <div className={styles.composerBox} data-diff-annotation-composer="true">
                    <textarea
                      className={styles.composerTextarea}
                      value={activeDraft.comment}
                      autoFocus
                      placeholder={`批注第 ${activeDraft.lineNumber} 行修改意见… (Enter 保存，Esc 取消)`}
                      aria-label={`第 ${activeDraft.lineNumber} 行批注输入框`}
                      onChange={(e) => onDraftChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          onCancelDraft();
                          return;
                        }
                        if (e.key === "Enter" && !e.shiftKey && !isImeComposingEvent(e)) {
                          e.preventDefault();
                          onSaveDraft();
                        }
                      }}
                    />
                    <div className={styles.composerFooter}>
                      <span>L{activeDraft.lineNumber} · {lineSideTag(activeDraft.side)} · Shift+Enter 换行</span>
                      <div className={styles.composerButtons}>
                        <button
                          type="button"
                          className={styles.cancelBtn}
                          data-diff-annotation-cancel="true"
                          onClick={onCancelDraft}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className={styles.saveBtn}
                          data-diff-annotation-save="true"
                          disabled={!activeDraft.comment.trim()}
                          onClick={onSaveDraft}
                        >
                          保存批注
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
});

class GitMultiDiffErrorBoundary extends Component<
  { onClose: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("GitMultiDiffModal render error:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="多文件代码 Diff 审阅与交付"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1050,
          background: "rgba(0, 0, 0, 0.55)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
        }}
      >
        <div
          role="alert"
          style={{
            padding: "16px 20px",
            borderRadius: 16,
            border: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text)",
            fontSize: 12,
            display: "flex",
            alignItems: "center",
            gap: 12,
          }}
        >
          <span>多文件 Diff 视图渲染失败，请重试。</span>
          <button
            type="button"
            onClick={() => {
              this.setState({ failed: false });
              this.props.onClose();
            }}
            style={{
              height: 26,
              padding: "0 10px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-hover)",
              color: "var(--text)",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            关闭
          </button>
        </div>
      </div>
    );
  }
}

export function GitMultiDiffModal(props: GitMultiDiffModalProps) {
  if (!props.open) return null;
  return (
    <GitMultiDiffErrorBoundary onClose={props.onClose}>
      <GitMultiDiffModalInner {...props} />
    </GitMultiDiffErrorBoundary>
  );
}

function GitMultiDiffModalInner({
  open,
  cwd,
  refreshToken,
  onClose,
  onDeliveryComplete,
  onReviewWithAi,
  onSendAnnotations,
  initialBundle = null,
  initialAnnotations = [],
}: GitMultiDiffModalProps) {
  const [initialSeed] = useState(() => {
    if (initialBundle) return { scope: initialBundle.scope, bundle: initialBundle };
    const workingHit = cwd ? readCachedGitDiffBundle(cwd, "working") : null;
    if (workingHit) {
      if (workingHit.totalFiles === 0 && workingHit.aheadOfDefaultCount > 0 && workingHit.baseRef) {
        const branchHit = readCachedGitDiffBundle(cwd, "branch");
        if (branchHit) return { scope: "branch" as GitDiffBundleScope, bundle: branchHit };
      }
      return { scope: "working" as GitDiffBundleScope, bundle: workingHit };
    }
    return null;
  });
  const [scope, setScope] = useState<GitDiffBundleScope>(() => initialSeed?.scope ?? "working");
  const [bundle, setBundle] = useState<GitDiffBundleResult | null>(() => initialSeed?.bundle ?? initialBundle);
  const bundleRef = useRef<GitDiffBundleResult | null>(initialSeed?.bundle ?? initialBundle);
  bundleRef.current = bundle;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const [annotations, setAnnotations] = useState<DiffAnnotation[]>(initialAnnotations);
  const [activeDraft, setActiveDraft] = useState<AnnotationDraft | null>(null);
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [editingComment, setEditingComment] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const loadBundle = useCallback(async (targetScope: GitDiffBundleScope, allowAutoBranchFallback = false) => {
    if (!cwd) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const cachedScopeHit = readCachedGitDiffBundle(cwd, targetScope);
    if (cachedScopeHit && bundleRef.current?.scope !== targetScope) {
      setBundle(cachedScopeHit);
    }
    if (!cachedScopeHit && (!bundleRef.current || bundleRef.current.scope !== targetScope)) {
      setLoading(true);
    }
    setError(null);
    try {
      const params = new URLSearchParams({ cwd, scope: targetScope });
      const res = await fetch(`/api/git/diff-bundle?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as { bundle?: GitDiffBundleResult; error?: string };
      if (!res.ok) {
        throw new Error(data.error || `加载多文件 Diff 失败 (${res.status})`);
      }
      if (data.bundle) {
        writeCachedGitDiffBundle(cwd, targetScope, data.bundle);
        // When opening with a clean working tree on a branch ahead of main, switch smoothly to branch review.
        if (
          allowAutoBranchFallback &&
          targetScope === "working" &&
          data.bundle.totalFiles === 0 &&
          data.bundle.aheadOfDefaultCount > 0 &&
          data.bundle.baseRef
        ) {
          setScope("branch");
          void loadBundle("branch", false);
          return;
        }
        setBundle(data.bundle);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "加载 Diff 失败");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [cwd]);

  useEffect(() => {
    if (!open || !cwd) return;
    if (initialBundle) return;
    void loadBundle(scope, true);
    return () => abortRef.current?.abort();
  }, [open, cwd, refreshToken, scope, loadBundle, initialBundle]);

  const hasInlineEditorRef = useRef(false);
  hasInlineEditorRef.current = Boolean(activeDraft || editingAnnotationId);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = () => {
    if (hasInlineEditorRef.current) {
      setActiveDraft(null);
      setEditingAnnotationId(null);
      setEditingComment("");
      return;
    }
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    return listenForStackedDialogEscape(document, () => onCloseRef.current());
  }, [open]);

  const annotationsByFileAndKey = useMemo(() => {
    const byFile = new Map<string, Map<string, DiffAnnotation[]>>();
    for (const ann of annotations) {
      let fileMap = byFile.get(ann.filePath);
      if (!fileMap) {
        fileMap = new Map<string, DiffAnnotation[]>();
        byFile.set(ann.filePath, fileMap);
      }
      const k = annotationKey(ann.filePath, ann.side, ann.lineNumber);
      const list = fileMap.get(k);
      if (list) list.push(ann);
      else fileMap.set(k, [ann]);
    }
    return byFile;
  }, [annotations]);

  const editingAnnotationFilePath = useMemo(() => {
    if (!editingAnnotationId) return null;
    return annotations.find((ann) => ann.id === editingAnnotationId)?.filePath ?? null;
  }, [annotations, editingAnnotationId]);

  const handleDraftChange = useCallback((comment: string) => {
    setActiveDraft((prev) => (prev ? { ...prev, comment } : prev));
  }, []);

  const handleCancelDraft = useCallback(() => {
    setActiveDraft(null);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingAnnotationId(null);
    setEditingComment("");
  }, []);

  const annotationCountByFile = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ann of annotations) {
      counts.set(ann.filePath, (counts.get(ann.filePath) ?? 0) + 1);
    }
    return counts;
  }, [annotations]);

  const handleStartDraft = useCallback((filePath: string, line: ParsedDiffLine) => {
    if (!line.side || line.displayLineNumber === null) return;
    setEditingAnnotationId(null);
    setEditingComment("");
    setActiveDraft((prev) => {
      if (
        prev &&
        prev.filePath === filePath &&
        prev.side === line.side &&
        prev.lineNumber === line.displayLineNumber
      ) {
        return prev;
      }
      return {
        filePath,
        lineNumber: line.displayLineNumber!,
        side: line.side!,
        lineContent: line.content,
        comment: "",
      };
    });
  }, []);

  const handleSaveDraft = useCallback(() => {
    if (!activeDraft) return;
    const trimmed = activeDraft.comment.trim();
    if (!trimmed) return;
    setAnnotations((prev) => [
      ...prev,
      {
        id: createDiffAnnotationId(),
        filePath: activeDraft.filePath,
        lineNumber: activeDraft.lineNumber,
        side: activeDraft.side,
        lineContent: activeDraft.lineContent,
        comment: trimmed,
        createdAt: Date.now(),
      },
    ]);
    setActiveDraft(null);
  }, [activeDraft]);

  const handleStartEdit = useCallback((ann: DiffAnnotation) => {
    setActiveDraft(null);
    setEditingAnnotationId(ann.id);
    setEditingComment(ann.comment);
  }, []);

  const handleSaveEdit = useCallback(() => {
    if (!editingAnnotationId) return;
    const trimmed = editingComment.trim();
    if (!trimmed) return;
    setAnnotations((prev) =>
      prev.map((item) => (item.id === editingAnnotationId ? { ...item, comment: trimmed } : item)),
    );
    setEditingAnnotationId(null);
    setEditingComment("");
  }, [editingAnnotationId, editingComment]);

  const handleDeleteAnnotation = useCallback((id: string) => {
    setAnnotations((prev) => prev.filter((item) => item.id !== id));
    if (editingAnnotationId === id) {
      setEditingAnnotationId(null);
      setEditingComment("");
    }
  }, [editingAnnotationId]);

  const sendAnnotationsCallback = onSendAnnotations ?? onReviewWithAi;
  const handleSendAnnotations = useCallback(() => {
    if (!sendAnnotationsCallback || annotations.length === 0) return;
    const prompt = formatDiffAnnotationsPrompt(annotations, {
      branch: bundle?.branch,
      scope,
      baseRef: bundle?.baseRef,
    });
    if (!prompt) return;
    sendAnnotationsCallback(prompt);
    setAnnotations([]);
    setActiveDraft(null);
    setEditingAnnotationId(null);
    setEditingComment("");
    onClose();
  }, [sendAnnotationsCallback, annotations, bundle?.branch, bundle?.baseRef, scope, onClose]);

  const filteredFiles = useMemo(() => {
    const files = bundle?.files ?? [];
    const q = filterText.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.filePath.toLowerCase().includes(q));
  }, [bundle?.files, filterText]);

  const gitFilesShim = useMemo(
    () =>
      (bundle?.files ?? []).map((f) => ({
        filePath: f.filePath,
        status: (f.status === "untracked" ? "untracked" : f.status === "added" ? "added" : f.status === "deleted" ? "deleted" : f.status === "renamed" ? "renamed" : "modified") as "modified" | "added" | "deleted" | "untracked" | "renamed",
        code: (f.status === "untracked" ? "U" : f.status === "added" ? "A" : f.status === "deleted" ? "D" : f.status === "renamed" ? "R" : "M") as "R" | "C" | "A" | "D" | "M" | "U",
        indexStatus: " ",
        worktreeStatus: "M",
      })),
    [bundle?.files],
  );

  if (!open) return null;

  const allCollapsed = filteredFiles.length > 0 && filteredFiles.every((f) => collapsedFiles[f.filePath]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="多文件代码 Diff 审阅与交付"
      data-git-multi-diff-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1050,
        background: "rgba(0, 0, 0, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        style={{
          width: "min(1120px, 100%)",
          height: "min(88vh, 860px)",
          borderRadius: 16,
          border: "1px solid var(--border)",
          background: "var(--bg-panel)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 20px 60px rgba(0, 0, 0, 0.45)",
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            padding: "10px 14px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
          }}
        >
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>
            代码审阅 · 多文件 Diff
          </span>
          {bundle?.branch && (
            <span
              style={{
                padding: "2px 7px",
                borderRadius: 4,
                background: "var(--bg-hover)",
                color: "var(--text)",
                fontSize: 11,
                fontFamily: "var(--font-mono)",
              }}
            >
              {bundle.branch}
            </span>
          )}

          <div style={{ display: "inline-flex", border: "1px solid var(--border)", borderRadius: 6, overflow: "hidden" }}>
            <button
              type="button"
              data-diff-scope="working"
              onClick={() => setScope("working")}
              style={{
                padding: "4px 10px",
                fontSize: 11,
                fontWeight: scope === "working" ? 600 : 400,
                border: "none",
                background: scope === "working" ? "var(--bg-selected)" : "transparent",
                color: scope === "working" ? "var(--text)" : "var(--text-dim)",
                cursor: "pointer",
              }}
            >
              工作区变更
            </button>
            <button
              type="button"
              data-diff-scope="branch"
              disabled={!bundle?.baseRef}
              onClick={() => setScope("branch")}
              title={bundle?.baseRef ? `查看相对 ${bundle.baseRef} 的全部改动` : "当前暂无对比基线分支"}
              style={{
                padding: "4px 10px",
                fontSize: 11,
                fontWeight: scope === "branch" ? 600 : 400,
                border: "none",
                borderLeft: "1px solid var(--border)",
                background: scope === "branch" ? "var(--bg-selected)" : "transparent",
                color: !bundle?.baseRef ? "var(--text-dim)" : scope === "branch" ? "var(--text)" : "var(--text-dim)",
                cursor: bundle?.baseRef ? "pointer" : "not-allowed",
                opacity: bundle?.baseRef ? 1 : 0.5,
              }}
            >
              分支全量改动{bundle?.baseRef ? ` (${bundle.baseRef})` : ""}
            </button>
          </div>

          {bundle && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontFamily: "var(--font-mono)" }}>
              <span style={{ color: "var(--text-dim)" }}>{bundle.totalFiles} 文件</span>
              <span style={{ color: "#4ade80" }}>+{bundle.totalAdditions}</span>
              <span style={{ color: "#f87171" }}>-{bundle.totalDeletions}</span>
              {bundle.truncated && (
                <span style={{ color: "#fbbf24", fontSize: 11 }}>(部分超长内容已截断)</span>
              )}
            </div>
          )}

          <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 8 }}>
            <input
              type="search"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选文件路径..."
              style={{
                width: 170,
                height: 26,
                padding: "0 8px",
                borderRadius: 5,
                border: "1px solid var(--border)",
                background: "var(--bg)",
                color: "var(--text)",
                fontSize: 12,
              }}
            />
            {filteredFiles.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const nextState: Record<string, boolean> = {};
                  if (!allCollapsed) {
                    for (const f of filteredFiles) nextState[f.filePath] = true;
                  }
                  setCollapsedFiles(nextState);
                }}
                style={{
                  height: 26,
                  padding: "0 8px",
                  borderRadius: 5,
                  border: "1px solid var(--border)",
                  background: "transparent",
                  color: "var(--text-dim)",
                  fontSize: 11,
                  cursor: "pointer",
                }}
              >
                {allCollapsed ? "全部展开" : "全部折叠"}
              </button>
            )}
            {annotations.length > 0 && (
              <span className={styles.topCountBadge} data-diff-annotation-count={annotations.length}>
                {annotations.length} 条批注
              </span>
            )}
            {sendAnnotationsCallback && annotations.length > 0 && (
              <button
                type="button"
                data-diff-send-annotations="true"
                className={styles.sendAnnotationsBtn}
                onClick={handleSendAnnotations}
              >
                发送批注修改
              </button>
            )}
            {onReviewWithAi && bundle && bundle.files.length > 0 && (
              <button
                type="button"
                data-diff-ai-review="true"
                onClick={() => {
                  onReviewWithAi(buildMultiDiffReviewPrompt(bundle));
                  onClose();
                }}
                style={{
                  height: 26,
                  padding: "0 10px",
                  borderRadius: 5,
                  border: annotations.length > 0 ? "1px solid var(--border)" : "none",
                  background: annotations.length > 0 ? "transparent" : "var(--accent)",
                  color: annotations.length > 0 ? "var(--text)" : "var(--accent-contrast)",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                让 AI 审阅变更
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭多文件 Diff 审阅弹窗"
              style={{
                width: 26,
                height: 26,
                borderRadius: 5,
                border: "1px solid var(--border)",
                background: "transparent",
                color: "var(--text-dim)",
                cursor: "pointer",
                fontSize: 14,
              }}
            >
              ×
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
          {/* File Outline */}
          {filteredFiles.length > 0 && (
            <aside
              style={{
                width: 240,
                flexShrink: 0,
                borderRight: "1px solid var(--border)",
                overflowY: "auto",
                padding: "6px 0",
                background: "var(--bg)",
              }}
            >
              {filteredFiles.map((file) => {
                const meta = STATUS_META[file.status] ?? STATUS_META.modified;
                return (
                  <button
                    key={file.filePath}
                    type="button"
                    onClick={() => {
                      setCollapsedFiles((prev) => ({ ...prev, [file.filePath]: false }));
                      cardRefs.current[file.filePath]?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                    title={file.filePath}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "6px 10px",
                      border: "none",
                      background: "transparent",
                      color: "var(--text)",
                      textAlign: "left",
                      cursor: "pointer",
                      fontSize: 11,
                    }}
                  >
                    <span
                      style={{
                        width: 18,
                        flexShrink: 0,
                        fontFamily: "var(--font-mono)",
                        fontWeight: 700,
                        color: meta.color,
                      }}
                    >
                      {meta.badge}
                    </span>
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        fontFamily: "var(--font-mono)",
                      }}
                    >
                      {file.filePath}
                    </span>
                    <span style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 10 }}>
                      +{file.additions}/-{file.deletions}
                    </span>
                    {(annotationCountByFile.get(file.filePath) ?? 0) > 0 && (
                      <span className={styles.outlineAnnBadge}>
                        {annotationCountByFile.get(file.filePath)}
                      </span>
                    )}
                  </button>
                );
              })}
            </aside>
          )}

          {/* Stacked Diff Stream */}
          <div style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 12 }}>
            {loading && (
              <div style={{ color: "var(--text-dim)", fontSize: 12, padding: 16 }}>正在加载多文件 Diff...</div>
            )}
            {error && (
              <div role="alert" style={{ color: "#f87171", fontSize: 12, padding: 12, background: "rgba(239,68,68,0.1)", borderRadius: 6 }}>
                {error}
              </div>
            )}
            {!loading && !error && filteredFiles.length === 0 && (
              <div style={{ color: "var(--text-dim)", fontSize: 12, padding: 24, textAlign: "center" }}>
                当前范围下没有代码差异。
              </div>
            )}
            {!loading && !error && filteredFiles.map((file) => {
              const collapsed = Boolean(collapsedFiles[file.filePath]);
              const meta = STATUS_META[file.status] ?? STATUS_META.modified;
              const fileAnnotations = annotationsByFileAndKey.get(file.filePath) ?? EMPTY_FILE_ANNOTATIONS;
              const fileDraft = activeDraft?.filePath === file.filePath ? activeDraft : null;
              const fileHasEdit = editingAnnotationFilePath === file.filePath;
              return (
                <div
                  key={file.filePath}
                  ref={(el) => {
                    cardRefs.current[file.filePath] = el;
                  }}
                  className={styles.fileCard}
                  data-diff-file-card={file.filePath}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    overflow: "hidden",
                    background: "var(--bg)",
                  }}
                >
                  <div
                    onClick={() => setCollapsedFiles((prev) => ({ ...prev, [file.filePath]: !prev[file.filePath] }))}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "7px 10px",
                      background: "var(--bg-panel)",
                      borderBottom: collapsed ? "none" : "1px solid var(--border)",
                      cursor: "pointer",
                      userSelect: "none",
                      fontSize: 12,
                    }}
                  >
                    <span style={{ color: "var(--text-dim)", width: 12 }}>{collapsed ? "▸" : "▾"}</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700, color: meta.color }}>
                      {meta.badge}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", color: "var(--text)", fontWeight: 600, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {file.filePath}
                    </span>
                    {file.truncated && (
                      <span style={{ fontSize: 10, color: "#fbbf24" }}>(已截断)</span>
                    )}
                    <span style={{ marginLeft: "auto", fontFamily: "var(--font-mono)", fontSize: 11, color: "#4ade80" }}>
                      +{file.additions}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "#f87171" }}>
                      -{file.deletions}
                    </span>
                  </div>
                  {!collapsed && (
                    <DiffCodeStream
                      file={file}
                      annotationsByKey={fileAnnotations}
                      activeDraft={fileDraft}
                      editingAnnotationId={fileHasEdit ? editingAnnotationId : null}
                      editingComment={fileHasEdit ? editingComment : ""}
                      onStartDraft={handleStartDraft}
                      onDraftChange={handleDraftChange}
                      onSaveDraft={handleSaveDraft}
                      onCancelDraft={handleCancelDraft}
                      onStartEdit={handleStartEdit}
                      onEditChange={setEditingComment}
                      onSaveEdit={handleSaveEdit}
                      onCancelEdit={handleCancelEdit}
                      onDeleteAnnotation={handleDeleteAnnotation}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer Git Commit / Push / PR Bar */}
        {cwd && (
          <div style={{ borderTop: "1px solid var(--border)", padding: "4px 8px", background: "var(--bg)" }}>
            <GitDeliveryPanel
              cwd={cwd}
              gitFiles={gitFilesShim}
              refreshToken={refreshToken}
              onDeliveryComplete={() => {
                invalidateGitDiffBundleCache(cwd);
                onDeliveryComplete();
                void loadBundle(scope, false);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
