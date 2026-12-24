"use client";

import React, { useEffect, useState } from "react";
import { getFileIcon } from "../FileIcons";
import { formatAttachmentSize } from "@/lib/message-file-attachments";
import { LazyAttachmentImagePreview } from "./ChatInputLazyControls";
import { isVideoAttachmentFile } from "./ChatInputMediaHelpers";
import { NativeDisabledComposerModeNotice } from "./NativeComposerModeControls";
import { referenceTitle } from "@/lib/session-reference-target";
import { ModelErrorBanner, ModelNoticeBanner } from "./chat-input-helpers";

const RING_RADIUS = 10.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RING_CLOSE_MS = 280;
const RING_REVEAL_MS = 520;

function ImageRingProgressOverlay({
  progress,
  phase,
}: {
  progress: number;
  phase: "loading" | "completing" | "revealing";
}) {
  const clamped = Math.max(0, Math.min(100, progress));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped / 100);
  return (
    <span
      className={`chat-composer-thumb-mask is-${phase}`}
      data-pi-image-ring-phase={phase}
      aria-hidden="true"
    >
      <svg
        className="chat-composer-thumb-ring"
        width="24"
        height="24"
        viewBox="0 0 28 28"
        fill="none"
      >
        <circle
          className="chat-composer-thumb-ring-track"
          cx="14"
          cy="14"
          r={RING_RADIUS}
          strokeWidth="2.2"
        />
        <circle
          className="chat-composer-thumb-ring-arc"
          cx="14"
          cy="14"
          r={RING_RADIUS}
          strokeWidth="2.2"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
        />
      </svg>
    </span>
  );
}

