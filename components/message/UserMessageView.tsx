"use client";

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MarkdownBody } from "../MarkdownBody";
import { ExpandableBlock, EXPANDABLE_TITLE_STYLE } from "../ExpandableBlock";
import { SessionReferenceBlock } from "../SessionReferenceBlock";
import { ImagePreview } from "../ImagePreview";
import { AttachmentVideoThumbnail } from "../AttachmentVideoThumbnail";
import type { LiveTaskTiming } from "../NativeLiveStopwatch";
import { useI18n } from "@/hooks/useI18n";
import { splitSessionReferences } from "@/lib/session-reference-block";
import { getFileApiUrl } from "@/lib/file-paths";
import { isVideoPath } from "@/lib/file-types";
import type { FileLinkTarget } from "@/lib/file-links";
import { parseSkillExpansion, skillExpansionToCommand } from "@/lib/slash-display";
import { parseUserMessageAttachments } from "@/lib/message-file-attachments";
import { parseSystemInterruptText } from "@/lib/message-display";
import { encodePathForApi } from "@/lib/file-upload-client";
import type { ImageContent, TextContent, UserMessage } from "@/lib/types";
import {
  SafeMarkdownBody,
  formatTime,
  parseSerializedQuoteBlocks,
  replaceUserMessageText,
  stripDimensionNotes,
  stripSerializedAnnotationBlocks,
  useMessageCopy,
} from "./message-view-helpers";
import { InlineQuoteChip } from "../InlineQuoteChip";

const USER_MESSAGE_COLLAPSED_HEIGHT = 128;
const USER_MESSAGE_COLLAPSE_THRESHOLD = 148;

function measureCollapsedLineHeight(el: HTMLElement, maxPx: number): number | null {
  const containerRect = el.getBoundingClientRect();
  if (containerRect.height <= 0) return null;
  const blocks = Array.from(el.querySelectorAll<HTMLElement>("p, li, blockquote, pre, h1, h2, h3, h4, h5, h6, tr"));
  if (blocks.length === 0 || typeof el.ownerDocument?.createRange !== "function") return null;
  let bestBottom = 0;
  for (const block of blocks) {
    if (block.tagName === "PRE") {
      const br = block.getBoundingClientRect();
      const bottom = br.bottom - containerRect.top;
      if (bottom <= maxPx + 2 && bottom > bestBottom) bestBottom = bottom;
      continue;
    }
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(block);
    const rects = Array.from(range.getClientRects());
    const lines: Array<{ top: number; bottom: number }> = [];
    for (const r of rects) {
      if (r.width <= 0 || r.height <= 0) continue;
      const top = r.top - containerRect.top;
      const bottom = r.bottom - containerRect.top;
      const mid = (top + bottom) / 2;
      const existing = lines.find((line) => Math.abs((line.top + line.bottom) / 2 - mid) < 8);
      if (existing) {
        existing.top = Math.min(existing.top, top);
        existing.bottom = Math.max(existing.bottom, bottom);
      } else {
        lines.push({ top, bottom });
      }
    }
    for (const line of lines) {
      if (line.bottom <= maxPx + 2 && line.bottom > bestBottom) {
        bestBottom = line.bottom;
      }
    }
  }
  return bestBottom >= 44 ? Math.ceil(bestBottom) : null;
}

