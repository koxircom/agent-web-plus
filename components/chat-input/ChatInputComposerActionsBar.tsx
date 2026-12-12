"use client";

import React from "react";
import { ComposerQueueIcon } from "./ChatInputLazyControls";

export function ComposerSendArrowIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </svg>
  );
}

export function ChatInputSteerFollowUpButtons(props: {
  isCodexActive: boolean;
  isMobile: boolean;
  canQueueStreamingMessage: boolean;
  hasSteer: boolean;
  hasFollowUp: boolean;
  onSendQueued: (mode: "steer" | "followup") => void;
  followUpHint: string;
  followUpLabel: string;
}) {
  const {
    isCodexActive,
    isMobile,
    canQueueStreamingMessage,
    hasSteer,
    hasFollowUp,
    onSendQueued,
    followUpHint,
    followUpLabel,
  } = props;
  return (
    <div
      className={isCodexActive ? "chat-composer-send-group chat-composer-actions" : ""}
      style={isCodexActive ? undefined : { display: "flex", alignItems: "center", gap: 6, flexShrink: 0, alignSelf: "flex-end" }}
    >
      {hasSteer && (
        <button
          type="button"
          onClick={() => onSendQueued("steer")}
          disabled={!canQueueStreamingMessage}
          aria-label="将消息加入引导队列"
          title="将消息加入引导队列"
          className="chat-composer-steer pi-enh-cursor-send pi-enh-cursor-steer"
        >
          <ComposerQueueIcon kind="promote" />
        </button>
      )}
      {hasFollowUp && (
        <button
          type="button"
          onClick={() => onSendQueued("followup")}
          disabled={!canQueueStreamingMessage}
          title={`${followUpHint} (${isMobile ? "Ctrl/Cmd+" : ""}Alt/Option+Enter)`}
          aria-keyshortcuts={isMobile ? "Control+Alt+Enter Meta+Alt+Enter" : "Alt+Enter"}
          aria-label={followUpLabel}
          className={isCodexActive ? "chat-composer-followup pi-enh-cursor-send pi-enh-cursor-followup" : ""}
          style={isCodexActive ? undefined : {
            display: "flex", alignItems: "center", gap: 5,
            padding: "7px 12px",
            background: canQueueStreamingMessage ? "rgba(129,140,248,0.12)" : "none",
            border: "1px solid rgba(129,140,248,0.35)",
            borderRadius: 8,
            color: canQueueStreamingMessage ? "rgba(99,102,241,1)" : "var(--text-dim)",
            cursor: canQueueStreamingMessage ? "pointer" : "not-allowed",
            fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em",
            transition: "background 0.12s",
          }}
        >
          <ComposerSendArrowIcon />
        </button>
      )}
    </div>
  );
}

export function ChatInputAttachImageButton(props: {
  isCodexActive: boolean;
  hasImages: boolean;
  title: string;
  onClick: () => void;
}) {
  const { isCodexActive, hasImages, title, onClick } = props;
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      data-pi-attach-image="true"
      data-has-images={hasImages ? "true" : "false"}
      className={`chat-composer-attach-btn${hasImages ? " is-has-images" : ""}`}
      style={{
        flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
        width: isCodexActive ? 28 : 32,
        height: isCodexActive ? 28 : 32,
        minWidth: isCodexActive ? 28 : 32,
        padding: 0,
        border: "none",
        borderRadius: isCodexActive ? 8 : 9,
        cursor: "pointer",
        opacity: 1,
      }}
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
        <circle cx="8.5" cy="8.5" r="1.5" />
        <polyline points="21 15 16 10 5 21" />
      </svg>
    </button>
  );
}

export function ChatInputStopButton(props: {
  isCodexActive: boolean;
  awaitingContinuation: boolean;
  stopFeedbackPending: boolean;
  stopAgentLabel: string;
  stopLabel: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const { isCodexActive, awaitingContinuation, stopFeedbackPending, stopAgentLabel, stopLabel, onClick } = props;
  return (
    <button
      onClick={onClick}
      data-pi-native-stop-owner="true"
      disabled={awaitingContinuation}
      aria-busy={stopFeedbackPending || undefined}
      title={stopFeedbackPending ? "正在停止..." : awaitingContinuation ? "消息发送中，等待继续" : stopAgentLabel}
      aria-label={stopAgentLabel}
      className={isCodexActive ? "chat-composer-stop" : ""}
      style={isCodexActive ? undefined : {
        display: "flex", alignItems: "center", gap: 6,
        padding: "8px 14px",
        height: 32,
        background: "rgba(239,68,68,0.08)",
        border: "1px solid rgba(239,68,68,0.3)",
        borderRadius: 9,
        color: "#ef4444",
        cursor: stopFeedbackPending ? "wait" : "pointer",
        fontSize: 12, fontWeight: 600,
        whiteSpace: "nowrap", letterSpacing: "-0.01em",
        transition: "background 0.12s",
      }}
      onMouseEnter={(e) => { if (!isCodexActive) e.currentTarget.style.background = "rgba(239,68,68,0.16)"; }}
      onMouseLeave={(e) => { if (!isCodexActive) e.currentTarget.style.background = "rgba(239,68,68,0.08)"; }}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="8" height="8" rx="1.5" fill="currentColor" />
      </svg>
      {!isCodexActive && stopLabel}
    </button>
  );
}
