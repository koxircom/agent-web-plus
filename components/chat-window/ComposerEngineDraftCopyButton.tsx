"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  getLatestDraftForEngine,
  subscribeDraftChanges,
  type ChatDraft,
  type DraftExecutionEngine,
} from "@/lib/draft-store";
import { EngineMarkIcon } from "../EngineMarkIcon";

interface CopyableEngineSource {
  engine: DraftExecutionEngine;
  label: string;
  draft: ChatDraft;
  summary: string;
}

const ENGINE_ORDER: readonly DraftExecutionEngine[] = ["pi", "codex", "acp"];

const ENGINE_LABELS: Record<DraftExecutionEngine, string> = {
  pi: "Pi Agent",
  codex: "Codex",
  acp: "Antigravity",
};

function summarizeDraft(draft: ChatDraft, isEn: boolean): string {
  const parts: string[] = [];
  const trimmed = draft.value.trim();
  if (trimmed) {
    parts.push(trimmed.length > 14 ? `${trimmed.slice(0, 14)}…` : trimmed);
  }
  if (draft.images.length > 0) {
    parts.push(isEn ? `${draft.images.length} img` : `${draft.images.length} 张图片`);
  }
  if (draft.files?.length) {
    parts.push(isEn ? `${draft.files.length} file` : `${draft.files.length} 个文件`);
  }
  if (draft.references?.length) {
    parts.push(isEn ? `${draft.references.length} ref` : `${draft.references.length} 个引用`);
  }
  return parts.join(" · ");
}

function collectCopyableSources(currentEngine: DraftExecutionEngine, isEn: boolean): CopyableEngineSource[] {
  if (typeof window === "undefined") return [];
  const list: CopyableEngineSource[] = [];
  for (const engine of ENGINE_ORDER) {
    if (engine === currentEngine) continue;
    const found = getLatestDraftForEngine(engine);
    if (!found) continue;
    list.push({
      engine,
      label: ENGINE_LABELS[engine],
      draft: found.draft,
      summary: summarizeDraft(found.draft, isEn),
    });
  }
  return list;
}

