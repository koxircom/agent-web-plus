"use client";

import type { Ref, RefObject } from "react";
import dynamic from "next/dynamic";
import type { AgentMessage } from "@/lib/types";

const ChatMinimap = dynamic(() => import("../ChatMinimap").then((module) => module.ChatMinimap), {
  ssr: false,
  loading: () => <div data-minimap-native-owner="true" hidden aria-hidden="true" />,
});

export function ChatMinimapLayer({
  isMobile,
  pendingScrollRestore,
  mobileNavigationOpen,
  sessionKey,
  sessionId,
  messages,
  streamingMessage,
  scrollContainerRef,
  messageRefs,
  onRevealHistory,
  onCloseMobileNav,
}: {
  isMobile: boolean;
  pendingScrollRestore: boolean;
  mobileNavigationOpen: boolean;
  sessionKey: string;
  sessionId: string | null;
  messages: AgentMessage[];
  streamingMessage: AgentMessage | null | undefined;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  onRevealHistory: () => void;
  onCloseMobileNav: () => void;
}) {
  return (
    <>
      {!isMobile && (pendingScrollRestore ? (
        <div className="chat-desktop-minimap" aria-hidden="true" style={{ position: "absolute", top: 0, right: 10, width: 0, pointerEvents: "none" }} />
      ) : (
        <ChatMinimap
          key={sessionKey}
          sessionId={sessionId}
          messages={messages}
          streamingMessage={streamingMessage ?? null}
          scrollContainer={scrollContainerRef}
          messageRefs={messageRefs}
          onRevealHistory={onRevealHistory}
        />
      ))}
      {isMobile && mobileNavigationOpen && !pendingScrollRestore && (
        <div className="chat-mobile-navigation-layer" data-mobile-navigation-layer="true">
          <button type="button" className="chat-mobile-navigation-backdrop" aria-label="关闭会话导航" onPointerDown={onCloseMobileNav}
            onClick={(event) => { if (event.detail === 0) onCloseMobileNav(); }} />
          <ChatMinimap
            key={sessionKey}
            sessionId={sessionId}
            messages={messages}
            streamingMessage={streamingMessage ?? null}
            scrollContainer={scrollContainerRef}
            messageRefs={messageRefs}
            onRevealHistory={onRevealHistory}
            overlay
            onClose={onCloseMobileNav}
          />
        </div>
      )}
    </>
  );
}

export function HistorySyncCapsule({
  isMobile,
  label,
}: {
  isMobile: boolean;
  label: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-session-sync-status="syncing"
      className="pi-enh-sync-capsule"
      style={{
        position: "absolute",
        bottom: "calc(100% + 8px)",
        left: isMobile ? 12 : 16,
        zIndex: 35,
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        padding: "5px 13px 5px 10px",
        borderRadius: 999,
        background: "rgba(17, 24, 39, 0.94)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        border: "1px solid rgba(129, 140, 248, 0.55)",
        boxShadow: "0 4px 18px rgba(0, 0, 0, 0.45), 0 0 12px rgba(99, 102, 241, 0.3)",
        color: "#e0e7ff",
        fontSize: 11.5,
        fontWeight: 600,
        lineHeight: 1,
        pointerEvents: "none",
      }}
    >
      <span
        aria-hidden="true"
        className="animate-spin motion-reduce:animate-none"
        style={{
          width: 12,
          height: 12,
          flexShrink: 0,
          borderRadius: "50%",
          border: "2px solid rgba(129, 140, 248, 0.3)",
          borderTopColor: "var(--accent, #6366f1)",
        }}
      />
      <span style={{ whiteSpace: "nowrap" }}>{label}</span>
    </div>
  );
}

export function DragDropOverlay() {
  return (
    <div key="drag-drop-overlay" className="pointer-events-none absolute inset-0 z-50 flex animate-[drop-zone-in_0.15s_ease_both] items-center justify-center bg-[rgba(161,161,170,0.08)] backdrop-blur-[1px]">
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        {[0, 0.8, 1.6].map((delay) => (
          <div
            key={delay}
            className="absolute h-[720px] w-[720px] rounded-full border-[1.5px] border-solid border-[rgba(244,244,245,0.35)] animate-[drop-ripple_2.4s_ease-out_infinite_backwards]"
            style={{ transformOrigin: "center", animationDelay: `${delay}s` }}
          />
        ))}
      </div>
      <svg
        width="280" height="280" viewBox="0 0 140 140" fill="none" xmlns="http://www.w3.org/2000/svg"
        className="drop-shadow-[0_6px_18px_rgba(0,0,0,0.22)]"
      >
        <rect x="28" y="44" width="84" height="60" rx="8" fill="rgba(161,161,170,0.10)" stroke="rgba(161,161,170,0.52)" strokeWidth="1.8"/>
        <path d="M36 100 L54 72 L68 88 L80 74 L104 100Z" fill="rgba(161,161,170,0.18)" stroke="rgba(161,161,170,0.42)" strokeWidth="1.4" strokeLinejoin="round"/>
        <circle cx="96" cy="58" r="8" fill="rgba(161,161,170,0.24)" stroke="rgba(161,161,170,0.55)" strokeWidth="1.6"/>
        <g stroke="rgba(161,161,170,0.45)" strokeWidth="1.4" strokeLinecap="round">
          <line x1="96" y1="46" x2="96" y2="43"/>
          <line x1="96" y1="70" x2="96" y2="73"/>
          <line x1="84" y1="58" x2="81" y2="58"/>
          <line x1="108" y1="58" x2="111" y2="58"/>
          <line x1="87.5" y1="49.5" x2="85.4" y2="47.4"/>
          <line x1="104.5" y1="66.5" x2="106.6" y2="68.6"/>
          <line x1="104.5" y1="49.5" x2="106.6" y2="47.4"/>
          <line x1="87.5" y1="66.5" x2="85.4" y2="68.6"/>
        </g>
      </svg>
    </div>
  );
}