function ComposerAttachedImageThumb({
  img,
  index,
  attachedImages,
  draftKey,
  isCodexActive,
  handleImageEditSave,
  removeImage,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  img: any;
  index: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  attachedImages: any[];
  draftKey?: string;
  isCodexActive: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleImageEditSave: any;
  removeImage: (index: number) => void;
}) {
  const startProgress = typeof img?.initialRingProgress === "number"
    ? Math.max(12, Math.min(88, img.initialRingProgress))
    : 22;
  const justCompletedAt = typeof img?.justCompletedAt === "number" ? img.justCompletedAt : null;
  const [phase, setPhase] = useState<"completing" | "revealing" | "ready">(() =>
    justCompletedAt !== null && Date.now() - justCompletedAt < 800 ? "completing" : "ready",
  );
  const [ringProgress, setRingProgress] = useState<number>(() =>
    justCompletedAt !== null && Date.now() - justCompletedAt < 800 ? startProgress : 100,
  );

  useEffect(() => {
    const isFresh = justCompletedAt !== null && Date.now() - justCompletedAt < 800;
    if (!isFresh) {
      setPhase("ready");
      setRingProgress(100);
      return;
    }
    setPhase("completing");
    setRingProgress(startProgress);
    let raf1: number | null = null;
    let raf2: number | null = null;
    if (typeof requestAnimationFrame === "function") {
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setRingProgress(100));
      });
    } else {
      setRingProgress(100);
    }
    const revealTimer = setTimeout(() => setPhase("revealing"), RING_CLOSE_MS);
    const doneTimer = setTimeout(() => setPhase("ready"), RING_REVEAL_MS);
    return () => {
      if (raf1 !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf1);
      if (raf2 !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf2);
      clearTimeout(revealTimer);
      clearTimeout(doneTimer);
    };
  }, [img?.previewUrl, justCompletedAt, startProgress]);

  const size = isCodexActive ? 44 : 56;
  const isMasked = phase !== "ready";

  return (
    <div
      className="chat-composer-thumb-item"
      data-image-sync-state={phase}
      style={{ position: "relative", flexShrink: 0 }}
    >
      <div
        className={`chat-composer-thumb-frame${isMasked ? ` is-${phase}` : ""}`}
        style={{ width: size, height: size }}
      >
        <LazyAttachmentImagePreview
          key={img.previewUrl}
          src={img.previewUrl}
          nativeOwner={true}
          editContext={{
            index,
            expectedImage: img,
            sessionKey: draftKey,
            replace: (replacement: { data: string; mimeType: string; previewUrl?: string }) =>
              handleImageEditSave(index, img, draftKey, replacement),
          }}
          galleryContext={{
            items: attachedImages.map((item: { previewUrl?: string }, idx: number) => ({
              src: item.previewUrl,
              alt: `第 ${idx + 1} 张截图`,
              editContext: {
                index: idx,
                expectedImage: item,
                sessionKey: draftKey,
                replace: (rep: { data: string; mimeType: string; previewUrl?: string }) =>
                  handleImageEditSave(idx, item, draftKey, rep),
              },
            })),
            initialIndex: index,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={img.previewUrl}
            alt=""
            className={`chat-composer-thumb-img${phase === "completing" ? " is-loading" : ""}`}
            style={{ width: size, height: size, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)", display: "block" }}
          />
        </LazyAttachmentImagePreview>
        {isMasked && <ImageRingProgressOverlay progress={ringProgress} phase={phase} />}
      </div>
      <button
        type="button"
        aria-label="移除图片"
        title="移除图片"
        onClick={() => removeImage(index)}
        style={{
          position: "absolute", top: -4, right: -4, zIndex: 3,
          width: 16, height: 16, borderRadius: "50%",
          background: "var(--bg-panel)", border: "1px solid var(--border)",
          display: "flex", alignItems: "center", justifyContent: "center",
          cursor: "pointer", padding: 0, color: "var(--text-muted)",
        }}
      >
        <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <line x1="1" y1="1" x2="7" y2="7" /><line x1="7" y1="1" x2="1" y2="7" />
        </svg>
      </button>
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ChatInputBanners({ ctx }: { ctx: any }) {
  const {
    attachedFiles,
    attachedImages,
    pendingImages = [],
    attachedReferences,
    referenceTooltip,
    removeSessionReference,
    bashExcluded,
    bashMode,
    compact,
    compactError,
    compactErrorDismissed,
    compactResultDismissed,
    compactResultText,
    composerFilePasteEnabled,
    currentPromptSessionId,
    documentPickerError,
    draftKey,
    fontSize,
    handleImageEditSave,
    handleRemoveFile,
    handleRetryFile,
    isCodexActive,
    isImageProcessing,
    model,
    modelError,
    modelList,
    modesEnabled,
    removeImage,
    retryInfo,
    setCompactErrorDismissed,
    setCompactResultDismissed,
    setDocumentPickerError,
    setImageWarningDismissed,
    setVideoPreviewFile,
    showImageUnsupportedWarning,
    t,
    tooManyImagesNotice
  } = ctx;
  return (
        <div className={isCodexActive ? "chat-composer-banner-stack" : ""}>
        {!compact && !modesEnabled && <NativeDisabledComposerModeNotice key={currentPromptSessionId ?? ""} sessionId={currentPromptSessionId} />}
        <ModelErrorBanner error={modelError} />
        {tooManyImagesNotice && (
          <ModelNoticeBanner tone="error" title={tooManyImagesNotice.title} body={tooManyImagesNotice.body} />
        )}
        {documentPickerError && (
          <ModelNoticeBanner
            tone="error"
            title={documentPickerError}
            body={null}
            onClose={() => setDocumentPickerError(null)}
          />
        )}
        {showImageUnsupportedWarning && (() => {
          const entry = modelList?.find((m: { provider?: string; id?: string; name?: string }) => m.provider === model?.provider && m.id === model?.modelId);
          return (
            <ModelNoticeBanner
              tone="warning"
              title={t("chat.imageNotSupportedTitle")}
              body={t("chat.imageNotSupportedBody", { model: entry?.name || model?.modelId || "" })}
              onClose={() => setImageWarningDismissed(true)}
            />
          );
        })()}
        {/* Retry banner (full composer renders retry status in the unified bottom status bar) */}
        {compact && retryInfo && (
          <div style={{
            marginBottom: 8, padding: "5px 10px",
            background: "rgba(234,179,8,0.08)", border: "1px solid rgba(234,179,8,0.25)",
            borderRadius: 6, fontSize: 12, color: "rgba(180,130,0,0.9)",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
             {t("chat.retrying", { attempt: retryInfo.attempt, max: retryInfo.maxAttempts })}{retryInfo.errorMessage && <span style={{ opacity: 0.7, marginLeft: 4 }}>— {retryInfo.errorMessage}</span>}
          </div>
        )}
        {compactResultText && !compactResultDismissed && (
          <div style={{
            marginBottom: 8, padding: "5px 10px",
            background: "rgba(16,185,129,0.08)", border: "1px solid rgba(16,185,129,0.24)",
            borderRadius: 6, fontSize: 12, color: "rgba(5,150,105,0.95)",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <span style={{ flex: 1, minWidth: 0 }}>{compactResultText}</span>
            <button
              type="button"
              onClick={() => setCompactResultDismissed(true)}
              aria-label={t("chat.close")}
              style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", opacity: 0.7, padding: "0 2px", fontSize: 13, lineHeight: 1 }}
            >×</button>
          </div>
        )}
        {compactError && !compactErrorDismissed && (
          <div
            role="alert"
            style={{
              marginBottom: 8,
              padding: "7px 10px",
              background: "rgba(239,68,68,0.07)",
              border: "1px solid rgba(239,68,68,0.3)",
              borderRadius: 6,
              color: "#ef4444",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              lineHeight: 1.5,
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
            }}
          >
            <div style={{ flex: 1, minWidth: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{compactError}</div>
            <button
              type="button"
              onClick={() => setCompactErrorDismissed(true)}
              aria-label={t("chat.close")}
              style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", opacity: 0.7, padding: "0 2px", fontSize: 13, lineHeight: 1, flexShrink: 0 }}
            >×</button>
          </div>
        )}
        {bashMode && (
          <div className="text-xs px-2 py-1" style={{ color: bashExcluded ? "var(--text-muted)" : "var(--accent)", marginTop: 4 }}>
             {t("chat.shell")} · {bashExcluded ? t("chat.outputLocal") : t("chat.outputModel")}
          </div>
        )}
        {/* Quoted sessions */}
        {Array.isArray(attachedReferences) && attachedReferences.length > 0 && (
          <div style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
            {attachedReferences.map((reference: { id: string; title: string; cwd?: string; modified?: string }) => (
              <span
                key={reference.id}
                title={referenceTooltip(reference)}
                style={{
                  display: "flex", alignItems: "center", gap: 4,
                  maxWidth: 260, padding: "3px 4px 3px 7px",
                  border: "1px solid color-mix(in srgb, var(--accent) 30%, transparent)", borderRadius: 6,
                  background: "color-mix(in srgb, var(--accent) 8%, var(--bg-panel))",
                  color: "var(--text)", fontSize: 12,
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--accent)" }} aria-hidden="true">
                  <path d="M8 8h8M8 12h8M8 16h5" /><rect x="4" y="4" width="16" height="16" rx="2" />
                </svg>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {referenceTitle(reference)}
                </span>
                <button
                  type="button"
                  onClick={() => removeSessionReference(reference.id)}
                  aria-label={t("chat.removeReference")}
                  title={t("chat.removeReference")}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 16, height: 16, flexShrink: 0, padding: 0,
                    border: "none", borderRadius: 4, background: "none",
                    color: "var(--text-dim)", cursor: "pointer",
                  }}
                >
                  <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                    <line x1="1" y1="1" x2="7" y2="7" /><line x1="7" y1="1" x2="1" y2="7" />
                  </svg>
                </button>
              </span>
            ))}
          </div>
        )}
        {/* Image previews */}
        {(attachedImages.length > 0 || pendingImages.length > 0) && (
          <div
            className={isCodexActive ? "chat-composer-attachments" : ""}
            style={{
              display: "flex",
              gap: 6,
              marginBottom: isCodexActive ? 0 : 6,
              flexWrap: isCodexActive ? "nowrap" : "wrap",
            }}
          >
            {attachedImages.map((img: { previewUrl?: string; justCompletedAt?: number; initialRingProgress?: number }, i: number) => (
              <ComposerAttachedImageThumb
                key={img.previewUrl || i}
                img={img}
                index={i}
                attachedImages={attachedImages}
                draftKey={draftKey}
                isCodexActive={isCodexActive}
                handleImageEditSave={handleImageEditSave}
                removeImage={removeImage}
              />
            ))}
            {pendingImages.map((item: { id: string; previewUrl?: string; progress?: number }) => {
              const size = isCodexActive ? 44 : 56;
              return (
                <div
                  key={item.id}
                  role="status"
                  aria-live="polite"
                  aria-busy="true"
                  aria-label="图片加载中"
                  className="chat-composer-thumb-item is-loading"
                  data-pi-image-loading="true"
                  data-image-sync-state="loading"
                  data-image-progress={Math.round(item.progress ?? 0)}
                  style={{ position: "relative", flexShrink: 0 }}
                >
                  <div
                    className="chat-composer-thumb-frame is-loading"
                    style={{ width: size, height: size }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.previewUrl}
                      alt=""
                      className="chat-composer-thumb-img is-loading"
                      style={{ width: size, height: size, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)", display: "block" }}
                    />
                    <ImageRingProgressOverlay progress={item.progress ?? 18} phase="loading" />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* File previews */}
        {attachedFiles.length > 0 && (
          <div
            data-testid="composer-attached-files-bar"
            style={{
              display: "flex",
              gap: 6,
              marginBottom: 6,
              flexWrap: "wrap",
            }}
          >
            {attachedFiles.map((file: import("@/lib/draft-store").ChatDraftFile) => (
              <div
                key={file.id}
                data-testid="composer-file-card"
                role={composerFilePasteEnabled && file.status === "uploaded" && isVideoAttachmentFile(file) ? "button" : undefined}
                tabIndex={composerFilePasteEnabled && file.status === "uploaded" && isVideoAttachmentFile(file) ? 0 : undefined}
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest("button")) return;
                  if (composerFilePasteEnabled && isVideoAttachmentFile(file) && file.status === "uploaded") setVideoPreviewFile(file);
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if ((event.key === "Enter" || event.key === " ") && composerFilePasteEnabled
                    && isVideoAttachmentFile(file) && file.status === "uploaded") {
                    event.preventDefault();
                    setVideoPreviewFile(file);
                  }
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "4px 8px",
                  background: file.status === "error" ? "rgba(239, 68, 68, 0.15)" : "var(--bg-panel)",
                  border: file.status === "error" ? "1px solid rgba(239, 68, 68, 0.5)" : "1px solid var(--border)",
                  borderRadius: 6,
                  fontSize: 12,
                  color: "var(--text)",
                  maxWidth: 240,
                  cursor: composerFilePasteEnabled && isVideoAttachmentFile(file) && file.status === "uploaded" ? "pointer" : undefined,
                  outline: "none",
                }}
              >
                <span>{file.status === "uploading" || file.status === "reading" ? "⏳" : file.status === "error" ? "⚠️" : isVideoAttachmentFile(file) ? "🎬" : file.kind === "inline-text" ? "📝" : "📄"}</span>
                <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      fontWeight: 500,
                    }}
                    title={file.name}
                  >
                    {file.name}
                  </span>
                  <span style={{ fontSize: 10, color: file.status === "error" ? "var(--danger, #ef4444)" : "var(--text-muted)" }}>
                    {file.status === "uploading" ? "上传中..." : file.status === "reading" ? "读取文本..." : file.status === "error" ? (file.error || "上传失败") : file.kind === "inline-text" ? `内联文本 · ${formatAttachmentSize(file.size)}` : formatAttachmentSize(file.size)}
                  </span>
                </div>
                {file.status === "error" && (
                  <button
                    type="button"
                    title={file.kind === "inline-text" ? "重试读取文本" : "重试上传"}
                    onClick={() => handleRetryFile(file.id)}
                    style={{
                      background: "none", border: "none", cursor: "pointer",
                      padding: "2px 4px", color: "var(--accent)", fontSize: 11,
                    }}
                  >
                    重试
                  </button>
                )}
                <button
                  type="button"
                  aria-label="移除文件"
                  title="移除文件"
                  onClick={(event) => { event.stopPropagation(); handleRemoveFile(file.id); }}
                  style={{
                    background: "none", border: "none", cursor: "pointer",
                    padding: "2px 4px", color: "var(--text-muted)", fontSize: 12,
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        </div>
  );
}
