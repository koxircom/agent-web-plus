"use client";

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { MarkdownBody } from "../MarkdownBody";
import { ImagePreview } from "../ImagePreview";
import { NativeCodeScanPre } from "../NativeCodeScanPre";
import { ThinkingIcon } from "../ThinkingIcon";
import { PluginToolCard } from "../PluginToolCard";
import { useWebCardForCall } from "../web-card-context";
import { TRANSCRIPT_NOTICE_WARNING_COLOR, transcriptNoticeText } from "../TranscriptNotices";
import { useI18n } from "@/hooks/useI18n";
import { stripAnsi } from "@/lib/ansi";
import type { FileLinkTarget } from "@/lib/file-links";
import { parseCompactionSummary } from "@/lib/compaction-summary";
import { getTranscriptNotices } from "@/lib/transcript-notices";
import { getThinkingPreview } from "@/lib/message-display";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { parsePeerMailDisplay, formatPeerMailTime, getReadablePeerMailText, PEER_MAIL_NOTICE } from "@/lib/pi-mail-display";
import { isEditToolName } from "@/lib/tool-names";
import { isToolCallExpanded, setToolCallExpanded } from "@/lib/tool-call-expansion";
import { useProcessGroupCompact } from "../chat-window/ProcessDetailsGroup";
import { summarizeToolRow } from "./tool-row-summary";
import { isThinkingExpandedByDefault, THINKING_EXPANDED_EVENT } from "@/lib/thinking-expansion-preference";
import { loadToolResultContent } from "@/lib/tool-result-content";
import { getToolPublicStatus } from "@/lib/tool-public-status";
import type { WebCardTool } from "@/lib/web-card-shell";
import type { SubagentToolDetails } from "@/lib/subagent-extension";
import type {
  BashExecutionMessage,
  CustomMessage,
  ImageContent,
  ThinkingContent,
  ToolCallContent,
  ToolResultMessage,
} from "@/lib/types";
import {
  formatTime,
  formatCustomType,
  getMessageImages,
  getMessageText,
  getToolCallInputText,
  getToolAutoCollapseServerSnapshot,
  imageSource,
  isToolAutoCollapseEnabled,
  loadThinkingContent,
  previewText,
  stripMarkdownForThinkingPreview,
  safeJson,
  subscribeToolAutoCollapsePreferences,
  useMessageCopy,
} from "./message-view-helpers";
import {
  ChunkedPreBlock,
  PairedDiffResult,
  SplitFilesView,
  getApplyPatchFiles,
  getResultDiff,
} from "./DiffRenderers";