export const UserMessageView = memo(function UserMessageView({ message, cwd, sessionId, executionEngine, connectionId, composerFilePasteEnabled, onOpenFile, entryId, onFork, forking, onNavigate, onEditContent, turnNumber }: {
  message: UserMessage;
  liveTaskTiming?: LiveTaskTiming | null;
  cwd?: string;
  sessionId?: string;
  executionEngine?: "pi" | "codex" | "acp";
  connectionId?: string | null;
  composerFilePasteEnabled: boolean;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  entryId?: string;
  onFork?: (entryId: string) => void;
  forking?: boolean;
  onNavigate?: (entryId: string) => Promise<boolean>;
  onEditContent?: (message: UserMessage) => void;
  turnNumber?: number;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [copyFocused, setCopyFocused] = useState(false);
  const [copied, copyMessageText] = useMessageCopy();
  const [isExpanded, setIsExpanded] = useState(false);
  const [isCollapsible, setIsCollapsible] = useState(false);
  const [collapsedMaxHeight, setCollapsedMaxHeight] = useState<number>(USER_MESSAGE_COLLAPSED_HEIGHT);
  const textContentRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const [animateSendEnter, setAnimateSendEnter] = useState(() => {
    const ts = typeof message.timestamp === "number" ? message.timestamp : 0;
    return ts > 0 && Math.abs(Date.now() - ts) < 1500;
  });
  useEffect(() => {
    if (!animateSendEnter) return;
    const timer = window.setTimeout(() => setAnimateSendEnter(false), 430);
    return () => window.clearTimeout(timer);
  }, [animateSendEnter]);

  const sourceContent =
    typeof message.content === "string"
      ? message.content
      : message.content
          .filter((b): b is TextContent => b.type === "text")
          .map((b) => b.text)
          .join("\n");
  const systemInterrupt = useMemo(() => parseSystemInterruptText(sourceContent), [sourceContent]);
  const rawContent = stripDimensionNotes(stripSerializedAnnotationBlocks(sourceContent));
  const parsedMessageContent = useMemo(() => {
    return parseUserMessageAttachments(rawContent, { displayLegacyFilenames: true });
  }, [rawContent]);
  const content = composerFilePasteEnabled ? parsedMessageContent.cleanText : rawContent;
  const fileAttachments = composerFilePasteEnabled ? parsedMessageContent.attachments : [];
  const parsedQuotes = useMemo(() => parseSerializedQuoteBlocks(content), [content]);
  const displayContent = parsedQuotes.quotes.length > 0 ? parsedQuotes.body : content;

  const imageBlocks: ImageContent[] =
    typeof message.content === "string"
      ? []
      : message.content.filter((b): b is ImageContent => b.type === "image");

  const skill = useMemo(() => parseSkillExpansion(displayContent), [displayContent]);
  const commandText = skill ? skillExpansionToCommand(displayContent) : null;
  const userText = skill ? skill.args : displayContent;
  const segments = useMemo(() => splitSessionReferences(userText), [userText]);

  useLayoutEffect(() => {
    const el = textContentRef.current;
    if (!el) {
      setIsCollapsible(false);
      return;
    }
    const measure = () => {
      const next = el.scrollHeight > USER_MESSAGE_COLLAPSE_THRESHOLD;
      setIsCollapsible((prev) => (prev === next ? prev : next));
      if (next) {
        const snapped = measureCollapsedLineHeight(el, USER_MESSAGE_COLLAPSED_HEIGHT);
        const height = snapped ?? USER_MESSAGE_COLLAPSED_HEIGHT;
        setCollapsedMaxHeight((prev) => (prev === height ? prev : height));
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [userText, skill, segments.length]);

  const isCollapsed = isCollapsible && !isExpanded;

  useEffect(() => {
    if (!isExpanded || !isCollapsible) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (bubbleRef.current?.contains(target)) return;
      if (target.closest(".pi-enh-quote-bar, [data-pi-native-selection-toolbar=\"true\"]")) return;
      setIsExpanded(false);
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
  }, [isExpanded, isCollapsible]);

  const time = formatTime(message.timestamp);
  const canFork = !!entryId && !!onFork && (message.forkable ?? true);
  // 保留原始完整文本内容 (包括附件 marker 等完整元信息)，绝不因剔除 marker 导致复制残缺
  const copyTarget = commandText ?? sourceContent;
  const editTarget = commandText ? replaceUserMessageText(message, commandText) : message;

  const imageBlocksNode = imageBlocks.length > 0 && (
    <div data-user-message-images="true" style={{ display: "flex", justifyContent: "flex-end", gap: 6, flexWrap: "wrap", maxWidth: "85%", marginBottom: content || fileAttachments.length > 0 ? 8 : 0 }}>
      {imageBlocks.map((img, i) => {
        // lib/types.ts ImageContent uses {source:{type,data,media_type,url}}
        // pi-ai on-disk format uses flat {data, mimeType} — handle both
        const flat = img as unknown as { data?: string; mimeType?: string };
        const src = img.source
          ? img.source.type === "base64"
            ? `data:${img.source.media_type};base64,${img.source.data}`
            : img.source.url ?? ""
          : flat.data
            ? `data:${flat.mimeType};base64,${flat.data}`
            : "";
        return (
          <ImagePreview key={i} src={src}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt=""
              style={{ width: 120, height: 120, maxWidth: "100%", boxSizing: "border-box", borderRadius: 10, objectFit: "cover", display: "block", border: "1px solid var(--ow-border, var(--border))" }}
            />
          </ImagePreview>
        );
      })}
    </div>
  );

  const resolveControlledPath = (serverRelativePath: string): string => {
    if (!serverRelativePath) return "";
    const normalized = serverRelativePath.replace(/\\/g, "/");
    if (/^[a-zA-Z]:[\\/]/.test(serverRelativePath) || normalized.startsWith("/")) {
      return serverRelativePath;
    }
    if (!cwd) return serverRelativePath;
    const sep = cwd.includes("\\") ? "\\" : "/";
    return cwd.replace(/[\\/]+$/, "") + sep + serverRelativePath.replace(/^\/+/, "");
  };

  const fileAttachmentsNode = fileAttachments.length > 0 && (
    <div
      data-testid="user-message-attachments-container"
      style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: content ? 8 : 0 }}
    >
      {fileAttachments.map((att) => {
        const controlledPath = resolveControlledPath(att.serverRelativePath);
        const isVideo = isVideoPath(controlledPath);
        const downloadUrl = controlledPath
          ? getFileApiUrl(controlledPath, "download", sessionId, undefined, executionEngine, connectionId)
          : "";
        const previewLabel = isVideo ? "播放视频" : "查看附件";
        return (
          <div
            key={att.id}
            data-testid="user-message-attachment-card"
            title={isVideo ? `播放视频：${att.name}` : undefined}
            onClick={() => {
              if (onOpenFile && controlledPath) {
                onOpenFile(controlledPath);
              }
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 10px",
              background: "rgba(255, 255, 255, 0.05)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              fontSize: 12,
              color: "var(--text)",
              cursor: onOpenFile ? "pointer" : "default",
              userSelect: "none",
            }}
          >
            {isVideo ? <AttachmentVideoThumbnail src={getFileApiUrl(controlledPath, "read", sessionId, undefined, executionEngine, connectionId)} /> : <span style={{ fontSize: 16 }} aria-hidden="true">📄</span>}
            <div style={{ display: "flex", flexDirection: "column", minWidth: 0, maxWidth: 220 }}>
              <span
                style={{
                  fontWeight: 500,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={att.name}
              >
                {att.name}
              </span>
              {att.sizeStr && (
                <span style={{ fontSize: 10, color: "var(--text-muted)" }}>
                  {att.sizeStr}
                </span>
              )}
            </div>
            {onOpenFile && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFile(controlledPath);
                }}
                title={previewLabel}
                aria-label={previewLabel}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--accent)",
                  cursor: "pointer",
                  padding: "2px 4px",
                  borderRadius: 4,
                  display: "flex",
                  alignItems: "center",
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {isVideo ? <path d="M8 5v14l11-7z" /> : <>
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                  </>}
                </svg>
              </button>
            )}
            {downloadUrl && (
              <a
                href={downloadUrl}
                download={att.name || undefined}
                onClick={(event) => event.stopPropagation()}
                title={t("i18n.downloadFile")}
                aria-label={t("i18n.downloadFile")}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--accent)",
                  cursor: "pointer",
                  padding: "2px 4px",
                  borderRadius: 4,
                  display: "flex",
                  alignItems: "center",
                  textDecoration: "none",
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </a>
            )}
          </div>
        );
      })}
    </div>
  );
  const canNavigate = !!entryId && !!onNavigate;

  const copyContent = () => copyMessageText(copyTarget);

  if (systemInterrupt) {
    return (
      <div
        data-message-role="system-interrupt"
        data-system-interrupt="true"
        data-system-interrupt-rule={systemInterrupt.rule}
        style={{ marginBottom: 12, display: "flex", flexDirection: "column", alignItems: "flex-start" }}
      >
        <details
          style={{
            maxWidth: "min(680px, 92%)",
            background: "color-mix(in srgb, var(--warning, #f59e0b) 8%, var(--bg-surface, var(--bg)))",
            border: "1px solid color-mix(in srgb, var(--warning, #f59e0b) 28%, var(--border))",
            borderRadius: 10,
            padding: "6px 10px",
            fontSize: 12,
            color: "var(--text-muted)",
          }}
        >
          <summary
            style={{
              cursor: "pointer",
              listStyle: "none",
              display: "flex",
              alignItems: "center",
              gap: 6,
              color: "var(--text-dim, var(--text-muted))",
              userSelect: "none",
            }}
          >
            <span aria-hidden="true" style={{ fontSize: 12 }}>🛡️</span>
            <span style={{ fontWeight: 500, color: "var(--text)" }}>
              安全守卫中断 · {systemInterrupt.rule}
            </span>
            {systemInterrupt.matchedExcerpt && (
              <code
                style={{
                  fontSize: 11,
                  padding: "1px 5px",
                  borderRadius: 4,
                  background: "var(--bg-hover, rgba(255,255,255,0.06))",
                  color: "var(--text-muted)",
                  maxWidth: 220,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {systemInterrupt.matchedExcerpt}
              </code>
            )}
            {time && (
              <span style={{ marginLeft: "auto", fontSize: 11, opacity: 0.7 }}>{time}</span>
            )}
          </summary>
          <div style={{ marginTop: 6, paddingTop: 6, borderTop: "1px solid var(--border)", lineHeight: 1.5, color: "var(--text-muted)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {systemInterrupt.compliance}
          </div>
        </details>
      </div>
    );
  }

  return (
    <div
      data-message-role="user"
      data-awp-send-enter={animateSendEnter ? "true" : undefined}
      style={{ marginBottom: 16, display: "flex", flexDirection: "column", alignItems: "flex-end" }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {imageBlocksNode}
      {(!imageBlocks.length || Boolean(content) || fileAttachments.length > 0 || Boolean(commandText)) && (
      <div style={{ display: "flex", alignItems: "flex-end", gap: 6, maxWidth: "85%" }}>
        <div
          ref={bubbleRef}
          data-user-message-bubble="true"
          data-user-message-collapsed={isCollapsed ? "true" : undefined}
          data-user-message-expanded={isCollapsible && isExpanded ? "true" : undefined}
          title={isCollapsed ? "点击展开" : undefined}
          onClick={(event) => {
            if (!isCollapsed) return;
            const target = event.target as HTMLElement | null;
            if (target?.closest("a, button, summary, input, textarea, select, [role=\"button\"]")) return;
            const selectedText = window.getSelection()?.toString() ?? "";
            if (selectedText.trim().length > 0) return;
            setIsExpanded(true);
          }}
          style={{
            position: "relative",
            overflow: isCollapsed ? "hidden" : undefined,
            flex: 1,
            minWidth: 0,
            background: "var(--user-bg)",
            border: "1px solid var(--user-border, var(--ow-border, var(--border)))",
            borderRadius: 24,
            padding: "12px 18px",
            fontSize: "calc(14px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.6,
            color: "var(--user-fg, var(--text))",
            wordBreak: "break-word",
            cursor: isCollapsed ? "pointer" : undefined,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
            {fileAttachmentsNode}
            {skill && (
              <ExpandableBlock
                label={t("chat.skillBlock")}
                title={<span style={{ ...EXPANDABLE_TITLE_STYLE, color: "var(--text)" }}>{skill.name}</span>}
              >
                <MarkdownBody localPathActions sessionId={sessionId ?? null} className="markdown-user-message" cwd={cwd} onOpenFile={onOpenFile}>{skill.content}</MarkdownBody>
              </ExpandableBlock>
            )}
            {(segments.length > 0 || parsedQuotes.quotes.length > 0) && (
              <div
                ref={textContentRef}
                data-user-message-text-wrap="true"
                className={`awp-user-bubble-collapsible${isCollapsed ? " is-collapsed" : ""}`}
                style={isCollapsed ? { maxHeight: collapsedMaxHeight } : undefined}
              >
                {parsedQuotes.quotes.length > 0 ? (
                  <div className="awp-user-bubble-inline-quote-flow">
                    <span className="awp-inline-quote-chips-inline" data-testid="user-bubble-inline-quotes">
                      {parsedQuotes.quotes.map((q, qIdx) => (
                        <InlineQuoteChip
                          key={`bubble-quote-${q.index}-${qIdx}`}
                          quote={q.text}
                          comment={q.comment}
                          variant="bubble"
                          index={qIdx}
                          maxChars={26}
                        />
                      ))}
                    </span>
                    {segments.map((segment, index) => (
                      segment.kind === "reference"
                        ? <SessionReferenceBlock key={`reference-${index}`} reference={segment} />
                        : <SafeMarkdownBody key={`text-${index}`} localPathActions sessionId={sessionId ?? null} className="markdown-user-message awp-user-bubble-scroll" cwd={cwd} onOpenFile={onOpenFile}>{segment.text}</SafeMarkdownBody>
                    ))}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                    {segments.map((segment, index) => (
                      segment.kind === "reference"
                        ? <SessionReferenceBlock key={`reference-${index}`} reference={segment} />
                        : <SafeMarkdownBody key={`text-${index}`} localPathActions sessionId={sessionId ?? null} className="markdown-user-message awp-user-bubble-scroll" cwd={cwd} onOpenFile={onOpenFile}>{segment.text}</SafeMarkdownBody>
                    ))}
                  </div>
                )}
              </div>
            )}
            {isCollapsible && isExpanded && (
              <div className="awp-user-bubble-toggle-row">
                <button
                  type="button"
                  className="awp-user-bubble-toggle"
                  data-user-message-toggle="true"
                  aria-expanded="true"
                  aria-label="收起消息"
                  title="收起消息"
                  onClick={(event) => {
                    event.stopPropagation();
                    setIsExpanded(false);
                  }}
                >
                  <svg className="awp-user-bubble-toggle-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
              </div>
            )}
          </div>
          {isCollapsed && (
            <div className="awp-user-bubble-collapse-fade">
              <button
                type="button"
                className="awp-user-bubble-toggle"
                data-user-message-toggle="true"
                aria-expanded="false"
                aria-label="展开消息"
                title="展开消息"
                onClick={(event) => {
                  event.stopPropagation();
                  setIsExpanded(true);
                }}
              >
                <svg className="awp-user-bubble-toggle-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </div>
          )}
        </div>

      </div>
      )}

      {/* Bottom row: action buttons + timestamp */}
      {(time || canFork || canNavigate || true) && (
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "flex-end",
          gap: 6, marginTop: 3,
        }}>
          {/* The enhancement owns descendants of this intentionally empty host. */}
          <div
            data-pi-enh-message-metrics-host="true"
            data-pi-enh-message-role="user"
            data-pi-native-live-timer-owner="true"
            style={{ display: "inline-flex", alignItems: "center", gap: 6, marginRight: "auto" }}
          />
          <div style={{
            display: "flex", gap: 3,
            opacity: hovered || copyFocused ? 1 : 0,
            pointerEvents: hovered ? "auto" : "none",
            transition: "opacity 0.12s",
          }}>
            <button
              onClick={copyContent}
              onFocus={() => setCopyFocused(window.matchMedia("(hover: hover) and (pointer: fine)").matches)}
              onBlur={() => setCopyFocused(false)}
               title={t("i18n.copyMessage")}
              className="ow-msg-action-btn"
              style={copied ? { color: "var(--text)" } : undefined}
            >
              {copied ? (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              )}
               {t("i18n.copy")}
            </button>
          </div>
          {(canFork || canNavigate) && (
            <div style={{
              display: "flex", gap: 3,
              opacity: (hovered || forking) ? 1 : 0,
              pointerEvents: (hovered || forking) ? "auto" : "none",
              transition: "opacity 0.12s",
            }}>
              {canNavigate && (
                <button
                  onClick={() => void onNavigate!(entryId!).then((navigated) => {
                    if (navigated) onEditContent?.(editTarget);
                  })}
                   title={t("i18n.editFromHereTitle")}
                  className="ow-msg-action-btn" 
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="15 10 20 15 15 20" />
                    <path d="M4 4v7a4 4 0 0 0 4 4h12" />
                  </svg>
                   {t("i18n.editFromHere")}
                </button>
              )}
              {canFork && (
                <button
                  onClick={() => { onFork!(entryId!); }}
                  disabled={forking}
                   title={forking ? t("i18n.creatingSession") : t("i18n.newSessionTitle")}
                  className="ow-msg-action-btn"
                  style={{
                    color: forking ? "var(--text)" : undefined,
                    cursor: forking ? "not-allowed" : "pointer",
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="6" y1="3" x2="6" y2="15" />
                    <circle cx="18" cy="6" r="3" />
                    <circle cx="6" cy="18" r="3" />
                    <path d="M18 9a9 9 0 0 1-9 9" />
                  </svg>
                   {forking ? t("i18n.creating") : t("i18n.newSession")}
                </button>
              )}
            </div>
          )}
          {typeof turnNumber === "number" && (
            <span
              className="pi-enh-turn-number-badge"
              data-turn-number={String(turnNumber)}
              title={`第 ${turnNumber} 轮对话`}
            >
              #{turnNumber}
            </span>
          )}
          {time && <span style={{ fontSize: 10, color: "var(--text-dim)" }}>{time}</span>}
        </div>
      )}
    </div>
  );
});
