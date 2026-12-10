"use client";

import type { RefObject } from "react";

interface ChatSessionFindBarProps {
  query: string;
  currentIndex: number;
  totalCount: number;
  searchingRemote?: boolean;
  jumping?: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (next: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

/** Minimalist floating in-session find bar (Ctrl+F / Cmd+F). */
export function ChatSessionFindBar({
  query,
  currentIndex,
  totalCount,
  searchingRemote = false,
  jumping = false,
  inputRef,
  onQueryChange,
  onPrev,
  onNext,
  onClose,
}: ChatSessionFindBarProps) {
  const hasQuery = query.trim().length > 0;
  const statusText = !hasQuery
    ? ""
    : totalCount > 0
      ? `${currentIndex + 1} / ${totalCount}${searchingRemote ? "…" : ""}`
      : searchingRemote || jumping
        ? "搜索中…"
        : "无结果";

  return (
    <div
      role="search"
      aria-label="搜索当前会话"
      data-pi-session-find-bar="true"
      className="chat-session-find-bar pi-native-menu-motion"
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="chat-session-find-icon"
        aria-hidden="true"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-4-4" />
      </svg>
      <input
        id="chat-session-find-input"
        ref={inputRef}
        type="search"
        value={query}
        maxLength={200}
        aria-label="搜索当前会话"
        placeholder="搜索当前会话..."
        className="chat-session-find-input"
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
            return;
          }
          if (event.key === "Enter") {
            event.preventDefault();
            if (event.shiftKey) onPrev();
            else onNext();
          }
        }}
      />
      {hasQuery && (
        <span className="chat-session-find-count" aria-live="polite">
          {statusText}
        </span>
      )}
      <button
        type="button"
        disabled={totalCount === 0 || jumping}
        aria-label="上一个匹配"
        title="上一个匹配 (Shift+Enter)"
        className="chat-session-find-btn"
        onClick={onPrev}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="18 15 12 9 6 15" />
        </svg>
      </button>
      <button
        type="button"
        disabled={totalCount === 0 || jumping}
        aria-label="下一个匹配"
        title="下一个匹配 (Enter)"
        className="chat-session-find-btn"
        onClick={onNext}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      <button
        type="button"
        aria-label="关闭搜索"
        title="关闭 (Esc)"
        className="chat-session-find-btn"
        onClick={onClose}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}