export const ThinkingBlock = memo(function ThinkingBlock({ block, duration, sessionId, entryId, blockIndex }: {
  block: ThinkingContent;
  duration?: number;
  sessionId?: string;
  entryId?: string;
  blockIndex: number;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(isThinkingExpandedByDefault);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const preview = getThinkingPreview(block.thinking);
  const deferredCodexUnsupported = Boolean(block.deferred && sessionId?.startsWith("codex:"));

  const prevDefaultExpandedRef = useRef(isThinkingExpandedByDefault());
  // Keep already-mounted blocks in sync only when the thinking preference itself changes.
  useEffect(() => {
    const onChange = () => {
      const nextDefault = isThinkingExpandedByDefault();
      if (nextDefault !== prevDefaultExpandedRef.current) {
        prevDefaultExpandedRef.current = nextDefault;
        setExpanded(nextDefault);
      }
    };
    window.addEventListener(THINKING_EXPANDED_EVENT, onChange);
    window.addEventListener("pi-enh-settings-changed", onChange);
    window.addEventListener("pi-enh-state-change", onChange);
    return () => {
      window.removeEventListener(THINKING_EXPANDED_EVENT, onChange);
      window.removeEventListener("pi-enh-settings-changed", onChange);
      window.removeEventListener("pi-enh-state-change", onChange);
    };
  }, []);

  // Load deferred history content whenever the block is expanded.
  // loadThinkingContent() memoizes in-flight promises and drops failed ones
  // from its cache, so re-running this effect is cheap and a failed load can
  // be retried by collapsing and expanding the block again.
  useEffect(() => {
    if (!expanded || !block.deferred || content !== null) return;
    if (deferredCodexUnsupported) {
      setError("Codex 会话暂不支持加载延迟思考内容。");
      return;
    }
    if (!sessionId || !entryId) {
      setError(tRef.current("i18n.thinkingUnavailable"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadThinkingContent(sessionId, entryId, blockIndex)
      .then((value) => {
        if (!cancelled) {
          setContent(value);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, block.deferred, content, sessionId, entryId, blockIndex, deferredCodexUnsupported]);

  return (
    <div style={{
      display: "flex", alignItems: "flex-start", gap: 6, minWidth: 0,
      border: "1px solid var(--border)",
      borderRadius: 7,
      padding: "6px 10px",
      background: "var(--bg)",
      fontFamily: "var(--font-mono)",
      fontSize: "calc(11px + var(--chat-font-size-offset, 0px))",
      lineHeight: 1.5,
    }}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={`${t("i18n.thinking")}${preview ? `: ${preview}` : ""}`}
        title={deferredCodexUnsupported ? "Codex 会话暂不支持加载延迟思考内容" : t("i18n.thinking")}
        disabled={deferredCodexUnsupported}
        onClick={() => setExpanded((v) => !v)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          width: expanded ? 14 : "100%",
          flexShrink: expanded ? 0 : 1,
          minWidth: 0,
          minHeight: "1.5em",
          padding: 0,
          background: "transparent",
          border: "none",
          color: "var(--text-muted)",
          cursor: "pointer",
          font: "inherit",
          textAlign: "left",
        }}
      >
        <ThinkingIcon active={expanded} />
        {!expanded && (
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {preview ? (stripMarkdownForThinkingPreview(preview) || "...") : "..."}
          </span>
        )}
      </button>
      {expanded && (
        <div
          style={{
            flex: 1,
            minWidth: 0,
            color: error ? "#f87171" : "var(--text-muted)",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
           {loading ? t("i18n.loadingThinking") : error ?? stripAnsi((block.deferred ? content : block.thinking) ?? "")}
        </div>
      )}
      {duration !== undefined && (
        <span style={{ flexShrink: 0, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>{duration}s</span>
      )}
    </div>
  );
});

function isSubagentToolDetails(value: unknown): value is SubagentToolDetails {
  if (!value || typeof value !== "object") return false;
  const details = value as Partial<SubagentToolDetails>;
  return details.kind === "pi-web-subagent" && typeof details.sessionId === "string";
}

function ToolRowStatusIcon({ status }: { status: "running" | "success" | "failure" }) {
  if (status === "running") {
    return <span className="pi-tool-row-spinner" data-pi-tool-row-icon-state="running" />;
  }
  if (status === "failure") {
    return (
      <svg className="pi-tool-row-status-failure" data-pi-tool-row-icon-state="failure" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="7" cy="7" r="5.2" />
        <path d="M4.9 4.9 9.1 9.1M9.1 4.9 4.9 9.1" />
      </svg>
    );
  }
  return (
    <svg className="pi-tool-row-status-success" data-pi-tool-row-icon-state="success" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="7" cy="7" r="5.2" />
      <polyline points="4.4 7.2 6.2 9 9.7 5" />
    </svg>
  );
}

export const ToolCallBlock = memo(function ToolCallBlock({ block, result: initialResult, duration, onOpenSession, sessionId, settled = false }: { block: ToolCallContent; result?: ToolResultMessage; duration?: number; onOpenSession?: (sessionId: string) => void; sessionId?: string; settled?: boolean }) {
  const { t } = useI18n();
  const inProcessGroup = useProcessGroupCompact();
  // A web plugin's card (ADR 0008) takes the body's place; the header stays this card's.
  const webCard = useWebCardForCall(block.toolName, block.toolCallId);
  const [webCardFailed, setWebCardFailed] = useState(false);
  const onWebCardFailed = useCallback(() => setWebCardFailed(true), []);
  const toolAutoCollapseEnabled = useSyncExternalStore(
    subscribeToolAutoCollapsePreferences,
    isToolAutoCollapseEnabled,
    getToolAutoCollapseServerSnapshot,
  );
  const [userPinnedTool, setUserPinnedTool] = useState(false);
  const [expanded, setExpanded] = useState(() => isToolCallExpanded(block.toolCallId) || !isToolAutoCollapseEnabled());
  const previousToolAutoCollapseRef = useRef(toolAutoCollapseEnabled);
  useEffect(() => {
    if (previousToolAutoCollapseRef.current === toolAutoCollapseEnabled) return;
    previousToolAutoCollapseRef.current = toolAutoCollapseEnabled;
    if (!toolAutoCollapseEnabled && !userPinnedTool) {
      setExpanded(true);
    } else if (toolAutoCollapseEnabled && !isToolCallExpanded(block.toolCallId)) {
      setExpanded(false);
    }
  }, [toolAutoCollapseEnabled, userPinnedTool, block.toolCallId]);
  const ref = initialResult?.deferredResult;
  const identity = ref ? JSON.stringify([sessionId, ref.entryId, ref.revision, block.toolCallId]) : null;
  const [loaded, setLoaded] = useState<{ identity: string; result: ToolResultMessage } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const result = identity && loaded?.identity === identity ? loaded.result : initialResult;
  const awaitingBody = Boolean(identity && loaded?.identity !== identity);
  useEffect(() => {
    if (!expanded || !ref || !identity || loaded?.identity === identity) return;
    let cancelled = false;
    setLoadError(null);
    if (!sessionId) { setLoadError("无法读取工具详情，请重新打开会话。"); return; }
    loadToolResultContent(sessionId, ref, block.toolCallId).then(value => {
      if (!cancelled) setLoaded({ identity, result: value });
    }).catch(() => { if (!cancelled) setLoadError("读取工具结果失败，请收起后重新展开重试。"); });
    return () => { cancelled = true; };
  }, [expanded, identity, loaded?.identity, sessionId, ref, block.toolCallId]);
  const toggleExpanded = () => {
    const next = !expanded;
    setUserPinnedTool(true);
    setToolCallExpanded(block.toolCallId, next);
    setExpanded(next);
  };
  const isStreamingInput = block.rawInput !== undefined;
  const isEditTool = isEditToolName(block.toolName);
  const status = getToolPublicStatus(block, result, { settled });
  const statusLabel = status === "running"
    ? t("chat.toolStatus.running")
    : status === "success"
      ? t("chat.toolStatus.success")
      : t("chat.toolStatus.failure");
  const isError = status === "failure";
  const resultDiff = expanded && result && !isError ? getResultDiff(result) : null;
  const patchFiles = expanded && !awaitingBody ? getApplyPatchFiles(block, result) : null;
  const inputStr = expanded && (isStreamingInput || !isEditTool) && !patchFiles
    ? getToolCallInputText(block)
    : null;
  const resultText = expanded && result
    ? result.content.filter((b): b is { type: "text"; text: string } => Boolean(b) && b.type === "text").map((b) => b.text).join("\n")
    : null;
  const resultImages = getMessageImages(result?.content ?? []);
  const resultIsEmpty = resultText === null ? false : (resultText.trim() === "(no output)" || resultText.trim() === "");
  const subagent = isSubagentToolDetails(result?.details) ? result.details : null;
  const rowSummary = useMemo(() => summarizeToolRow(block, result, t), [block, result, t]);
  const rowSummaryText = rowSummary.target ? `${rowSummary.action} ${rowSummary.target}` : rowSummary.action;
  const webCardStatus: WebCardTool["status"] = result ? (result.isError ? "error" : "done") : settled ? "error" : "running";
  const webCardTool = useMemo<WebCardTool>(() => ({
    toolCallId: block.toolCallId,
    name: block.toolName,
    args: block.input,
    status: webCardStatus,
    ...(result ? { result: { content: result.content, details: result.details } } : {}),
  }), [block.toolCallId, block.toolName, block.input, webCardStatus, result]);
  const showWebCard = webCard !== null && !webCardFailed && !isStreamingInput;

  return (
    <div
      data-pi-native-tool-status={status}
      data-pi-native-owner="true"
      data-pi-native-tool-row={inProcessGroup ? "process" : "standalone"}
      style={{
        borderRadius: 7,
        overflow: "hidden",
        fontSize: 12,
        border: isError
          ? "1px solid rgba(248,113,113,0.45)"
          : inProcessGroup
            ? "1px solid transparent"
            : "1px solid var(--border)",
        background: isError
          ? "rgba(248,113,113,0.05)"
          : inProcessGroup
            ? "transparent"
            : "var(--bg-subtle)",
      }}
    >
      {/* ── Compact Antigravity-style tool row ── */}
      <div style={{ display: "flex", alignItems: "stretch", minWidth: 0 }}>
        <button
          type="button"
          className="pi-tool-row-toggle"
          data-pi-tool-row-toggle="true"
          onClick={toggleExpanded}
          aria-expanded={expanded}
          aria-label={t(expanded ? "chat.toolDetails.hide" : "chat.toolDetails.show")}
          title={`${rowSummaryText} · ${t(expanded ? "chat.toolDetails.hide" : "chat.toolDetails.show")}`}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            flex: 1,
            minWidth: 0,
            minHeight: 30,
            padding: "4px 8px",
            background: "none",
            border: "none",
            color: "var(--text)",
            cursor: "pointer",
            fontSize: 12,
            lineHeight: 1.4,
            textAlign: "left",
          }}
        >
          <span
            data-pi-tool-row-icon="true"
            style={{
              width: 14,
              height: 14,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              color: isError ? "#f87171" : status === "running" ? "var(--accent)" : "#22c55e",
            }}
            aria-hidden="true"
          >
            <ToolRowStatusIcon status={status} />
          </span>
          <span
            data-pi-tool-row-summary="true"
            style={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              color: isError ? "#f87171" : "var(--text)",
              fontWeight: 450,
            }}
          >
            {rowSummaryText}
          </span>
          {rowSummary.stats && (
            <span
              data-pi-tool-row-stats="true"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                flexShrink: 0,
                fontSize: 10,
                fontFamily: "var(--font-mono)",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {rowSummary.stats.additions > 0 && (
                <span className="pi-tool-row-stat-add">+{rowSummary.stats.additions}</span>
              )}
              {rowSummary.stats.deletions > 0 && (
                <span className="pi-tool-row-stat-del">-{rowSummary.stats.deletions}</span>
              )}
            </span>
          )}
          <span
            data-pi-tool-row-status-label="true"
            style={{
              flexShrink: 0,
              fontSize: 10,
              fontWeight: 500,
              color: isError ? "#f87171" : status === "running" ? "var(--accent)" : "var(--text-dim)",
              whiteSpace: "nowrap",
            }}
          >
            {statusLabel}
          </span>
          {duration !== undefined && (
            <span
              data-pi-tool-row-duration="true"
              style={{ fontSize: 10, color: "var(--text-dim)", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}
            >
              {duration}s
            </span>
          )}
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
            <polyline points="2 3.5 5 6.5 8 3.5" />
          </svg>
        </button>
        {subagent && onOpenSession && (
          <button
            type="button"
            onClick={() => onOpenSession(subagent.sessionId)}
            title={t("subagent.open")}
            aria-label={t("subagent.open")}
            style={{ width: 28, display: "grid", placeItems: "center", border: "none", borderLeft: "1px solid var(--border)", background: "none", color: "var(--text-muted)", cursor: "pointer", flexShrink: 0 }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></svg>
          </button>
        )}
      </div>

      {/* ── Result images — always visible, independent of collapsed details ── */}
      {resultImages.length > 0 && <ResultImages images={resultImages} isError={isError} />}

      {/* ── A web plugin's card: shown expanded, and always while it waits on an answer ── */}
      {showWebCard && (expanded || webCard.requestId !== null) && (
        <div style={{ borderTop: isError ? "1px solid rgba(248,113,113,0.25)" : "1px solid rgba(34,197,94,0.2)", background: "var(--bg)" }}>
          <PluginToolCard
            sessionId={webCard.sessionId}
            cwd={webCard.cwd}
            tool={webCardTool}
            requestId={webCard.requestId}
            onAnswer={webCard.answer}
            onFallBack={webCard.fallBack}
            onFailed={onWebCardFailed}
          />
        </div>
      )}

      {!showWebCard && expanded && (
        <div
          data-pi-tool-details="true"
          data-pi-tool-details-scroll="true"
          className="pi-tool-row-details-scroll"
          style={{
            maxHeight: "min(30vh, 320px)",
            overflowY: "auto",
            overflowX: "hidden",
            overscrollBehavior: "contain",
            WebkitOverflowScrolling: "touch",
            background: "var(--bg)",
          }}
        >
          {/* ── Technical input args (only when no richer view exists) ── */}
          {(isStreamingInput || !isEditTool) && !patchFiles && (
            <ChunkedPreBlock
              text={inputStr ?? ""}
              kindLabel="长参数"
              borderTop={isError ? "1px solid rgba(248,113,113,0.25)" : "1px solid rgba(34,197,94,0.2)"}
              background="var(--bg-subtle)"
              color="var(--text-muted)"
              maxHeight={320}
            />
          )}

          {awaitingBody && (
            <div role="status" style={{ padding: "8px 10px", color: loadError ? "#f87171" : "var(--text-muted)", borderTop: "1px solid var(--border)" }}>
              {loadError ?? "正在读取工具结果…"}
            </div>
          )}

          {/* ── Applied-patch split diff ── */}
          {patchFiles && (
            <div style={{ borderTop: "1px solid rgba(34,197,94,0.15)", background: "var(--bg)" }}>
              <SplitFilesView files={patchFiles} />
            </div>
          )}

          {/* ── Paired result ── */}
          {result && patchFiles && isError && (
            <PairedResult
              text={resultText ?? ""}
              isEmpty={resultIsEmpty}
              isError={isError}
            />
          )}
          {result && !awaitingBody && !patchFiles && (
            resultDiff ? (
              <PairedDiffResult
                diff={resultDiff}
              />
            ) : (!resultIsEmpty || resultImages.length === 0) && (
              <PairedResult
                text={resultText ?? ""}
                isEmpty={resultIsEmpty}
                isError={isError}
              />
            )
          )}
        </div>
      )}
    </div>
  );
});

export const ResultImages = memo(function ResultImages({ images, isError }: { images: ImageContent[]; isError: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 8,
        flexWrap: "wrap",
        padding: "10px",
        background: "var(--bg)",
        borderTop: `1px solid ${isError ? "rgba(248,113,113,0.3)" : "rgba(34,197,94,0.15)"}`,
      }}
    >
      {images.map((image, index) => {
        const src = imageSource(image);
        if (!src) return null;
        return (
          <ImagePreview
            key={`${src}-${index}`}
            src={src}
            style={{ maxWidth: "100%" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt=""
              loading="lazy"
              style={{
                display: "block",
                maxWidth: "min(100%, 720px)",
                maxHeight: 520,
                borderRadius: 6,
                objectFit: "contain",
                border: "1px solid var(--border)",
              }}
            />
          </ImagePreview>
        );
      })}
    </div>
  );
});

export const PairedResult = memo(function PairedResult({ text, isEmpty, isError }: {
  text: string;
  isEmpty: boolean;
  isError: boolean;
}) {
  const { t } = useI18n();
  return (
    <ChunkedPreBlock
      text={text}
      kindLabel="工具输出"
      borderTop={`1px solid ${isError ? "rgba(248,113,113,0.3)" : "rgba(34,197,94,0.15)"}`}
      background={isError ? "rgba(248,113,113,0.04)" : "var(--bg)"}
      color={isError ? "#f87171" : (isEmpty ? "var(--text-dim)" : "var(--text-muted)")}
      maxHeight={400}
      isEmpty={isEmpty}
      emptyLabel={t("i18n.noOutput")}
    />
  );
});

const COMPACTION_AUTO_COLLAPSE_PLUGIN_ID = "compaction-auto-collapse";
const COMPACTION_PREFERENCES_CHANGE_EVENT = "pi:compaction-preferences-change";
const COMPACTION_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
const COMPACTION_LEGACY_STORAGE_KEY = `pi-enh-plugin-${COMPACTION_AUTO_COLLAPSE_PLUGIN_ID}`;

function isCompactionAutoCollapseEnabled(): boolean {
  return isEnhancementPluginEnabled(COMPACTION_AUTO_COLLAPSE_PLUGIN_ID);
}

function subscribeCompactionPreferences(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};

  const handleStorage = (event: StorageEvent) => {
    if (
      event.key === null
      || event.key === COMPACTION_SETTINGS_STORAGE_KEY
      || event.key === COMPACTION_LEGACY_STORAGE_KEY
    ) {
      onChange();
    }
  };

  window.addEventListener(COMPACTION_PREFERENCES_CHANGE_EVENT, onChange);
  window.addEventListener("pi-enh-settings-changed", onChange);
  window.addEventListener("pi-enh-state-change", onChange);
  window.addEventListener("storage", handleStorage);
  return () => {
    window.removeEventListener(COMPACTION_PREFERENCES_CHANGE_EVENT, onChange);
    window.removeEventListener("pi-enh-settings-changed", onChange);
    window.removeEventListener("pi-enh-state-change", onChange);
    window.removeEventListener("storage", handleStorage);
  };
}

function getCompactionPreferenceServerSnapshot(): boolean {
  // Preferences are browser-local. The server snapshot follows the canonical
  // default so the first server render is folded without reading user data.
  return true;
}

const useCompactionLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export const CompactionMessageView = memo(function CompactionMessageView({ message, cwd, sessionId }: { message: CustomMessage; cwd?: string; sessionId?: string | null }) {
  const { t } = useI18n();
  const summary = getMessageText(message.content);
  const parsedSummary = useMemo(() => parseCompactionSummary(summary), [summary]);
  const time = formatTime(message.timestamp);
  const collapseEnabled = useSyncExternalStore(
    subscribeCompactionPreferences,
    isCompactionAutoCollapseEnabled,
    getCompactionPreferenceServerSnapshot,
  );
  const [expanded, setExpanded] = useState(false);
  const previousCollapseEnabled = useRef(collapseEnabled);
  const disclosureId = useId();
  const bodyId = `pi-native-compaction-body-${disclosureId}`;
  const expandedNow = !collapseEnabled || expanded;
  const disclosureLabel = `${t(expandedNow ? "i18n.collapse" : "i18n.expand")} ${t("i18n.conversationCompacted")}`;
  const costNotice = getTranscriptNotices(message).find((notice) => notice.kind === "summary_cost" && notice.source === "compaction");

  useCompactionLayoutEffect(() => {
    if (collapseEnabled && !previousCollapseEnabled.current) {
      setExpanded(false);
    }
    previousCollapseEnabled.current = collapseEnabled;
  }, [collapseEnabled]);

  const toggleExpanded = () => setExpanded((current) => !current);

  return (
    <div style={{ marginBottom: 16 }}>
      <div
        data-pi-native-compaction="true"
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          overflow: "hidden",
          background: "var(--bg)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 10px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text-muted)",
          }}
        >
          {collapseEnabled ? (
            <button
              type="button"
              className="pi-native-compaction-title"
              aria-expanded={expandedNow}
              aria-controls={bodyId}
              onClick={toggleExpanded}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flex: 1,
                minWidth: 0,
                padding: 0,
                border: "none",
                background: "transparent",
                color: "inherit",
                font: "inherit",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 650 }}>
                compaction
              </span>
              {time && <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10 }}>{time}</span>}
            </button>
          ) : (
            <>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 650 }}>
                compaction
              </span>
              {time && <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10 }}>{time}</span>}
            </>
          )}
          {collapseEnabled && (
            <button
              type="button"
              className="pi-native-compaction-toggle-btn"
              aria-expanded={expandedNow}
              aria-controls={bodyId}
              aria-label={disclosureLabel}
              title={disclosureLabel}
              onClick={toggleExpanded}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 18,
                height: 18,
                marginLeft: 2,
                marginRight: -2,
                padding: 0,
                border: "none",
                background: "transparent",
                color: "var(--text-dim)",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <svg
                width="10"
                height="10"
                viewBox="0 0 10 10"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="pi-native-compaction-arrow"
                style={{ transform: expandedNow ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}
                aria-hidden="true"
              >
                <polyline points="2 3.5 5 6.5 8 3.5" />
              </svg>
            </button>
          )}
        </div>

        <div
          id={bodyId}
          className="pi-native-compaction-body"
          hidden={!expandedNow}
          style={{ padding: "11px 13px 12px" }}
        >
          <div style={{ color: "var(--text)", fontSize: "calc(15px + var(--chat-font-size-offset, 0px))", fontWeight: 700, lineHeight: 1.35 }}>
             {t("i18n.conversationCompacted")}
          </div>
          <div style={{ marginTop: 3, marginBottom: 10, color: "var(--text)", fontSize: "calc(14px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
             {t("i18n.compactionDescription")}
          </div>
          {costNotice && (
            <div style={{ marginBottom: 8, color: TRANSCRIPT_NOTICE_WARNING_COLOR, fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
              {transcriptNoticeText(t, costNotice)}
            </div>
          )}
          {parsedSummary.body ? (
            <MarkdownBody localPathActions sessionId={sessionId} cwd={cwd} className="markdown-compaction-message">{parsedSummary.body}</MarkdownBody>
          ) : (
             <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{t("i18n.noSummary")}</span>
          )}
          <CompactionFileMetadata readFiles={parsedSummary.readFiles} modifiedFiles={parsedSummary.modifiedFiles} />
        </div>
      </div>
    </div>
  );
});

function CompactionFileMetadata({ readFiles, modifiedFiles }: { readFiles: string[]; modifiedFiles: string[] }) {
  const { t } = useI18n();
  const total = readFiles.length + modifiedFiles.length;
  if (total === 0) return null;

  const parts = [];
  if (readFiles.length > 0) parts.push(`${readFiles.length} read`);
  if (modifiedFiles.length > 0) parts.push(`${modifiedFiles.length} modified`);

  return (
    <details className="compaction-file-details">
       <summary>{t("i18n.fileContext", { details: parts.join(", ") })}</summary>
       {modifiedFiles.length > 0 && <CompactionFileList title={t("i18n.modifiedFiles")} files={modifiedFiles} />}
       {readFiles.length > 0 && <CompactionFileList title={t("i18n.readFiles")} files={readFiles} />}
    </details>
  );
}

function CompactionFileList({ title, files }: { title: string; files: string[] }) {
  return (
    <div className="compaction-file-section">
      <div className="compaction-file-title">{title}</div>
      <ul className="compaction-file-list">
        {files.map((file) => (
          <li key={file}>{file}</li>
        ))}
      </ul>
    </div>
  );
}

export const CustomMessageView = memo(function CustomMessageView({ message, cwd, sessionId, onOpenFile }: { message: CustomMessage; cwd?: string; sessionId?: string | null; onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void }) {
  const { t } = useI18n();
  const text = getMessageText(message.content);
  const mail = useMemo(() => message.customType === "pi-mail" ? parsePeerMailDisplay(text) : null, [message.customType, text]);
  const [contentExpanded, setContentExpanded] = useState(() => mail ? !isEnhancementPluginEnabled("pi-mail-auto-collapse") : true);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [copied, copyMessageText] = useMessageCopy();
  const images = getMessageImages(message.content);
  const hasDetails = !mail && message.details !== undefined;
  const detailsText = hasDetails ? safeJson(message.details) : "";
  const title = mail ? "协作消息 · 已收到" : formatCustomType(message.customType);
  const time = formatTime(message.timestamp);

  useEffect(() => {
    if (!mail) return;
    const sync = () => setContentExpanded(!isEnhancementPluginEnabled("pi-mail-auto-collapse"));
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== "pi-enh-settings-v1" && event.key !== "pi-enh-plugin-pi-mail-auto-collapse") return;
      sync();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }, [mail]);

  const copyContent = () => copyMessageText(mail ? getReadablePeerMailText(mail) : text || detailsText);

  return (
    <div style={{ marginBottom: 16 }}>
      <div
        data-peer-mail={mail ? "true" : undefined}
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          overflow: "hidden",
          background: "var(--bg)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 10px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text-muted)",
            fontSize: 12,
          }}
        >
          <span style={{ color: "var(--text-muted)", fontFamily: mail ? "inherit" : "var(--font-mono)", fontSize: 11, fontWeight: 650 }}>
            {title}
          </span>
          {mail && !contentExpanded && <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{mail.subject}</span>}
          {time && <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10 }}>{time}</span>}
          {mail && <button type="button" aria-expanded={contentExpanded} aria-label={contentExpanded ? "收起协作消息" : "展开协作消息"} onClick={() => setContentExpanded(v => !v)} style={{ border: "none", background: "transparent", color: "var(--text-muted)", cursor: "pointer", padding: 4, flexShrink: 0 }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d={contentExpanded ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} /></svg>
          </button>}
        </div>

        {contentExpanded ? (
          <div style={{ padding: "6px 9px" }}>
            {images.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: text ? 8 : 0 }}>
                {images.map((img, i) => {
                  const src = imageSource(img);
                  if (!src) return null;
                  return (
                    <ImagePreview key={i} src={src}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={src}
                        alt=""
                        style={{ maxWidth: 240, maxHeight: 240, borderRadius: 6, objectFit: "contain", display: "block", border: "1px solid var(--border)" }}
                      />
                    </ImagePreview>
                  );
                })}
              </div>
            )}
             {mail ? <div style={{ fontSize: "var(--chat-content-font-size, 14px)", lineHeight: 1.65, overflowWrap: "anywhere" }}>
               <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", columnGap: 10, rowGap: 4, marginBottom: 12 }}>
                 <span style={{ color: "var(--text-dim)" }}>发件会话</span><span>{mail.from}</span>
                 <span style={{ color: "var(--text-dim)" }}>发送时间</span><time dateTime={mail.sent}>{formatPeerMailTime(mail.sent)}</time>
                 <span style={{ color: "var(--text-dim)" }}>主题</span><span style={{ fontWeight: 600 }}>{mail.subject}</span>
                 {mail.cc && <><span style={{ color: "var(--text-dim)" }}>抄送</span><span>{mail.cc}</span></>}
               </div>
               <div style={{ whiteSpace: "pre-wrap" }}>{mail.body}</div>
               <div style={{ color: "var(--text-dim)", fontSize: 12, marginTop: 12 }}>{PEER_MAIL_NOTICE}</div>
             </div> : text ? <MarkdownBody localPathActions sessionId={sessionId} className="markdown-custom-message" cwd={cwd} onOpenFile={onOpenFile}>{text}</MarkdownBody> : <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{t("i18n.noMessage")}</span>}
          </div>
        ) : !mail ? (
          <button
            onClick={() => setContentExpanded(true)}
            style={{
              display: "block",
              width: "100%",
              padding: "8px 10px",
              border: "none",
              background: "transparent",
              color: "var(--text-dim)",
              cursor: "pointer",
              fontSize: 12,
              textAlign: "left",
            }}
          >
             {text ? previewText(text) : t("i18n.showExtensionMessage")}
          </button>
        ) : null}

        {(!mail || contentExpanded) && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "4px 9px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-subtle)",
          }}
        >
          {text || detailsText ? (
            <button
              onClick={copyContent}
              style={{
                padding: "3px 7px",
                border: "none",
                background: "none",
                color: copied ? "var(--accent)" : "var(--text-dim)",
                cursor: "pointer",
                fontSize: 11,
              }}
            >
               {t("i18n.copy")}
            </button>
          ) : null}
          {hasDetails && (
            <button
              onClick={() => {
                setDetailsExpanded((v) => !v);
              }}
              style={{
                marginLeft: "auto",
                padding: "3px 7px",
                border: "none",
                background: "none",
                color: "var(--text-dim)",
                cursor: "pointer",
                fontSize: 11,
              }}
            >
              {detailsExpanded ? t("i18n.hideDetails") : t("i18n.showDetails")}
            </button>
          )}
        </div>
        )}

        {hasDetails && detailsExpanded && (
          <NativeCodeScanPre
            style={{
              margin: 0,
              padding: "9px 10px",
              borderTop: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text-muted)",
              fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
              lineHeight: 1.5,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              maxHeight: 360,
              overflow: "auto",
              fontFamily: "var(--font-mono)",
            }}
          >
            {detailsText}
          </NativeCodeScanPre>
        )}
      </div>
    </div>
  );
});