export function ComposerEngineDraftCopyButton({
  currentEngine,
  onCopyDraft,
  isEn = false,
}: {
  currentEngine: DraftExecutionEngine;
  onCopyDraft: (draft: ChatDraft, sourceEngine: DraftExecutionEngine) => boolean;
  isEn?: boolean;
}) {
  const [sources, setSources] = useState<CopyableEngineSource[]>([]);
  const [open, setOpen] = useState(false);
  const [copiedEngine, setCopiedEngine] = useState<DraftExecutionEngine | null>(null);
  const [anchorRect, setAnchorRect] = useState<{ top: number; right: number; bottom: number; left: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshSources = useCallback(() => {
    setSources(collectCopyableSources(currentEngine, isEn));
  }, [currentEngine, isEn]);

  useEffect(() => {
    refreshSources();
    const unsubscribe = subscribeDraftChanges(refreshSources);
    const onStorage = () => refreshSources();
    window.addEventListener("storage", onStorage);
    return () => {
      unsubscribe();
      window.removeEventListener("storage", onStorage);
    };
  }, [refreshSources]);

  useEffect(() => {
    setOpen(false);
    setCopiedEngine(null);
  }, [currentEngine]);

  useEffect(() => () => {
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
  }, []);

  useEffect(() => {
    if (sources.length < 2 && open) {
      setOpen(false);
    }
  }, [open, sources.length]);

  useEffect(() => {
    if (!open) return;
    const updateAnchorRect = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      setAnchorRect({ top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width });
    };
    const handleMenuEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    const handleOutsideClick = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && !target.isConnected) return;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", handleOutsideClick, true);
    window.addEventListener("keydown", handleMenuEscape, true);
    window.addEventListener("resize", updateAnchorRect);
    window.addEventListener("scroll", updateAnchorRect, true);
    return () => {
      window.removeEventListener("pointerdown", handleOutsideClick, true);
      window.removeEventListener("keydown", handleMenuEscape, true);
      window.removeEventListener("resize", updateAnchorRect);
      window.removeEventListener("scroll", updateAnchorRect, true);
    };
  }, [open]);

  const performCopy = useCallback((source: CopyableEngineSource) => {
    const applied = onCopyDraft(source.draft, source.engine);
    setOpen(false);
    if (applied) {
      setCopiedEngine(source.engine);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        setCopiedEngine(null);
        copiedTimerRef.current = null;
      }, 1500);
    }
  }, [onCopyDraft]);

  const disabled = sources.length === 0;
  const titleText = copiedEngine
    ? (isEn ? `Copied from ${ENGINE_LABELS[copiedEngine]}` : `已从 ${ENGINE_LABELS[copiedEngine]} 复制`)
    : sources.length === 0
      ? (isEn ? "No input content in other engines" : "其他执行器下暂无可复制的输入内容")
      : sources.length === 1
        ? (isEn
          ? `Copy input from ${sources[0].label} (${sources[0].summary})`
          : `从 ${sources[0].label} 复制输入内容（${sources[0].summary}）`)
        : (isEn ? "Copy input from another engine" : "从其他执行器复制输入内容");

  const ariaLabel = isEn ? "Copy input from another engine" : "从其他执行器复制输入内容";

  // Nothing to copy from the other engines: keep the compact composer context
  // bar free of a permanently disabled, meaningless icon. The trigger appears
  // only when another engine actually has draft input to offer.
  if (disabled) return null;

  return (
    <div
      className={`chat-new-session-context-chip is-interactive${disabled ? " is-disabled" : ""}`}
      data-pi-composer-copy-from-engine="true"
    >
      <button
        ref={triggerRef}
        type="button"
        className="chat-new-session-copy-trigger"
        disabled={disabled}
        title={titleText}
        aria-label={ariaLabel}
        aria-haspopup={sources.length > 1 ? "menu" : undefined}
        aria-expanded={sources.length > 1 ? open : undefined}
        data-copied={copiedEngine ? "true" : undefined}
        onClick={(event) => {
          if (disabled) return;
          if (sources.length === 1) {
            performCopy(sources[0]);
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          setAnchorRect({ top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width });
          setOpen((prev) => !prev);
        }}
      >
        {copiedEngine ? (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        )}
      </button>
      {open && anchorRect && typeof document !== "undefined" && (() => {
        const viewportHeight = window.innerHeight;
        const viewportWidth = window.innerWidth;
        const spaceAbove = Math.max(0, anchorRect.top - 12);
        const spaceBelow = Math.max(0, viewportHeight - anchorRect.bottom - 12);
        const openDown = spaceAbove < 140 && spaceBelow > spaceAbove;
        const maxPanelWidth = Math.max(180, viewportWidth - 16);
        const minPanelWidth = Math.min(210, maxPanelWidth);
        const horizontalPosition = anchorRect.left + minPanelWidth > viewportWidth - 8
          ? { right: Math.max(8, viewportWidth - anchorRect.right), minWidth: minPanelWidth, maxWidth: maxPanelWidth }
          : { left: Math.max(8, anchorRect.left), minWidth: minPanelWidth, maxWidth: maxPanelWidth };
        const verticalPosition = openDown
          ? { top: anchorRect.bottom + 6, maxHeight: Math.min(240, Math.max(100, spaceBelow)) }
          : { bottom: viewportHeight - anchorRect.top + 6, maxHeight: Math.min(240, Math.max(100, spaceAbove)) };

        return createPortal(
          <div
            ref={panelRef}
            className="pi-native-menu-motion chat-new-session-copy-menu"
            role="menu"
            data-pi-compact-menu="true"
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              ...verticalPosition,
              ...horizontalPosition,
              zIndex: 1200,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              border: "1px solid var(--ow-menu-border, var(--border))",
              borderRadius: 11,
              background: "var(--ow-menu-bg, var(--bg))",
              boxShadow: "var(--ow-menu-shadow, 0 12px 32px rgba(0,0,0,0.20))",
              backdropFilter: "blur(14px)",
            }}
          >
            <div className="chat-new-session-copy-menu-header">
              {isEn ? "Copy input from engine" : "复制其他执行器内容"}
            </div>
            <div style={{ overflowY: "auto", padding: "3px 0" }}>
              {sources.map((source) => (
                <button
                  key={source.engine}
                  type="button"
                  role="menuitem"
                  className="chat-new-session-copy-menu-item"
                  onClick={() => performCopy(source)}
                >
                  <span className="chat-new-session-copy-menu-item-title">
                    <EngineMarkIcon kind={source.engine} size={13} />
                    <span>{source.label}</span>
                  </span>
                  <span className="chat-new-session-copy-menu-item-summary">{source.summary}</span>
                </button>
              ))}
            </div>
          </div>,
          document.body,
        );
      })()}
    </div>
  );
}