export function SessionOfflineErrorBanner({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  return (
    <div
      key="session-offline-error-banner"
      role="alert"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "6px 14px",
        borderBottom: "1px solid color-mix(in srgb, #f59e0b 35%, var(--border))",
        background: "color-mix(in srgb, #f59e0b 8%, var(--bg))",
        color: "var(--text)",
        fontSize: 12,
        width: "100%",
        flexShrink: 0,
      }}
    >
      <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#f59e0b", flexShrink: 0 }} />
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", wordBreak: "break-word" }}>
        {message}
      </span>
      <button
        type="button"
        onClick={onRetry}
        style={{
          padding: "3px 8px",
          borderRadius: 5,
          border: "1px solid var(--border)",
          background: "var(--bg-panel)",
          color: "var(--text)",
          cursor: "pointer",
          fontSize: 11,
          fontWeight: 600,
          flexShrink: 0,
          whiteSpace: "nowrap",
        }}
      >
        {retryLabel}
      </button>
    </div>
  );
}

export function SessionLoadErrorCard({
  error,
  loadFailedTitle,
  reloadLabel,
  newSessionLabel,
  onRetry,
}: {
  error: string;
  loadFailedTitle: string;
  reloadLabel: string;
  newSessionLabel: string;
  onRetry: () => void;
}) {
  return (
    <div key="error-session-center" data-session-load-state="error" className="relative flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center p-6 text-center">
      <div
        style={{
          width: 44,
          height: 44,
          borderRadius: "50%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "color-mix(in srgb, #ef4444 12%, transparent)",
          color: "#ef4444",
          marginBottom: 12,
        }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      </div>
      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)", marginBottom: 6 }}>
        {loadFailedTitle}
      </div>
      <div
        style={{
          fontSize: 12,
          color: "var(--text-dim)",
          fontFamily: "var(--font-mono)",
          background: "color-mix(in srgb, #ef4444 8%, var(--bg-panel))",
          border: "1px solid color-mix(in srgb, #ef4444 25%, var(--border))",
          borderRadius: 6,
          padding: "6px 10px",
          maxWidth: "min(480px, 100%)",
          maxHeight: 120,
          overflowY: "auto",
          overflowWrap: "anywhere",
          wordBreak: "break-word",
          marginBottom: 16,
          textAlign: "left",
        }}
      >
        {error}
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <button
          type="button"
          onClick={onRetry}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 16px",
            borderRadius: 8,
            border: "1px solid var(--accent)",
            background: "var(--accent)",
            color: "var(--accent-contrast)",
            fontSize: 13,
            fontWeight: 600,
            cursor: "pointer",
            boxShadow: "0 2px 8px rgba(0,0,0,0.12)",
            transition: "opacity 0.15s ease",
            flexShrink: 0,
            whiteSpace: "nowrap",
          }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/>
          </svg>
          <span>{reloadLabel}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (typeof window !== "undefined" && window.location) {
              window.location.href = "/";
            }
          }}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "8px 14px",
            borderRadius: 8,
            border: "1px solid var(--border)",
            background: "var(--bg-hover)",
            color: "var(--text)",
            fontSize: 13,
            fontWeight: 500,
            cursor: "pointer",
            flexShrink: 0,
            whiteSpace: "nowrap",
          }}
        >
          <span>{newSessionLabel}</span>
        </button>
      </div>
    </div>
  );
}


export function ChatVirtualPlaceholder({
  planKey,
  entryId,
  scrollAnchor,
  height,
  attachRef,
}: {
  planKey?: string;
  entryId?: string;
  scrollAnchor?: string;
  height: number;
  attachRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      data-virtual-key={planKey}
      data-virtual-placeholder={planKey ? "true" : undefined}
      data-virtual-spacer={planKey ? undefined : "true"}
      data-entry-id={entryId}
      data-scroll-anchor={scrollAnchor}
      ref={attachRef}
      style={{ height, overflowAnchor: "none" }}
      aria-hidden="true"
    />
  );
}