export const BashExecutionView = memo(function BashExecutionView({ message, sessionId }: { message: BashExecutionMessage; sessionId?: string }) {
  const { t } = useI18n();
  const [fullOutput, setFullOutput] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);

  const isPending = !message.output && message.exitCode === undefined && !message.cancelled;
  const isError = message.cancelled || (message.exitCode !== undefined && message.exitCode !== 0);
  const fullOutputUrl = sessionId && message.fullOutputPath
    ? `/api/agent/${encodeURIComponent(sessionId)}/bash-output?path=${encodeURIComponent(message.fullOutputPath)}`
    : null;
  const showFullButton = message.truncated && fullOutputUrl && fullOutput === null;
  const displayOutput = fullOutput ?? message.output;

  async function loadFullOutput() {
    if (!fullOutputUrl) return;
    setLoadingFull(true);
    setFullError(null);
    try {
      const res = await fetch(fullOutputUrl);
      const d = await res.json() as { success?: boolean; data?: { output?: string }; error?: string };
      if (d.success) {
        setFullOutput(d.data?.output ?? "");
      } else {
        setFullError(d.error ?? "failed");
      }
    } catch (e) {
      setFullError(String(e));
    } finally {
      setLoadingFull(false);
    }
  }

  // Reuse the existing ToolCallBlock so user-run bash looks identical to an
  // agent-run bash tool call: same header, collapse behavior, result pane.
  // Synthesize an equivalent ToolCallContent + ToolResultMessage pair.
  const toolName = message.excludeFromContext ? "bash (local)" : "bash";
  const block: ToolCallContent = {
    type: "toolCall",
    toolCallId: `bash-${message.timestamp ?? ""}`,
    toolName,
    input: { command: message.command },
  };
  const result: ToolResultMessage | undefined = isPending
    ? undefined
    : {
        role: "toolResult",
        toolCallId: block.toolCallId,
        toolName,
        content: displayOutput ? [{ type: "text", text: displayOutput }] : [],
        isError,
        timestamp: message.timestamp,
      };

  return (
    <div style={{ margin: "6px 0" }}>
      <ToolCallBlock block={block} result={result} />
      {message.truncated && !fullOutputUrl && message.fullOutputError && (
        <div style={{ padding: "4px 10px", fontSize: 11, marginTop: -1, color: "var(--text-dim)" }}>
          {t("chat.fullOutputNotSaved", { error: message.fullOutputError })}
        </div>
      )}
      {message.truncated && fullOutputUrl && (
        <div style={{ padding: "4px 10px", fontSize: 11, marginTop: -1 }}>
          {showFullButton && (
            <button
              onClick={loadFullOutput}
              disabled={loadingFull}
              style={{ background: "none", border: "none", color: "var(--accent)", cursor: loadingFull ? "default" : "pointer", fontSize: 11, padding: 0, textDecoration: "underline" }}
            >
              {loadingFull ? "loading…" : "view full output"}
            </button>
          )}
          <a
            href={`${fullOutputUrl}&download=1`}
            style={{ marginLeft: showFullButton ? 10 : 0, color: "var(--accent)", fontSize: 11, textDecoration: "underline" }}
          >
            download full output
          </a>
          {fullError && <span style={{ marginLeft: 6, color: "var(--text-dim)", fontSize: 11 }}>({fullError})</span>}
        </div>
      )}
    </div>
  );
});
