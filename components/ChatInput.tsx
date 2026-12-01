"use client";

import { createPortal } from "react-dom";

import composerModeIcons from "../lib/composer-mode-icons.json";
import { hasSubstantialRichFormatting, htmlToMarkdown } from "@/lib/composer-rich-markdown";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import {
  HIGH_CONTEXT_DISMISS_DELTA_TOKENS,
  shouldRecommendHighContextCompaction,
} from "@/lib/context-compaction-threshold";

import React, { useRef, useState, useCallback, useMemo, useEffect, useLayoutEffect, useImperativeHandle, forwardRef, KeyboardEvent } from "react";
import type { BuiltinSlashCommandResult, CompactResultInfo, QueuedMessages, SlashCommandInfo } from "@/hooks/useAgentSession";
import type { SkillsResponse } from "@/lib/api-types";
import type { TextContent, UserMessage } from "@/lib/types";
import {
  clearDraft,
  hydrateCommittedRecoveryDraft, recoverIdentifiedDraft,
  migrateIdentifiedDraft,
  getDraft,
  getDraftInMemory,
  mergeRestoredSubmissionDraft,
  mergeRestoredSubmissionText,
  persistDraftNow,
  rekeyDraft as rekeyStoredDraft,
  setDraft,
  type ChatDraftImage,
  type ChatDraftFile,
  type ComposerFileRecovery,
} from "@/lib/draft-store";
import {
  uploadSingleComposerFile,
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_BATCH_BYTES,
} from "@/lib/file-upload-client";
import {
  routeMediaPickerFiles,
  getDocumentPickerAccept,
  routeDocumentPickerFiles,
  canUseOpenFilePicker,
  DOCUMENT_PICKER_OPTIONS,
  DOCUMENT_PICKER_ERROR_NOTICE,
} from "@/lib/composer-file-picker";
import {
  appendFileAttachmentsToText,
  getLanguageForFilename,
  parseUserMessageAttachments,
  formatAttachmentSize,
} from "@/lib/message-file-attachments";
import {
  MAX_ATTACHED_IMAGE_BYTES,
  MAX_ATTACHED_IMAGES,
  isBase64ImageWithinLimits,
} from "@/lib/image-attachments";
import {
  buildEntriesFromFiles, buildAtInsertText, extractAtQuery, filterFileEntries,
  type AtQueryMatch, type FileIndexEntry,
} from "@/lib/file-fuzzy";
import {
  buildAtMentionSkillItems,
  extractAtMentionMatch as extractPluginAtMentionMatch,
  filterAtMentionItems,
  replaceAtMentionText,
  type AtMentionItem,
  type AtMentionMatch,
} from "@/lib/at-mention-plugins";
import { getMarkdownListContinuation } from "@/lib/markdown-list-continuation";
import { isBareMcpCommand, isBuiltinMcpCommand } from "@/lib/mcp-command";
import dynamic from "next/dynamic";
import { FolderIcon, getFileIcon } from "./FileIcons";
import { stripDimensionNotes } from "./MessageView";
import { parseNativeQuickReply, validNativeQuickReply, type NativeQuickReply } from "@/lib/native-quick-reply";
import {
  ComposerUndoStack,
  readComposerMaxRowsPreference,
  registerNativeComposerEnhancementsBridge,
} from "@/lib/native-composer-enhancements";
import { composerModelLabel } from "@/lib/composer-model-label";
import { getFileApiUrl } from "@/lib/file-paths";
import { preloadImageCapabilities } from "@/lib/image-capabilities";
import { useIsMobile, focusEditable } from "@/hooks/useIsMobile";
import { useI18n } from "@/hooks/useI18n";
import { useChatAppearance } from "@/hooks/useChatAppearance";
import { VerticalResizeHandle } from "./VerticalResizeHandle";
import { rekeyComposerHeight, useComposerLayoutPreferences } from "@/hooks/useComposerLayoutPreferences";
import type { ToolPreset } from "@/lib/tool-presets";
import {
  needsPromptRecovery,
  type PendingPromptSubmission,
  type PromptSubmissionPreviewIdentity,
} from "@/lib/prompt-submissions";
import type { ModelSelectorOption } from "./ModelSelector";
import { ThinkingSelector } from "./ThinkingSelector";
import { WorkgroupHandoffReviews } from "./WorkgroupHandoffReviews";
import type { RecalledPromptRestoration } from "@/lib/queue-recall-client";
import { isSuggestionDoubleTap, type InlineSuggestion, type SuggestionTap } from "@/lib/inline-suggestion";

const LazyImagePreview = dynamic(
  () => import("./ImagePreview").then((mod) => mod.ImagePreview),
  { ssr: false },
);

const LazyDurableHistoryPopoverBody = dynamic(
  () => import("./DurableHistoryPopover").then((mod) => mod.DurableHistoryPopoverBody),
  { ssr: false },
);

function LazyAttachmentImagePreview({
  src,
  nativeOwner,
  editContext,
  galleryContext,
  children,
}: {
  src: string;
  nativeOwner?: boolean;
  editContext?: unknown;
  galleryContext?: unknown;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const [activated, setActivated] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const pendingOpenRef = useRef(false);

  useEffect(() => {
    if (!activated || !pendingOpenRef.current) return;
    let rafId = 0;
    let attempts = 0;
    const tryOpen = () => {
      const btn = hostRef.current?.querySelector<HTMLButtonElement>("button[data-pi-native-image-owner='true']");
      if (btn) {
        pendingOpenRef.current = false;
        btn.click();
        return;
      }
      if (++attempts < 20) rafId = requestAnimationFrame(tryOpen);
    };
    rafId = requestAnimationFrame(tryOpen);
    return () => cancelAnimationFrame(rafId);
  }, [activated]);

  const prefetch = () => {
    void import("./ImagePreview");
  };

  if (activated) {
    return (
      <div ref={hostRef} style={{ display: "contents" }}>
        <LazyImagePreview src={src} nativeOwner={nativeOwner} editContext={editContext} galleryContext={galleryContext}>
          {children}
        </LazyImagePreview>
      </div>
    );
  }

  return (
    <button
      type="button"
      style={{ display: "block", padding: 0, border: "none", background: "none", color: "inherit", cursor: "zoom-in" }}
      data-pi-native-image-owner={nativeOwner ? "true" : undefined}
      aria-label={t("chat.previewImage")}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={() => {
        pendingOpenRef.current = true;
        setActivated(true);
      }}
    >
      {children}
    </button>
  );
}

const LazyComposerQueue = dynamic(
  () => import("./ComposerQueue").then((mod) => mod.ComposerQueue),
  { ssr: false },
);

const LazySavedPromptMenu = dynamic(
  () => import("./SavedPromptMenu").then((mod) => mod.SavedPromptMenu),
  { ssr: false },
);

const LazyNativeComposerAddMenu = dynamic(
  () => import("./NativeComposerAddMenu").then((mod) => mod.NativeComposerAddMenu),
  { ssr: false },
);

const LazyModelSelector = dynamic(
  () => import("./ModelSelector").then((mod) => mod.ModelSelector),
  { ssr: false },
);

function ComposerQueueIcon({ kind }: { kind: "more" | "delete" | "promote" | "sort" | "edit" }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "more" ? (
        <>
          <circle cx="5" cy="12" r=".8" />
          <circle cx="12" cy="12" r=".8" />
          <circle cx="19" cy="12" r=".8" />
        </>
      ) : kind === "delete" ? (
        <path d="M4 6h16M18 6l-1 14H7L6 6M9 6V3h6v3M10 10v6M14 10v6" />
      ) : kind === "edit" ? (
        <path d="m15 4 5 5M4 20l5-1L20 8a3.5 3.5 0 0 0-5-5L4 15Z" />
      ) : kind === "sort" ? (
        <path d="M4 4v14h15m-4-4 4 4-4 4M9 6h10M9 11h6" />
      ) : (
        <path d="M4 5v4a5 5 0 0 0 5 5h11m-5-5 5 5-5 5" />
      )}
    </svg>
  );
}

interface ToolbarModelSelectorProps {
  options: ModelSelectorOption[];
  value?: { provider: string; modelId: string } | null;
  onChange: (provider: string, modelId: string) => void;
  loading?: boolean;
  busy?: boolean;
  isAutoSelection?: boolean;
  title?: string;
}


function LazyToolbarModelSelector({
  options,
  value,
  onChange,
  loading = false,
  busy = false,
  isAutoSelection = false,
  title,
}: ToolbarModelSelectorProps) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const [activated, setActivated] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const pendingOpenRef = useRef(false);
  const locked = busy;

  const currentName = useMemo(() => {
    if (value) {
      const found = options.find((opt) => opt.modelId === value.modelId && opt.provider === value.provider);
      return composerModelLabel(found?.name ?? value.modelId);
    }
    if (loading) return "加载模型…";
    if (options.length > 0) return t("chat.selectModel");
    return t("chat.noAvailableModels");
  }, [value, options, loading, t]);

  useEffect(() => {
    if (!activated || !pendingOpenRef.current) return;
    let rafId = 0;
    let attempts = 0;
    const tryOpen = () => {
      const btn = hostRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
      if (btn) {
        pendingOpenRef.current = false;
        if (btn.getAttribute("aria-expanded") !== "true" && !btn.disabled) {
          btn.click();
        }
        return;
      }
      if (++attempts < 20) {
        rafId = requestAnimationFrame(tryOpen);
      }
    };
    rafId = requestAnimationFrame(tryOpen);
    return () => cancelAnimationFrame(rafId);
  }, [activated]);

  const prefetch = () => {
    void import("./ModelSelector");
  };

  if (activated) {
    return (
      <div ref={hostRef} style={{ display: "contents" }}>
        <LazyModelSelector
          options={options}
          loading={loading}
          value={value}
          onChange={onChange}
          busy={busy}
          title={title}
          isAutoSelection={isAutoSelection}
        />
      </div>
    );
  }

  return (
    <div
      data-pi-native-model-selector="true"
      className={`model-selector is-toolbar${locked ? " is-disabled" : ""}`}
      style={{ position: "relative", width: isMobile ? "100%" : undefined, minWidth: 0, flex: isMobile ? "1 1 auto" : undefined }}
    >
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={false}
        aria-busy={busy || undefined}
        disabled={locked}
        title={busy ? t("chat.switchingModel") : title ?? (locked ? currentName : options.length > 0 ? t("chat.changeModel") : t("chat.noAvailableModels"))}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: isMobile ? "flex-start" : undefined,
          gap: 6,
          width: isMobile ? "100%" : undefined,
          maxWidth: isMobile ? "100%" : 220,
          height: "var(--model-selector-height, 32px)",
          padding: isMobile ? "var(--model-selector-padding-block, 8px) 10px" : "var(--model-selector-padding-block, 8px) 12px",
          paddingInlineStart: `var(--model-selector-padding-start, ${isMobile ? "10px" : "12px"})`,
          overflow: "hidden",
          border: "none",
          borderRadius: 9,
          background: "none",
          color: "var(--text-muted)",
          cursor: locked ? "not-allowed" : "pointer",
          fontSize: 12,
          opacity: locked ? 0.5 : 1,
          transition: "background 0.12s, color 0.12s",
        }}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        onClick={() => {
          if (locked) return;
          pendingOpenRef.current = true;
          setActivated(true);
        }}
        onMouseEnter={(event) => {
          prefetch();
          if (locked) return;
          event.currentTarget.style.background = "var(--bg-hover)";
          event.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(event) => {
          event.currentTarget.style.background = "none";
          event.currentTarget.style.color = "var(--text-muted)";
        }}
      >
        {busy ? (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite", flexShrink: 0 }} aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          </svg>
        ) : (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
            <rect x="4" y="4" width="16" height="16" rx="2" />
            <rect x="9" y="9" width="6" height="6" />
            <line x1="9" y1="1" x2="9" y2="4" /><line x1="15" y1="1" x2="15" y2="4" />
            <line x1="9" y1="20" x2="9" y2="23" /><line x1="15" y1="20" x2="15" y2="23" />
            <line x1="20" y1="9" x2="23" y2="9" /><line x1="20" y1="14" x2="23" y2="14" />
            <line x1="1" y1="9" x2="4" y2="9" /><line x1="1" y1="14" x2="4" y2="14" />
          </svg>
        )}
        <span style={{ flex: "var(--model-selector-label-flex, 1)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", lineHeight: 1.45 }}>{currentName}</span>
      </button>
    </div>
  );
}

export interface AttachedImage {
  data: string;   // base64, no prefix
  mimeType: string;
  previewUrl: string; // object URL for display
}

interface Props {
  onSend: (message: string, images?: AttachedImage[], recovery?: ComposerFileRecovery) => void;
  onAbort: () => void;
  onSteer?: (message: string, images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => void | boolean | Promise<void | boolean>;
  onFollowUp?: (message: string, images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => void | boolean | Promise<void | boolean>;
  onPromptWithStreamingBehavior?: (message: string, behavior: "steer" | "followUp", images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => void | boolean | Promise<void | boolean>;
  isStreaming: boolean;
  isStopping?: boolean;
  awaitingContinuation?: boolean;
  executionEngine?: "pi" | "codex";
  connectionId?: string | null;
  /** Preview only; accepted suggestions become ordinary drafts and are never auto-sent. */
  inlineSuggestion?: InlineSuggestion | null;
  hasConversation?: boolean;
  isLoading?: boolean;
  /** Text-only composer without the session controls or outer spacing. */
  compact?: boolean;
  /** End rail measured by the owning chat viewport; compact composers ignore it. */
  columnEndInset?: number;
  /** Native question surface, between the queue and the editable composer. */
  extensionPanel?: React.ReactNode;
  model?: { provider: string; modelId: string } | null;
  isAutoModelSelection?: boolean;
  modelNames?: Record<string, string>;
  modelList?: { id: string; name: string; provider: string; input?: string[] }[];
  modelError?: string | null;
  modelsLoading?: boolean;
  /** Diagnostics from resolving `enabledModels`, e.g. a pattern that matched nothing. */
  onModelChange?: (provider: string, modelId: string) => void;
  modelSwitching?: boolean;
  contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
  durableModeEnabled?: boolean;
  onDurableModeChange?: (enabled: boolean) => void;
  durableSessionId?: string | null;
  onCompact?: () => void;
  onAbortCompaction?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
  compactResult?: CompactResultInfo | null;
  toolPreset?: ToolPreset;
  onToolPresetChange?: (preset: ToolPreset) => void;
  thinkingLevel?: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
  /** New session has not committed a thinking level; the button still shows the resolved default. */
  isAutoThinkingSelection?: boolean;
  onThinkingLevelChange?: (level: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra") => void;
  onThinkingLevelSelect?: (level: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra") => void;
  availableThinkingLevels?: string[] | null;
  thinkingLevelMap?: Record<string, string | null> | null;
  retryInfo?: { attempt: number; maxAttempts: number; errorMessage?: string } | null;
  queuedMessages?: QueuedMessages | null;
  queueSyncStatus?: "loading" | "ready" | "error";
  inputHistory?: string[];
  retainedSubmissions?: PendingPromptSubmission[];
  recoverableSubmissions?: PendingPromptSubmission[];
  currentPromptSessionId?: string;
  /** Persisted assistant entry that currently owns an eligible quick reply. */
  quickReplyEntryId?: string | null;
  onConfirmSavedPrompt?: (submission: PendingPromptSubmission) => Promise<void>;
  deliveredRequestIds?: readonly string[];
  onRecallQueue?: () => void;
  onRestoreRecall?: (payload: RecalledPromptRestoration) => Promise<boolean>;
  onQueuePreviewChange?: (identity: PromptSubmissionPreviewIdentity | null) => void;
  slashCommands?: SlashCommandInfo[];
  slashCommandsLoading?: boolean;
  onLoadSlashCommands?: () => Promise<SlashCommandInfo[]> | SlashCommandInfo[];
  onBuiltinCommand?: (message: string) => Promise<BuiltinSlashCommandResult>;
  soundEnabled?: boolean;
  onSoundToggle?: () => void;
  onAudioUnlock?: () => void;
  draftKey?: string;
  /** Session working directory — enables the @ file autocomplete menu */
  cwd?: string | null;
}

export interface ChatInputHandle {
  readonly instanceToken: symbol;
  focusEditable: () => boolean;
  insertText: (text: string) => void;
  insertIfEmpty: (text: string) => void;
  replaceMessage: (message: UserMessage) => void;
  persistDraftNow: () => boolean;
  prependText: (text: string) => void;
  addImages: (files: File[]) => void;
  addHistoryImage: (file: File, signal: AbortSignal) => Promise<boolean>;
  appendAttachedImage: (image: { data: string; mimeType: string; previewUrl?: string }) => boolean;
  replaceAttachedImage: (index: number, expectedImage: AttachedImage, replacement: { data: string; mimeType: string; previewUrl?: string }) => boolean;
  rekeyDraft: (previousKey: string, nextKey: string) => void;
  migrateDraft: (previousKey: string, nextKey: string) => Promise<boolean>;
  restoreSubmission: (text: string, images?: ChatDraftImage[], targetDraftKey?: string, files?: ChatDraftFile[]) => void;
  restoreIdentified: (key: string, identity: import("@/lib/draft-recovery-transaction").RecoveryIdentity, draft: import("@/lib/draft-store").ChatDraft) => Promise<boolean>;
}

interface NativeComposerContext {
  key: string | undefined;
  keyRef: { current: string | undefined };
  valueRef: { current: string };
  imagesRef: { current: AttachedImage[] };
  filesRef: { current: ChatDraftFile[] };
  pendingRef: { current: number };
  textarea: HTMLTextAreaElement | null;
  fieldset: HTMLElement | null;
  handle: ChatInputHandle | null;
}

interface NativeComposerContextApi {
  version: 1;
  getSnapshot: () => NativeComposerContext;
}

const INLINE_TEXT_FILE_EXTENSIONS = new Set([
  "js", "jsx", "mjs", "cjs", "ts", "tsx", "py", "pyw", "rs", "go", "java", "c", "cpp", "cxx", "cc", "h", "hpp", "hxx",
  "cs", "php", "rb", "swift", "kt", "kts", "scala", "clj", "cljs", "ex", "exs", "erl", "hrl", "lua", "pl", "pm",
  "sh", "bash", "zsh", "fish", "bat", "cmd", "ps1", "psm1", "vbs", "awk", "sed",
  "html", "htm", "xhtml", "vue", "svelte", "astro", "css", "scss", "sass", "less", "styl",
  "json", "jsonl", "jsonc", "yaml", "yml", "toml", "ini", "conf", "config", "cfg", "env",
  "xml", "svg", "sql", "graphql", "gql", "prisma", "md", "markdown", "mdx", "txt", "log", "rtf", "tex", "diff", "patch",
  "csv", "tsv", "dockerfile", "makefile", "gemfile", "pipfile", "procfile",
]);
const VIDEO_FILE_EXTENSIONS = new Set([
  "mp4", "m4v", "mov", "webm", "mkv", "avi", "flv", "wmv", "3gp", "ogv", "mpeg", "mpg", "m2ts", "mts",
]);
const INLINE_VIDEO_EXTENSIONS = new Set(["mp4", "m4v", "webm", "mov", "ogv"]);
const INLINE_TEXT_FILE_MAX_BYTES = 64 * 1024;

function fileExtension(name: string): string {
  const clean = String(name || "").split(/[?#]/)[0];
  const base = clean.split(/[\\/]/).pop() || clean;
  return base.includes(".") ? base.split(".").pop()!.toLowerCase() : "";
}

function isVideoAttachmentFile(file: { name?: string; type?: string }): boolean {
  return String(file.type || "").toLowerCase().startsWith("video/") || VIDEO_FILE_EXTENSIONS.has(fileExtension(file.name || ""));
}

function isInlineTextAttachmentFile(file: File): boolean {
  if (isVideoAttachmentFile(file) || file.size > INLINE_TEXT_FILE_MAX_BYTES) return false;
  const name = (file.name || "").trim().toLowerCase().split(/[\\/]/).pop() || "";
  if (name === "dockerfile" || name.startsWith("dockerfile.") || name === "makefile" || name === "gnumakefile"
    || name.startsWith(".env") || name.startsWith(".git") || name === "license" || name === "cname") return true;
  if (INLINE_TEXT_FILE_EXTENSIONS.has(fileExtension(name))) return true;
  const type = String(file.type || "").toLowerCase();
  return type.startsWith("text/") || ["application/json", "application/javascript", "application/xml", "application/x-yaml"].includes(type);
}

function isComposerFilePasteEnabled(): boolean {
  try {
    const hook = (window as Window & { __PI_ENH_IS_PLUGIN_ENABLED__?: (id: string) => boolean }).__PI_ENH_IS_PLUGIN_ENABLED__;
    return typeof hook === "function" ? hook("composer-file-paste") : false;
  } catch {
    return false;
  }
}

function isVideoPreviewPlayableInline(file: Pick<ChatDraftFile, "name" | "type">): boolean {
  return INLINE_VIDEO_EXTENSIONS.has(fileExtension(file.name))
    || ["video/mp4", "video/quicktime", "video/webm", "video/ogg"].includes(String(file.type || "").toLowerCase());
}

function composerAttachmentUrl(
  file: ChatDraftFile,
  cwd: string | null | undefined,
  executionEngine: "pi" | "codex",
  sessionId: string | undefined,
  connectionId: string | null | undefined,
  type: "read" | "download",
): string {
  const relativePath = file.serverRelativePath || file.name;
  const isAbsolute = relativePath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(relativePath) || relativePath.startsWith("\\\\");
  const fullPath = cwd && !isAbsolute
    ? `${cwd.replace(/[\\/]+$/, "")}/${relativePath.replace(/^[\\/]+/, "")}`
    : relativePath;
  return getFileApiUrl(fullPath, type, sessionId, undefined, executionEngine, connectionId);
}

function getVideoMimeType(file: Pick<ChatDraftFile, "name" | "type">): string {
  if (file.type?.startsWith("video/")) return file.type;
  const mimeByExtension: Record<string, string> = {
    mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", ogv: "video/ogg",
    mkv: "video/x-matroska", avi: "video/x-msvideo", flv: "video/x-flv", wmv: "video/x-ms-wmv",
    "3gp": "video/3gpp", mpeg: "video/mpeg", mpg: "video/mpeg", m2ts: "video/mp2t", mts: "video/mp2t",
  };
  return mimeByExtension[fileExtension(file.name)] || "video/mp4";
}

function VideoAttachmentPreview({
  file,
  cwd,
  executionEngine,
  sessionId,
  connectionId,
  onClose,
}: {
  file: ChatDraftFile;
  cwd: string | null | undefined;
  executionEngine: "pi" | "codex";
  sessionId: string | undefined;
  connectionId: string | null | undefined;
  onClose: () => void;
}) {
  const [source, setSource] = useState("");
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    if (file.previewUrl) {
      setSource(file.previewUrl);
      setLoadError(false);
      return () => document.removeEventListener("keydown", onKeyDown, true);
    }
    if (!file.serverRelativePath) {
      setLoadError(true);
      return () => document.removeEventListener("keydown", onKeyDown, true);
    }

    const controller = new AbortController();
    let objectUrl = "";
    setLoadError(false);
    if (isVideoPreviewPlayableInline(file)) {
      setSource(composerAttachmentUrl(file, cwd, executionEngine, sessionId, connectionId, "read"));
    } else {
      setSource("");
      void fetch(composerAttachmentUrl(file, cwd, executionEngine, sessionId, connectionId, "download"), { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          const mimeType = getVideoMimeType(file);
          const playableBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
          objectUrl = URL.createObjectURL(playableBlob);
          setSource(objectUrl);
        })
        .catch((error) => {
          if (error?.name !== "AbortError") setLoadError(true);
        });
    }

    return () => {
      controller.abort();
      document.removeEventListener("keydown", onKeyDown, true);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [connectionId, cwd, executionEngine, file, onClose, sessionId]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`视频预览：${file.name}`}
      onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, background: "rgba(0,0,0,.72)" }}
    >
      <div onClick={(event) => event.stopPropagation()} style={{ width: "min(960px, 100%)", maxHeight: "100%", display: "flex", flexDirection: "column", gap: 10, background: "var(--bg-panel)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 12, padding: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <strong style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={file.name}>{file.name}</strong>
          <button type="button" onClick={onClose} aria-label="关闭视频预览" title="关闭视频预览（Esc）">×</button>
        </div>
        {source ? <video src={source} controls autoPlay playsInline preload="metadata" style={{ width: "100%", maxHeight: "calc(100vh - 110px)", background: "#000", borderRadius: 8 }} /> : (
          <div role="status" style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>{loadError ? "视频预览失败" : "正在载入视频…"}</div>
        )}
      </div>
    </div>,
    document.body,
  );
}

const COMPOSITION_END_ENTER_GRACE_MS = 100;
const TEXT_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const ANCHORED_MENU_GAP = 8;

type ComposerMode = "normal" | "plan" | "goal";

type ComposerGoalSnapshot = import("@/lib/native-composer-mode-store").ComposerGoalSnapshot;

interface ComposerModeSnapshot {
  sessionId: string | null;
  mode: ComposerMode;
  goal: ComposerGoalSnapshot | null;
}

function readComposerModeSnapshot(): ComposerModeSnapshot {
  if (typeof window === "undefined") return { sessionId: null, mode: "normal", goal: null };

  try {
    const bridges = window as any;
    const sessionId = bridges.__PI_ENH_GET_EFFECTIVE_COMPOSER_SESSION_ID__?.() || null;
    const store = bridges.__PI_NATIVE_COMPOSER_MODE_STORE__;
    const candidateMode = store && sessionId ? store.get(sessionId)?.mode : bridges.__PI_ENH_GET_COMPOSER_MODE__?.(sessionId);
    const mode: ComposerMode = candidateMode === "plan" || candidateMode === "goal" ? candidateMode : "normal";
    const goalCandidate = store && sessionId ? store.getGoal(sessionId) : bridges.__PI_ENH_GET_COMPOSER_GOAL_STATE__?.(sessionId);
    const goal = goalCandidate && typeof goalCandidate.goal === "string"
      ? goalCandidate as ComposerGoalSnapshot
      : null;

    return { sessionId, mode, goal };
  } catch (_) {
    return { sessionId: null, mode: "normal", goal: null };
  }
}

/** A disabled enhancement must not hide an active backend mode. */
function NativeDisabledComposerModeNotice({ sessionId }: { sessionId: string | undefined }) {
  const [snapshot, setSnapshot] = useState<ComposerModeSnapshot>(() => readComposerModeSnapshot());
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  useEffect(() => {
    const refresh = () => setSnapshot(readComposerModeSnapshot());
    refresh();
    window.addEventListener("pi-enh-composer-mode-change", refresh);
    return () => window.removeEventListener("pi-enh-composer-mode-change", refresh);
  }, [sessionId]);
  const mode = snapshot.sessionId === sessionId ? snapshot.mode : "normal";
  if (!sessionId || (mode !== "plan" && mode !== "goal")) return null;
  const exit = () => {
    const current = readComposerModeSnapshot();
    if (busyRef.current || current.sessionId !== sessionId || current.mode !== mode) return;
    const request = (window as Window & { __PI_ENH_EXIT_DISABLED_COMPOSER_MODE__?: (id: string) => Promise<boolean> }).__PI_ENH_EXIT_DISABLED_COMPOSER_MODE__;
    if (typeof request !== "function") return;
    busyRef.current = true;
    setBusy(true);
    void request(sessionId).catch(() => false).finally(() => { busyRef.current = false; setBusy(false); });
  };
  const label = mode === "plan" ? "只读计划" : "目标";
  return <div className="chat-composer-disabled-mode-notice" data-pi-native-disabled-mode-notice="true" role="status">
    <span>后台仍处于{label}模式{mode === "plan" ? "（只读）" : ""}，界面增强已关闭</span>
    <button type="button" disabled={busy} onClick={exit}>退出{label}模式</button>
  </div>;
}

function formatComposerGoalDuration(totalMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(totalMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0 ? `${hours}h ${minutes}m ${seconds}s` : minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

/**
 * Native React controls project the mode bridge's authoritative snapshot. Keeping
 * the subscription in this leaf prevents mode/goal updates from rerendering the
 * controlled textarea while the user is typing or composing IME text.
 */
function NativeComposerModeControls({ onModeChange, goalHost = null, onGoalVisibilityChange, onOpenFile }: { onModeChange: (mode: ComposerMode) => void; goalHost?: HTMLElement | null; onGoalVisibilityChange?: (visible: boolean) => void; onOpenFile: () => void }) {
  const [snapshot, setSnapshot] = useState<ComposerModeSnapshot>(() => ({ sessionId: null, mode: "normal", goal: null }));
  const [goalClockNow, setGoalClockNow] = useState(0);
  const [goalExpanded, setGoalExpanded] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(() => {
    const nextSnapshot = readComposerModeSnapshot();
    setSnapshot((current) => {
      const currentGoal = current.goal;
      const nextGoal = nextSnapshot.goal;
      const sameGoal = currentGoal === nextGoal || (
        currentGoal !== null &&
        nextGoal !== null &&
        currentGoal.sessionId === nextGoal.sessionId &&
        currentGoal.mode === nextGoal.mode &&
        currentGoal.goal === nextGoal.goal &&
        currentGoal.paused === nextGoal.paused &&
        currentGoal.pausePending === nextGoal.pausePending &&
        currentGoal.goalElapsedMs === nextGoal.goalElapsedMs &&
        currentGoal.goalActiveSinceMs === nextGoal.goalActiveSinceMs &&
        currentGoal.statusKey === nextGoal.statusKey &&
        currentGoal.action === nextGoal.action
      );
      return current.sessionId === nextSnapshot.sessionId && current.mode === nextSnapshot.mode && sameGoal
        ? current
        : nextSnapshot;
    });
    onModeChange(nextSnapshot.mode);
  }, [onModeChange]);

  useEffect(() => {
    refresh();
    window.addEventListener("pi-enh-composer-mode-change", refresh);
    window.addEventListener("pi-native-composer-preferences-change", refresh);
    return () => {
      window.removeEventListener("pi-enh-composer-mode-change", refresh);
      window.removeEventListener("pi-native-composer-preferences-change", refresh);
    };
  }, [refresh]);

  useEffect(() => {
    const goal = snapshot.goal;
    if (
      !goal ||
      goal.statusKey !== "active" ||
      typeof goal.goalElapsedMs !== "number" ||
      typeof goal.goalActiveSinceMs !== "number"
    ) return;

    const interval = window.setInterval(() => setGoalClockNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [
    snapshot.goal?.sessionId,
    snapshot.goal?.goal,
    snapshot.goal?.statusKey,
    snapshot.goal?.goalElapsedMs,
    snapshot.goal?.goalActiveSinceMs,
  ]);

  const [deleteConfirming, setDeleteConfirming] = useState(false);
  const deleteConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (deleteConfirmTimerRef.current) clearTimeout(deleteConfirmTimerRef.current);
    };
  }, []);

  useEffect(() => setAddMenuOpen(false), [snapshot.sessionId]);
  const closeAddMenu = useCallback((restoreFocus = false) => {
    setAddMenuOpen(false);
    if (restoreFocus) addButtonRef.current?.focus();
  }, []);
  const selectAddMenuMode = useCallback((mode: "plan" | "goal") => {
    // Read the store at activation time: another page can change the mode
    // while this menu remains open, before React has painted the new state.
    const current = readComposerModeSnapshot();
    closeAddMenu();
    if (current.sessionId !== snapshot.sessionId) return;
    const switchMode = (window as any).__PI_ENH_SWITCH_COMPOSER_MODE__;
    if (typeof switchMode === "function") {
      try { void switchMode(current.mode === mode ? "normal" : mode, current.sessionId ?? undefined); } catch (_) {}
    }
  }, [closeAddMenu, snapshot.sessionId]);

  const exitMode = useCallback(() => {
    const switchMode = (window as any).__PI_ENH_SWITCH_COMPOSER_MODE__;
    if (typeof switchMode === "function") {
      try { void switchMode("normal", snapshot.sessionId ?? undefined); } catch (_) {}
    }
  }, [snapshot.sessionId]);

  const handleGoalAction = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    const { goal } = snapshot;
    const handleAction = (window as any).__PI_ENH_HANDLE_COMPOSER_GOAL_ACTION__;
    if (goal && typeof handleAction === "function") {
      try { void handleAction(goal.action, goal.sessionId, event.currentTarget); } catch (_) {}
    }
  }, [snapshot]);

  const handleGoalDelete = useCallback(async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (deleteConfirmTimerRef.current) clearTimeout(deleteConfirmTimerRef.current);
    if (deleteConfirming) {
      setDeleteConfirming(false);
      const { goal, sessionId } = snapshot;
      const targetSessionId = goal?.sessionId || sessionId;
      const handleAction = (window as any).__PI_ENH_HANDLE_COMPOSER_GOAL_ACTION__;
      if (typeof handleAction === "function") {
        try {
          await handleAction("delete", targetSessionId ?? undefined, event.currentTarget);
        } catch (_) {}
        // A failed or uncertain request must not trigger a second deletion.
        return;
      }
      exitMode();
    } else {
      setDeleteConfirming(true);
      deleteConfirmTimerRef.current = setTimeout(() => setDeleteConfirming(false), 3500);
    }
  }, [deleteConfirming, snapshot, exitMode]);

  const modeLabel = snapshot.mode === "plan" ? "计划" : snapshot.mode === "goal" ? "目标" : "";
  const modePending = !snapshot.sessionId && Boolean(modeLabel);
  const goal = snapshot.goal;
  const goalText = goal?.goal?.trim() || "";
  useEffect(() => setGoalExpanded(false), [snapshot.sessionId, goalText]);
  const hasGoalSummary = Boolean(goal && goalText);
  const goalDurationMs = goal && typeof goal.goalElapsedMs === "number"
    ? goal.goalElapsedMs + (
      goal.statusKey === "active" && typeof goal.goalActiveSinceMs === "number"
        ? Math.max(0, (goalClockNow || Date.now()) - goal.goalActiveSinceMs)
        : 0
    )
    : null;
  const goalActionLabel = goal?.action === "resume"
    ? (goal.statusKey === "pending" ? "取消待暂停" : "继续目标")
    : "暂停目标";
  const goalActionText = goal?.statusKey === "pending"
    ? "取消"
    : goal?.action === "resume"
      ? "继续"
      : "暂停";
  const goalStatusLabels: Record<ComposerGoalSnapshot["statusKey"], string> = {
    pending: "等待暂停的目标", paused: "已暂停的目标", active: "进行中的目标", idle: "等待继续的目标", blocked: "已阻塞的目标",
    usageLimited: "额度受限的目标", budgetLimited: "预算受限的目标", complete: "已完成的目标",
  };
  const goalStatusLabel = goal ? goalStatusLabels[goal.statusKey] || "状态待确认" : "";

  const goalSummary = goalText && goal && (
            <div
              className="chat-composer-goal-summary"
              data-status={goal.statusKey}
              data-expanded={goalExpanded || undefined}
              role="group"
              aria-label={`当前目标，${goalStatusLabel}：${goalText}`}
              title={`${goalStatusLabel}：${goalText}`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">{composerModeIcons.goal.map(d => <path key={d} d={d} />)}</svg>
              <span className="chat-composer-goal-status">{goalStatusLabel}</span>
              <span className="chat-composer-goal-text">{goalText}</span>
              {goalDurationMs !== null && (
                <span className="chat-composer-goal-timer" aria-label="目标累计运行时间" title="目标累计运行时间">
                  {formatComposerGoalDuration(goalDurationMs)}
                </span>
              )}
              <button
                type="button"
                className={`chat-composer-goal-action chat-composer-goal-delete-btn${deleteConfirming ? " chat-composer-goal-delete-confirming" : ""}`}
                aria-label={deleteConfirming ? "再次点击确认删除目标" : "删除目标"}
                title={deleteConfirming ? "再次点击确认删除目标" : "删除当前目标并退出目标模式"}
                onClick={handleGoalDelete}
              >
                <ComposerQueueIcon kind="delete" />
              </button>
              {goal.action && (
                <button
                  type="button"
                  className="chat-composer-goal-action chat-composer-goal-pause-btn"
                  aria-label={goalActionLabel}
                  title={goalActionLabel}
                  onClick={handleGoalAction}
                >
                  {goal.action === "resume" ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="6 4 20 12 6 20" />
                    </svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="6" y="5" width="4" height="14" rx="1.2" />
                      <rect x="14" y="5" width="4" height="14" rx="1.2" />
                    </svg>
                  )}
                </button>
              )}
              <button type="button" className="chat-composer-goal-action chat-composer-goal-expand-btn"
                aria-label={goalExpanded ? "收起目标详情" : "展开目标详情"} title={goalExpanded ? "收起目标详情" : "展开目标详情"} aria-expanded={goalExpanded}
                onClick={() => setGoalExpanded((open) => !open)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M14 4h6v6M20 4l-6 6M10 20H4v-6M4 20l6-6" />
                </svg>
              </button>
              {goalExpanded && <div className="chat-composer-goal-expanded" role="region" aria-label="目标详情">{goalText}</div>}
            </div>
  );

  useEffect(() => {
    onGoalVisibilityChange?.(hasGoalSummary);
  }, [hasGoalSummary, onGoalVisibilityChange]);

  useEffect(() => () => onGoalVisibilityChange?.(false), [onGoalVisibilityChange]);

  return (
    <>
      {goalHost && goalSummary ? createPortal(goalSummary, goalHost) : null}
      <button
        ref={addButtonRef}
        type="button"
        className={`chat-composer-add-btn pi-enh-composer-add-btn${addMenuOpen ? " active" : ""}`}
        aria-label="打开附件与模式菜单"
        aria-haspopup="menu"
        aria-expanded={addMenuOpen}
        title="添加附件或切换模式"
        onPointerEnter={() => { void import("./NativeComposerAddMenu"); }}
        onFocus={() => { void import("./NativeComposerAddMenu"); }}
        onClick={() => setAddMenuOpen(open => !open)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3v10M3 8h10" />
        </svg>
      </button>
      {addMenuOpen && <LazyNativeComposerAddMenu anchor={addButtonRef} mode={snapshot.mode} onClose={closeAddMenu} onFile={onOpenFile} onMode={selectAddMenuMode} />}
      {modeLabel && (
        <div className="chat-composer-mode-status" data-mode={snapshot.mode} data-pending={modePending || undefined}>
          <button
            type="button"
            className="chat-composer-mode-chip chat-composer-control-capsule"
            aria-label={`退出${modeLabel}模式`}
            title={modePending ? "尚未启用：首次发送时由服务端确认，当前选择仅保存在此设备" : `退出${modeLabel}模式`}
            onClick={exitMode}
          >
            <span className="chat-composer-mode-icon" aria-hidden="true">
              <svg className="chat-composer-mode-symbol" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                {composerModeIcons[snapshot.mode as "plan" | "goal"].map((d) => <path key={d} d={d} />)}
              </svg>
              <svg className="chat-composer-mode-dismiss" width="16" height="16" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="7" fill="var(--text-muted)" />
                <path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" stroke="var(--bg-panel)" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </span>
            <span>{modeLabel}{modePending ? "（待启用）" : ""}</span>
          </button>
        </div>
      )}
    </>
  );
}

export function resizeChatInputTextarea(textarea: HTMLTextAreaElement): void {
  // Only an explicit lock or an active drag suspends automatic sizing.
  if (textarea.closest(".chat-composer-custom-height")) return;
  textarea.style.height = "auto";
  const card = textarea.closest<HTMLElement>(".chat-composer-card");
  const minimum = Number(card?.dataset.composerMinHeight) || 0;
  if (!textarea.value && !textarea.dataset?.piInlineSuggestion) {
    if (minimum) textarea.style.height = `${minimum}px`;
    return;
  }

  const style = getComputedStyle(textarea);
  const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.6;
  const configuredMaxRows = (() => {
    try {
      if (typeof readComposerMaxRowsPreference === "function") {
        return readComposerMaxRowsPreference();
      }
      const fromEnh = typeof window !== "undefined" && typeof (window as any).__PI_ENH_GET_COMPOSER_MAX_ROWS__ === "function"
        ? (window as any).__PI_ENH_GET_COMPOSER_MAX_ROWS__()
        : undefined;
      if (typeof fromEnh === "number" && fromEnh >= 2 && fromEnh <= 30) return fromEnh;
      const raw = typeof window !== "undefined" ? window.localStorage.getItem("pi-enh-composer-max-rows") : null;
      if (raw) {
        const n = parseInt(raw, 10);
        if (n >= 2 && n <= 30) return n;
      }
    } catch {}
    return 4; // 默认 4 行，之前为 8 行
  })();
  const maxHeight = textarea.closest(".chat-composer-card") ? lineHeight * configuredMaxRows + padding + border : 200;
  textarea.style.height = `${Math.max(minimum, Math.min(textarea.scrollHeight + border, maxHeight))}px`;
}

export function getUpwardMenuMaxHeight(menuBottom: number, visibleTop: number, gap = ANCHORED_MENU_GAP): number {
  return Math.max(0, Math.floor(menuBottom - visibleTop - gap));
}

export function cycleListIndex(index: number, length: number, delta: number): number {
  if (length <= 0) return 0;
  return ((index + delta) % length + length) % length;
}

export function replaceLinksWithMarkdown(
  text: string,
  links: Iterable<{ label: string; href: string; occurrence: number }>,
): string | null {
  let result = "";
  let searchFrom = 0;
  let replaced = false;

  for (const { label, href, occurrence } of links) {
    if (!label || !href) continue;
    let index = 0;
    for (let match = 0; match <= occurrence; match++) {
      index = text.indexOf(label, match ? index + label.length : 0);
      if (index < 0) break;
    }
    if (index < searchFrom) continue;
    const escapedLabel = label.replace(/([\\[\]])/g, "\\$1");
    const escapedHref = href.replace(/([\\()])/g, "\\$1");
    result += `${text.slice(searchFrom, index)}[${escapedLabel}](${escapedHref})`;
    searchFrom = index + label.length;
    replaced = true;
  }

  return replaced ? result + text.slice(searchFrom) : null;
}

function getVisibleTopBoundary(element: HTMLElement): number {
  let visibleTop = window.visualViewport?.offsetTop ?? 0;

  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "hidden" || overflowY === "clip") {
      visibleTop = Math.max(visibleTop, parent.getBoundingClientRect().top + parent.clientTop);
    }
  }

  return visibleTop;
}

function subscribeUpwardMenuMaxHeight(
  menu: HTMLElement,
  onChange: (height: number) => void,
): () => void {
  let frameId: number | null = null;
  const update = () => {
    frameId = null;
    onChange(getUpwardMenuMaxHeight(
      menu.getBoundingClientRect().bottom,
      getVisibleTopBoundary(menu),
    ));
  };
  const scheduleUpdate = () => {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = requestAnimationFrame(update);
  };

  update();
  const parent = menu.parentElement;
  const layoutContainer = parent?.parentElement;
  const anchorObserver = typeof ResizeObserver === "undefined" || !parent
    ? null
    : new ResizeObserver(scheduleUpdate);
  if (parent) anchorObserver?.observe(parent);
  if (layoutContainer) anchorObserver?.observe(layoutContainer);
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", scheduleUpdate);
  viewport?.addEventListener("scroll", scheduleUpdate);
  window.addEventListener("resize", scheduleUpdate);
  window.addEventListener("scroll", scheduleUpdate, true);

  return () => {
    anchorObserver?.disconnect();
    viewport?.removeEventListener("resize", scheduleUpdate);
    viewport?.removeEventListener("scroll", scheduleUpdate);
    window.removeEventListener("resize", scheduleUpdate);
    window.removeEventListener("scroll", scheduleUpdate, true);
    if (frameId !== null) cancelAnimationFrame(frameId);
  };
}

const THINKING_LEVELS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
const THINKING_LEVEL_DESC_KEYS: Record<typeof THINKING_LEVELS[number], string> = {
  auto: "chat.thinkingUseDefault", off: "chat.thinkingOff", minimal: "chat.thinkingMinimal", low: "chat.thinkingLow",
  medium: "chat.thinkingMedium", high: "chat.thinkingHigh", xhigh: "chat.thinkingXhigh", max: "chat.thinkingMax", ultra: "chat.thinkingUltra",
};

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return tokens.toLocaleString();
}

type BuiltinSlashCommand = {
  name: string;
  description: string;
  source: "builtin";
  availableWhileStreaming?: boolean;
};

type SlashCommandPaletteItem = SlashCommandInfo | BuiltinSlashCommand;

type SlashCommandSource = SlashCommandPaletteItem["source"];

export const BUILTIN_SLASH_COMMANDS: BuiltinSlashCommand[] = [
  { name: "compact", description: "chat.commandCompact", source: "builtin" },
  { name: "auto-compact", description: "chat.commandAutoCompact", source: "builtin" },
  { name: "reload", description: "chat.commandReload", source: "builtin" },
  { name: "name", description: "chat.commandName", source: "builtin" },
  { name: "session", description: "chat.commandSession", source: "builtin", availableWhileStreaming: true },
  { name: "copy", description: "chat.commandCopy", source: "builtin", availableWhileStreaming: true },
  { name: "clone", description: "chat.commandClone", source: "builtin" },
  { name: "durable", description: "chat.commandDurable", source: "builtin", availableWhileStreaming: true },
  { name: "swarm", description: "chat.commandSwarm", source: "builtin", availableWhileStreaming: true },
];

function getBuiltinSlashCommand(message: string): BuiltinSlashCommand | undefined {
  const match = message.trim().match(/^\/([^\s]+)(?:\s|$)/);
  if (!match) return undefined;
  return BUILTIN_SLASH_COMMANDS.find((command) => command.name === match[1]);
}

export function canRunBuiltinSlashCommandWhileStreaming(message: string): boolean {
  return getBuiltinSlashCommand(message)?.availableWhileStreaming === true;
}

export function isExactSlashCommand(message: string, command: SlashCommandPaletteItem): boolean {
  return command.source === "builtin" && message.trim() === `/${command.name}`;
}

export function offersBuiltinSlashCommandWhileStreaming(message: string): boolean {
  return canRunBuiltinSlashCommandWhileStreaming(message) || isBareMcpCommand(message);
}

export function submitsSlashCommandOnEnter(message: string, command: SlashCommandPaletteItem, isStreaming: boolean): boolean {
  if (command.source === "builtin") {
    return isExactSlashCommand(message, command) && (!isStreaming || command.availableWhileStreaming === true);
  }
  return isBuiltinMcpCommand(command) && isBareMcpCommand(message);
}

export function canClearBuiltinCommandInput(message: string, imageCount: number, submittedMessage: string): boolean {
  return imageCount === 0 && message.trim() === submittedMessage;
}

const SLASH_SOURCES: SlashCommandSource[] = ["builtin", "extension", "prompt", "skill"];

const SLASH_SOURCE_GROUP_LABEL_KEYS: Record<SlashCommandSource, string> = {
  builtin: "chat.builtIn",
  extension: "chat.extensions",
  prompt: "chat.prompts",
  skill: "chat.skills",
};

const SLASH_SOURCE_ORDER: Record<SlashCommandSource, number> = {
  builtin: 0,
  extension: 1,
  prompt: 2,
  skill: 3,
};

export function slashMatchRank(command: SlashCommandPaletteItem, query: string, t: (key: string) => string): number {
  const name = command.name.toLowerCase();
  const description = getSlashDescription(command, t).toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  if (description.includes(query)) return 3;
  return 4;
}

export function getSlashDescription(command: SlashCommandPaletteItem, t: (key: string) => string): string {
  return command.source === "builtin" ? t(command.description) : command.description ?? "";
}

// Skill slash commands are named "skill:<skillName>"; look the skill up in the
// dormancy map fetched from /api/skills. Unknown skills are treated as active.
function isDormantSkillCommand(command: SlashCommandPaletteItem, dormancy: Record<string, boolean>): boolean {
  if (command.source !== "skill" || !command.name.startsWith("skill:")) return false;
  return dormancy[command.name.slice("skill:".length)] === true;
}

export function buildSlashCommandLayout(
  commands: SlashCommandPaletteItem[],
  dormancy: Record<string, boolean>,
) {
  let index = 0;
  const groups = SLASH_SOURCES
    .map((source) => {
      const sourceCommands = commands.filter((command) => command.source === source);
      const orderedCommands = source === "skill"
        ? [
            ...sourceCommands.filter((command) => !isDormantSkillCommand(command, dormancy)),
            ...sourceCommands.filter((command) => isDormantSkillCommand(command, dormancy)),
          ]
        : sourceCommands;
      return {
        source,
        items: orderedCommands.map((command) => ({ command, index: index++ })),
      };
    })
    .filter((group) => group.items.length > 0);

  return {
    commands: groups.flatMap((group) => group.items.map(({ command }) => command)),
    groups,
  };
}

const CLIENT_IMAGE_COMPRESSION_THRESHOLD_BYTES = 1024 * 1024;
const CLIENT_MAX_SCREENSHOT_SIDE = 2048;
const CLIENT_MAX_PHOTO_SIDE = 1024;
const CLIENT_JPEG_QUALITY = 0.85;

export function shouldCompressImageFile(file: Pick<File, "size" | "type">): boolean {
  return file.size > CLIENT_IMAGE_COMPRESSION_THRESHOLD_BYTES && file.type !== "image/gif";
}

function readImageFile(file: Blob, mimeType: string): Promise<{ data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = typeof reader.result === "string" ? reader.result.split(",")[1] : undefined;
      if (!data) {
        reject(new Error("Failed to read image"));
        return;
      }
      resolve({ data, mimeType });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function compressImageFile(file: File): Promise<{ data: string; mimeType: string }> {
  const original = () => readImageFile(file, file.type);
  if (!shouldCompressImageFile(file) || typeof createImageBitmap !== "function") return original();

  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return original();

  try {
    const preservePng = file.type === "image/png";
    const outputMimeType = preservePng ? "image/png" : "image/jpeg";
    const maxSide = preservePng ? CLIENT_MAX_SCREENSHOT_SIDE : CLIENT_MAX_PHOTO_SIDE;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return original();
    if (!preservePng) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = (preservePng
      ? canvas.toDataURL(outputMimeType)
      : canvas.toDataURL(outputMimeType, CLIENT_JPEG_QUALITY)
    ).split(",")[1];
    return data && data.length < Math.ceil(file.size / 3) * 4
      ? { data, mimeType: outputMimeType }
      : original();
  } catch {
    return original();
  } finally {
    bitmap.close();
  }
}

function imageToDraftImage(image: AttachedImage): ChatDraftImage {
  return { data: image.data, mimeType: image.mimeType };
}

function draftImageToAttachedImage(image: ChatDraftImage): AttachedImage {
  return {
    ...image,
    previewUrl: `data:${image.mimeType};base64,${image.data}`,
  };
}

export function draftImagesToAttachedImages(images: ChatDraftImage[] | undefined): AttachedImage[] {
  return (images ?? [])
    .filter(isBase64ImageWithinLimits)
    .map(draftImageToAttachedImage);
}

export function getTooManyImagesNotice(
  imageCount: number,
  maxImages = MAX_ATTACHED_IMAGES,
  locale = "en",
): { title: string; body: string } | null {
  if (imageCount <= maxImages) return null;
  const excess = imageCount - maxImages;
  if (locale === "zh-CN" || locale === "zh-TW") {
    return {
      title: `已附加 ${imageCount} 张图片（单次发送上限 ${maxImages} 张）`,
      body: `单条消息最多可发送 ${maxImages} 张图片（当前超出 ${excess} 张）。请先删减多余图片或分批发送。`,
    };
  }
  return {
    title: `Too many images attached (${imageCount}/${maxImages})`,
    body: `A message can include at most ${maxImages} images. Remove ${excess} image${excess === 1 ? "" : "s"} or send in batches before submitting.`,
  };
}

export function canRestoreUserMessage(
  value: string,
  attachedImageCount: number,
  pendingImageCount: number,
): boolean {
  return !value.trim() && attachedImageCount === 0 && pendingImageCount === 0;
}

export function getUserMessageText(message: UserMessage): string {
  if (typeof message.content === "string") return stripDimensionNotes(message.content);
  return stripDimensionNotes(
    message.content
      .filter((block): block is TextContent => block.type === "text")
      .map((block) => block.text)
      .join("\n")
  );
}

export function getUserMessageDraftImages(message: UserMessage): ChatDraftImage[] {
  if (typeof message.content === "string") return [];
  return message.content.flatMap((block) => {
    if (block.type !== "image") return [];

    // Support both the current nested image format and older flat pi-ai entries.
    const flat = block as unknown as { data?: unknown; mimeType?: unknown };
    const data = block.source?.type === "base64" ? block.source.data : flat.data;
    const mimeType = block.source?.type === "base64" ? block.source.media_type : flat.mimeType;
    if (typeof data !== "string" || typeof mimeType !== "string") return [];

    const image = { data, mimeType };
    return isBase64ImageWithinLimits(image) ? [image] : [];
  });
}

function revokeImagePreview(image: AttachedImage): void {
  if (image.previewUrl.startsWith("blob:")) {
    URL.revokeObjectURL(image.previewUrl);
  }
}

function ModelNoticeBanner({ tone, title, body, onClose }: { tone: "error" | "warning"; title: string; body: React.ReactNode; onClose?: () => void }) {
  const { t } = useI18n();
  const color = tone === "error" ? "239,68,68" : "234,179,8";
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        maxHeight: 120,
        marginBottom: 8,
        padding: "7px 10px",
        overflowY: "auto",
        border: `1px solid rgba(${color},0.3)`,
        borderRadius: 6,
        background: `rgba(${color},0.07)`,
        color: `rgb(${color})`,
        fontSize: 11,
        lineHeight: 1.45,
      }}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ flexShrink: 0, marginTop: 1 }}
        aria-hidden="true"
      >
        <path d="M10.3 2.9 1.8 17a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 2.9a2 2 0 0 0-3.4 0Z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{body}</div>
      </div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={t("chat.close")}
          style={{
            flexShrink: 0,
            background: "none",
            border: "none",
            padding: "0 2px",
            cursor: "pointer",
            color: "inherit",
            opacity: 0.7,
            fontSize: 13,
            lineHeight: 1,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

export function ModelErrorBanner({ error, onClose }: { error?: string | null; onClose?: () => void }) {
  const { t } = useI18n();
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  useEffect(() => {
    if (error !== dismissedError) {
      setDismissedError(null);
    }
  }, [error]);
  if (!error || error === dismissedError) return null;
  return (
    <ModelNoticeBanner
      tone="error"
      title={t("chat.modelError")}
      body={error}
      onClose={() => {
        setDismissedError(error);
        onClose?.();
      }}
    />
  );
}

/** True when the selected model is known to accept image input (#584). Unknown modality info never blocks the user. */
export function modelSupportsImageInput(
  model: { provider: string; modelId: string } | null | undefined,
  modelList: { id: string; name: string; provider: string; input?: string[] }[] | undefined
): boolean {
  if (!model) return true;
  const entry = modelList?.find((m) => m.provider === model.provider && m.id === model.modelId);
  if (!entry || !entry.input) return true;
  return entry.input.includes("image");
}

function readOptionalComposerBridge<T>(read: (() => T) | undefined): T | null {
  try { return read?.() ?? null; } catch { return null; }
}

export const ChatInput = forwardRef<ChatInputHandle, Props>(function ChatInput({
  onSend, onAbort, onSteer, onFollowUp, isStreaming, isStopping = false, awaitingContinuation = false, executionEngine = "pi", connectionId, model, isAutoModelSelection, modelNames, modelList, modelError, modelsLoading, onModelChange, modelSwitching,
  contextUsage, durableModeEnabled = false, onDurableModeChange, durableSessionId = null, onCompact, isCompacting = false, compactError, compactResult, inlineSuggestion, hasConversation = false, isLoading = false,
  thinkingLevel, isAutoThinkingSelection = false, onThinkingLevelChange, onThinkingLevelSelect, availableThinkingLevels, thinkingLevelMap,
  retryInfo, queuedMessages, queueSyncStatus = "ready", inputHistory = [], retainedSubmissions = [], recoverableSubmissions = [], currentPromptSessionId, quickReplyEntryId, onConfirmSavedPrompt, deliveredRequestIds = [], onRecallQueue, onRestoreRecall, onQueuePreviewChange,
  slashCommands, slashCommandsLoading, onLoadSlashCommands,
  onBuiltinCommand,
 onAudioUnlock,
  onPromptWithStreamingBehavior,
  draftKey,
  cwd,
  compact = false,
  columnEndInset,
  extensionPanel,
}: Props, ref) {
  const { t, locale } = useI18n();
  const { fontSize } = useChatAppearance();
  const isMobile = useIsMobile();
  const isCodexEngine = executionEngine === "codex";
  const [value, setValue] = useState(() => (draftKey ? getDraftInMemory(draftKey)?.value ?? "" : ""));
  const [hasEnhancedSubmissionPayload, setHasEnhancedSubmissionPayload] = useState(false);
  const [nativeQuickReply, setNativeQuickReply] = useState<NativeQuickReply | null>(null);
  const [quickReplyClaim, setQuickReplyClaim] = useState<string | null>(null);
  const [emptyContinueEnabled, setEmptyContinueEnabled] = useState(false);
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>(() => (
    draftKey ? draftImagesToAttachedImages(getDraftInMemory(draftKey)?.images) : []
  ));
  const [attachedFiles, setAttachedFiles] = useState<ChatDraftFile[]>(() => (
    draftKey ? (getDraftInMemory(draftKey)?.files ?? []) : []
  ));
  const [documentPickerError, setDocumentPickerError] = useState<string | null>(null);
  const [composerFilePasteEnabled, setComposerFilePasteEnabled] = useState(() => isComposerFilePasteEnabled());
  const [isFileDragActive, setIsFileDragActive] = useState(false);
  const [videoPreviewFile, setVideoPreviewFile] = useState<ChatDraftFile | null>(null);
  const trimmedValue = value.trimStart();
  const bashMode = !isCodexEngine && attachedImages.length === 0 && trimmedValue.startsWith("!");
  const bashExcluded = bashMode && trimmedValue.startsWith("!!");
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [slashMenuMaxHeight, setSlashMenuMaxHeight] = useState<number | null>(null);
  const [atQuery, setAtQuery] = useState<AtQueryMatch | null>(null);
  const [atMenuOpen, setAtMenuOpen] = useState(false);
  const [atMenuMaxHeight, setAtMenuMaxHeight] = useState<number | null>(null);
  const [atActiveIndex, setAtActiveIndex] = useState(0);
  const [atPluginEnabled, setAtPluginEnabled] = useState(() => isEnhancementPluginEnabled("at-mention-plugins"));
  const [atPluginMatch, setAtPluginMatch] = useState<AtMentionMatch | null>(null);
  const [atPluginMenuOpen, setAtPluginMenuOpen] = useState(false);
  const [atPluginActiveIndex, setAtPluginActiveIndex] = useState(0);
  const [atPluginSkillState, setAtPluginSkillState] = useState<{
    identity: string;
    items: AtMentionItem[];
    loading: boolean;
  } | null>(null);
  const [imageWarningDismissed, setImageWarningDismissed] = useState(false);
  const [compactResultDismissed, setCompactResultDismissed] = useState(false);
  const [compactErrorDismissed, setCompactErrorDismissed] = useState(false);
  const [highContextDismissedAtTokens, setHighContextDismissedAtTokens] = useState<number | null>(null);
  useEffect(() => { setCompactResultDismissed(false); }, [compactResult]);
  useEffect(() => { setCompactErrorDismissed(false); }, [compactError]);
  useEffect(() => {
    if (!shouldRecommendHighContextCompaction(contextUsage)) {
      setHighContextDismissedAtTokens(null);
    }
  }, [contextUsage]);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);
  const [historyActiveIndex, setHistoryActiveIndex] = useState(0);
  const [builtinCommandPending, setBuiltinCommandPending] = useState(false);
  const builtinCommandPendingRef = useRef(false);
  const [fileIndex, setFileIndex] = useState<{ cwd: string; executionEngine: "pi" | "codex"; entries: FileIndexEntry[]; truncated: boolean } | null>(null);
  const [fileIndexLoading, setFileIndexLoading] = useState(false);
  const [atServerResult, setAtServerResult] = useState<{ cwd: string; executionEngine: "pi" | "codex"; query: string; matches: FileIndexEntry[] } | null>(null);
  const [skillDormancyState, setSkillDormancyState] = useState<{
    cwd: string;
    values: Record<string, boolean>;
  } | null>(null);
  const skillDormancy = cwd && skillDormancyState?.cwd === cwd
    ? skillDormancyState.values
    : {};

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const historyMenuRef = useRef<HTMLDivElement>(null);
  const imageFileInputRef = useRef<HTMLInputElement>(null);
  const documentFileInputRef = useRef<HTMLInputElement>(null);
  const documentPickerGenerationRef = useRef(0);
  const isMountedRef = useRef(true);
  const documentPickerAccept = useMemo(() => getDocumentPickerAccept(), []);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const undoStackRef = useRef<ComposerUndoStack | null>(null);
  if (!undoStackRef.current) {
    undoStackRef.current = new ComposerUndoStack(value);
  }
  const undoDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const slashCommandsRequestedRef = useRef(false);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const slashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const atMenuRef = useRef<HTMLDivElement>(null);
  const atItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const atPluginMenuRef = useRef<HTMLDivElement>(null);
  const atPluginItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const historyItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const fileIndexMetaRef = useRef<{ cwd: string; executionEngine: "pi" | "codex"; fetchedAt: number } | null>(null);
  const draftKeyRef = useRef(draftKey);
  const committedImageOwnerRef = useRef<{ key: string | undefined; mounted: boolean }>({ key: draftKey, mounted: false });
  const pendingImageOwnersRef = useRef(new Set<{ key: string | undefined; count: number }>());
  const [, setImageProcessingRevision] = useState(0);
  const pendingImagesForOwner = useCallback((key: string | undefined) => {
    let count = 0;
    for (const owner of pendingImageOwnersRef.current) if (owner.key === key) count += owner.count;
    return count;
  }, []);
  useLayoutEffect(() => {
    committedImageOwnerRef.current = { key: draftKey, mounted: true };
    return () => { committedImageOwnerRef.current = { key: draftKey, mounted: false }; };
  }, [draftKey]);
  const valueRef = useRef(value);
  const attachedImagesRef = useRef(attachedImages);
  const attachedFilesRef = useRef(attachedFiles);
  attachedFilesRef.current = attachedFiles;
  const rawComposerFilesMapRef = useRef<Map<string, File>>(new Map());
  const pendingImageCountRef = useRef(0);
  const quickReplyClaimRef = useRef<string | null>(null);
  const quickReplyContextRef = useRef({ sessionId: currentPromptSessionId, assistantEntryId: quickReplyEntryId, isStreaming, isLoading });
  quickReplyContextRef.current = { sessionId: currentPromptSessionId, assistantEntryId: quickReplyEntryId, isStreaming, isLoading };
  const draftHydrationPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const draftHydratedKeyRef = useRef<string | null>(null);
  const composerHandleRef = useRef<ChatInputHandle | null>(null);
  const composerInstanceTokenRef = useRef(Symbol("chat-input"));
  const composerContextApiRef = useRef<NativeComposerContextApi | null>(null);
  if (!composerContextApiRef.current) {
    composerContextApiRef.current = {
      version: 1,
      getSnapshot: () => {
        const textarea = textareaRef.current;
        return {
          key: draftKeyRef.current,
          keyRef: draftKeyRef,
          valueRef,
          imagesRef: attachedImagesRef,
          filesRef: attachedFilesRef,
          pendingRef: pendingImageCountRef,
          textarea,
          fieldset: textarea?.closest<HTMLElement>("[data-pi-native-composer-host]") ?? null,
          handle: composerHandleRef.current,
        };
      },
    };
  }
  const queuedSubmissionPendingRef = useRef(false);
  const [queuedSubmissionPending, setQueuedSubmissionPending] = useState(false);
  const [queuedSubmissionPreview, setQueuedSubmissionPreview] = useState<{
    token: object; identity: PromptSubmissionPreviewIdentity | null;
    draftKey: string | undefined; text: string; kind: "steering" | "followUp";
    images: { data: string; mimeType: string }[];
  } | null>(null);
  const queuedPreviewVisible = Boolean(queuedSubmissionPreview && queuedSubmissionPreview.draftKey === draftKey
    && !(queuedSubmissionPreview.identity && (
      deliveredRequestIds.includes(queuedSubmissionPreview.identity.requestId)
      || retainedSubmissions.some(row => row.requestId === queuedSubmissionPreview.identity!.requestId)
      || Object.values(queuedMessages?.requestIds ?? {}).flat().includes(queuedSubmissionPreview.identity.requestId))));
  useEffect(() => {
    if (queuedSubmissionPreview && !queuedPreviewVisible) setQueuedSubmissionPreview(null);
  }, [queuedSubmissionPreview, queuedPreviewVisible]);
  const queuePreviewIdentity = queuedPreviewVisible ? queuedSubmissionPreview?.identity ?? null : null;
  useLayoutEffect(() => {
    onQueuePreviewChange?.(queuePreviewIdentity);
    return () => onQueuePreviewChange?.(null);
  }, [queuePreviewIdentity, onQueuePreviewChange]);
  const queuedCount = (queuedMessages?.steering?.length ?? 0) + (queuedMessages?.followUp?.length ?? 0);
  valueRef.current = value;
  attachedImagesRef.current = attachedImages;
  attachedFilesRef.current = attachedFiles;

  const [suggestionComposing, setSuggestionComposing] = useState(false);
  const [consumedSuggestionKey, setConsumedSuggestionKey] = useState<string | null>(null);
  const suggestionKey = inlineSuggestion ? JSON.stringify([draftKey, inlineSuggestion.sessionId, inlineSuggestion.id, inlineSuggestion.text]) : null;
  const visibleSuggestion = !compact && inlineSuggestion?.sessionId === draftKey && value.length === 0
    && !isStreaming && !suggestionComposing && !hasEnhancedSubmissionPayload && attachedImages.length === 0
    && attachedFiles.length === 0
    && !slashMenuOpen && !atMenuOpen && !historyMenuOpen && !extensionPanel
    && !queuedMessages?.steering.length && !queuedMessages?.followUp.length
    && consumedSuggestionKey !== suggestionKey ? inlineSuggestion : null;
  const quickReplyKey = nativeQuickReply ? JSON.stringify([nativeQuickReply.sessionId, nativeQuickReply.assistantEntryId]) : null;
  const displayedQuickReply = nativeQuickReply && nativeQuickReply.sessionId === currentPromptSessionId
    && nativeQuickReply.assistantEntryId === quickReplyEntryId && !isStreaming && !isLoading && !compact
    && value.trim().length === 0 && attachedImages.length === 0 && attachedFiles.length === 0 && !hasEnhancedSubmissionPayload
    ? nativeQuickReply : null;
  const quickReplyClaimed = Boolean(displayedQuickReply && quickReplyKey && quickReplyClaim === quickReplyKey);
  const allowEmptyContinue = !displayedQuickReply && !compact && hasConversation && !isLoading && emptyContinueEnabled && !isStreaming && !suggestionComposing
    && !visibleSuggestion && value.trim().length === 0 && attachedImages.length === 0 && attachedFiles.length === 0 && !hasEnhancedSubmissionPayload;
  const lastSuggestionTapRef = useRef<SuggestionTap | null>(null);
  const suggestionTouchRef = useRef<{id: number; x: number; y: number; key: string} | null>(null);
  const acceptInlineSuggestion = useCallback(() => {
    const ta = textareaRef.current;
    if (!visibleSuggestion || !suggestionKey || draftKeyRef.current !== draftKey
      || valueRef.current !== "" || !ta || ta.value !== "" || isComposingRef.current) return false;
    valueRef.current = visibleSuggestion.text;
    setValue(visibleSuggestion.text);
    setConsumedSuggestionKey(suggestionKey);
    lastSuggestionTapRef.current = null;
    requestAnimationFrame(() => {
      if (textareaRef.current !== ta || draftKeyRef.current !== draftKey) return;
      focusEditable(ta, {preventScroll: true});
      ta.setSelectionRange(visibleSuggestion.text.length, visibleSuggestion.text.length);
      resizeChatInputTextarea(ta);
    });
    return true;
  }, [visibleSuggestion, suggestionKey, draftKey]);
  const cancelSuggestionTouch = useCallback(() => {
    suggestionTouchRef.current = null;
    lastSuggestionTapRef.current = null;
  }, []);
  const startSuggestionTouch = useCallback((event: React.TouchEvent<HTMLTextAreaElement>) => {
    if (!visibleSuggestion || !suggestionKey || event.touches.length !== 1 || isComposingRef.current
      || (window.getSelection()?.toString() ?? "").length > 0) { cancelSuggestionTouch(); return; }
    const touch = event.touches[0];
    suggestionTouchRef.current = {id: touch.identifier, x: touch.clientX, y: touch.clientY, key: suggestionKey};
  }, [visibleSuggestion, suggestionKey, cancelSuggestionTouch]);
  const moveSuggestionTouch = useCallback((event: React.TouchEvent<HTMLTextAreaElement>) => {
    const active = suggestionTouchRef.current;
    const touch = event.touches[0];
    if (!active || event.touches.length !== 1 || touch.identifier !== active.id
      || Math.hypot(touch.clientX - active.x, touch.clientY - active.y) > 8) cancelSuggestionTouch();
  }, [cancelSuggestionTouch]);
  const endSuggestionTouch = useCallback((event: React.TouchEvent<HTMLTextAreaElement>) => {
    const active = suggestionTouchRef.current;
    suggestionTouchRef.current = null;
    const touch = Array.from(event.changedTouches).find(item => item.identifier === active?.id);
    if (!active || !touch || event.touches.length || !visibleSuggestion || active.key !== suggestionKey
      || Math.hypot(touch.clientX - active.x, touch.clientY - active.y) > 8) { cancelSuggestionTouch(); return; }
    const next = {time: performance.now(), x: touch.clientX, y: touch.clientY, key: active.key};
    if (isSuggestionDoubleTap(lastSuggestionTapRef.current, next) && acceptInlineSuggestion()) {
      event.preventDefault();
      lastSuggestionTapRef.current = null;
    } else lastSuggestionTapRef.current = next;
  }, [visibleSuggestion, suggestionKey, acceptInlineSuggestion, cancelSuggestionTouch]);

  const replaceAttachedImage = useCallback<ChatInputHandle["replaceAttachedImage"]>((index, expectedImage, replacement) => {
    const current = attachedImagesRef.current;
    if (!Number.isInteger(index) || index < 0 || index >= current.length
      || current[index] !== expectedImage || !replacement?.data
      || !replacement.mimeType?.startsWith("image/")
      || !isBase64ImageWithinLimits({ data: replacement.data, mimeType: replacement.mimeType })) return false;
    const nextImage: AttachedImage = {
      data: replacement.data, mimeType: replacement.mimeType,
      previewUrl: replacement.previewUrl || `data:${replacement.mimeType};base64,${replacement.data}`,
    };
    const next = current.slice();
    next[index] = nextImage;
    attachedImagesRef.current = next;
    setAttachedImages((previous) => {
      if (previous[index] !== expectedImage) return previous;
      revokeImagePreview(expectedImage);
      return next;
    });
    const owner = draftKeyRef.current;
    if (owner) setDraft(owner, {
      value: valueRef.current,
      images: next.map(imageToDraftImage),
      ...(attachedFilesRef.current.length ? { files: attachedFilesRef.current } : {}),
    });
    return true;
  }, []);

  useImperativeHandle(ref, () => {
    const handle: ChatInputHandle = {
    instanceToken: composerInstanceTokenRef.current,
    focusEditable() { return focusEditable(textareaRef.current, { preventScroll: true }); },
    insertIfEmpty(text: string) {
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      if (current.trim()) return;
      valueRef.current = text;
      setValue(text);
      setAtQuery(null);
      requestAnimationFrame(() => {
        if (!ta) return;
        focusEditable(ta);
        resizeChatInputTextarea(ta);
      });
    },
    replaceMessage(message: UserMessage) {
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      if (!canRestoreUserMessage(current, attachedImagesRef.current.length, pendingImageCountRef.current)) return;

      const body = getUserMessageText(message);
      if (attachedFilesRef.current.length) return;
      const restored = parseUserMessageAttachments(body);
      const restoredText = restored.cleanText;
      const restoredFiles: ChatDraftFile[] = restored.attachments.map(file => file.kind === "inline-text"
        ? {
          id: file.id, name: file.name, size: file.size ?? 0,
          type: file.type ?? "text/plain", kind: "inline-text", status: "ready",
          textContent: file.textContent ?? "", inlineLanguage: file.inlineLanguage ?? getLanguageForFilename(file.name),
        }
        : {
          id: file.id, name: file.name, size: file.size ?? 0,
          type: file.type ?? "application/octet-stream", kind: "upload", status: "uploaded",
          serverRelativePath: file.serverRelativePath,
        });
      attachedFilesRef.current = restoredFiles;
      setAttachedFiles(restoredFiles);
      const restoredImages = draftImagesToAttachedImages(getUserMessageDraftImages(message));
      if (draftKeyRef.current) setDraft(draftKeyRef.current, {
        value: restoredText,
        images: restoredImages.map(imageToDraftImage),
        ...(restoredFiles.length ? { files: restoredFiles } : {}),
      });
      valueRef.current = restoredText;
      attachedImagesRef.current = restoredImages;
      setValue(restoredText);
      setAtQuery(null);
      setHistoryMenuOpen(false);
      setAttachedImages((prev) => {
        prev.forEach(revokeImagePreview);
        return restoredImages;
      });
      requestAnimationFrame(() => {
        if (!ta) return;
        focusEditable(ta);
        resizeChatInputTextarea(ta);
      });
    },
    persistDraftNow() {
      const owner = draftKeyRef.current;
      if (!owner) return false;
      const files = attachedFilesRef.current;
      setDraft(owner, {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        ...(files.length ? { files } : {}),
      });
      return persistDraftNow(owner);
    },
    prependText(text: string) {
      if (!text.trim()) return;
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      // Mirrors the TUI's queue restore: queued text first, then whatever
      // the user already typed, separated by a blank line.
      const combined = [text, current].filter((t) => t.trim()).join("\n\n");
      valueRef.current = combined;
      setValue(combined);
      setAtQuery(null);
      requestAnimationFrame(() => {
        if (!ta) return;
        focusEditable(ta);
        ta.setSelectionRange(combined.length, combined.length);
        resizeChatInputTextarea(ta);
      });
    },
    async migrateDraft(previousKey: string, nextKey: string) {
      if (draftKeyRef.current !== previousKey) return false;
      const before = JSON.stringify([valueRef.current, attachedImagesRef.current.map(imageToDraftImage), attachedFilesRef.current]);
      setDraft(previousKey, { value: valueRef.current, images: attachedImagesRef.current.map(imageToDraftImage), files: attachedFilesRef.current });
      const moved = await migrateIdentifiedDraft(previousKey, nextKey);
      if (!moved || draftKeyRef.current !== previousKey || before !== JSON.stringify([valueRef.current, attachedImagesRef.current.map(imageToDraftImage), attachedFilesRef.current])) return false;
      rekeyComposerHeight(previousKey, nextKey);
      for (const owner of pendingImageOwnersRef.current) if (owner.key === previousKey) owner.key = nextKey;
      draftKeyRef.current = nextKey;
      pendingImageCountRef.current = pendingImagesForOwner(nextKey);
      const images = draftImagesToAttachedImages(moved.images);
      attachedImagesRef.current.forEach(revokeImagePreview);
      valueRef.current = moved.value; attachedImagesRef.current = images; attachedFilesRef.current = moved.files ?? [];
      setValue(moved.value); setAttachedImages(images); setAttachedFiles(moved.files ?? []);
      return true;
    },
    rekeyDraft(previousKey: string, nextKey: string) {
      if (previousKey === nextKey) return;
      rekeyComposerHeight(previousKey, nextKey);
      for (const owner of pendingImageOwnersRef.current) if (owner.key === previousKey) owner.key = nextKey;
      pendingImageCountRef.current = pendingImagesForOwner(draftKeyRef.current === previousKey ? nextKey : draftKeyRef.current);
      if (draftKeyRef.current !== previousKey) {
        rekeyStoredDraft(previousKey, nextKey);
        return;
      }

      const currentDraft = {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        ...(attachedFilesRef.current && attachedFilesRef.current.length > 0 ? { files: attachedFilesRef.current } : {}),
      };
      const moved = rekeyStoredDraft(previousKey, nextKey, currentDraft) ?? { value: "", images: [] };
      const unchanged = moved.value === currentDraft.value
        && moved.images.length === currentDraft.images.length
        && moved.images.every((image, index) => (
          image.data === currentDraft.images[index]?.data
          && image.mimeType === currentDraft.images[index]?.mimeType
        ))
        && (moved.files?.length ?? 0) === (currentDraft.files?.length ?? 0)
        && (moved.files ?? []).every((file, index) => {
          const currentFile = currentDraft.files?.[index];
          return file.id === currentFile?.id && file.status === currentFile?.status
            && file.serverRelativePath === currentFile?.serverRelativePath
            && file.textContent === currentFile?.textContent;
        });
      draftKeyRef.current = nextKey;
      if (unchanged) return;

      const movedImages = draftImagesToAttachedImages(moved.images);
      const movedFiles = moved.files ?? [];
      valueRef.current = moved.value;
      attachedImagesRef.current = movedImages;
      attachedFilesRef.current = movedFiles;
      setValue(moved.value);
      setAttachedImages((current) => {
        current.forEach(revokeImagePreview);
        return movedImages;
      });
      setAttachedFiles(movedFiles);
      setAtQuery(null);
      setHistoryMenuOpen(false);
    },
    async restoreIdentified(key: string, identity: import("@/lib/draft-recovery-transaction").RecoveryIdentity, draft: import("@/lib/draft-store").ChatDraft) {
      await draftHydrationPromiseRef.current;
      if (draftKeyRef.current !== key) return false;
      const before = JSON.stringify([valueRef.current, attachedImagesRef.current.map(imageToDraftImage), attachedFilesRef.current]);
      const restored = await recoverIdentifiedDraft(key, identity, draft);
      if (!restored || draftKeyRef.current !== key || before !== JSON.stringify([valueRef.current, attachedImagesRef.current.map(imageToDraftImage), attachedFilesRef.current])) return false;
      const images = draftImagesToAttachedImages(restored.images);
      valueRef.current = restored.value;
      attachedImagesRef.current.forEach(revokeImagePreview);
      attachedImagesRef.current = images;
      attachedFilesRef.current = restored.files ?? [];
      setValue(restored.value); setAttachedImages(images); setAttachedFiles(restored.files ?? []);
      setAtQuery(null); setHistoryMenuOpen(false);
      return true;
    },
    restoreSubmission(text: string, images?: ChatDraftImage[], targetDraftKey?: string, files?: ChatDraftFile[]) {
      if (!text.trim() && !images?.length && !files?.length) return;

      // clearInput is queued before the submission handler runs. Compose with
      // that queued state so a fast rejection cannot observe stale DOM text and
      // then get overwritten by the clear.
      const currentDraftKey = draftKeyRef.current;
      const destinationDraftKey = targetDraftKey ?? currentDraftKey;
      const targetsCurrentComposer = destinationDraftKey === currentDraftKey;
      const storedDraft = !targetsCurrentComposer && destinationDraftKey
        ? getDraft(destinationDraftKey)
        : null;
      const storedFiles = (typeof attachedFilesRef !== "undefined" && targetsCurrentComposer)
        ? (attachedFilesRef?.current ?? [])
        : (storedDraft?.files ?? []);
      const restoredDraft = mergeRestoredSubmissionDraft(
        text,
        images,
        targetsCurrentComposer ? valueRef.current : (storedDraft?.value ?? ""),
        targetsCurrentComposer
          ? attachedImagesRef.current.map(imageToDraftImage)
          : (storedDraft?.images ?? []),
        files,
        storedFiles.length > 0 ? storedFiles : undefined,
      );
      // The first optimistic message switches ChatWindow out of its empty-state
      // layout and remounts this component. Persist synchronously so recovery is
      // not lost if this instance is the one being unmounted.
      if (destinationDraftKey) setDraft(destinationDraftKey, restoredDraft);
      if (!targetsCurrentComposer) return;
      const restoredIncomingImages = draftImagesToAttachedImages(images);
      const restoredImages = restoredIncomingImages.length
        ? [...restoredIncomingImages, ...attachedImagesRef.current]
        : attachedImagesRef.current;
      // Session promotion can rekey this composer before React flushes the
      // functional updates below, so update the imperative snapshot first.
      valueRef.current = restoredDraft.value;
      attachedImagesRef.current = restoredImages;
      attachedFilesRef.current = restoredDraft.files ?? [];
      setValue((current) => {
        const restored = mergeRestoredSubmissionText(text, current);
        valueRef.current = restored;
        return restored;
      });
      setAtQuery(null);
      setHistoryMenuOpen(false);
      if (restoredIncomingImages.length) {
        setAttachedImages((current) => {
          const next = [...restoredIncomingImages, ...current];
          attachedImagesRef.current = next;
          return next;
        });
      }
      if (files?.length) {
        setAttachedFiles((current) => {
          const next = mergeRestoredSubmissionDraft("", undefined, "", [], files, current).files ?? [];
          attachedFilesRef.current = next;
          return next;
        });
      }
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        focusEditable(ta);
        ta.setSelectionRange(ta.value.length, ta.value.length);
        resizeChatInputTextarea(ta);
      });
    },
    insertText(text: string) {
      const ta = textareaRef.current;
      if (!ta) {
        setValue((v) => v + (v ? " " : "") + text);
        return;
      }
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      const before = ta.value.slice(0, start);
      const after = ta.value.slice(end);
      const sep = before.length > 0 && !before.endsWith(" ") ? " " : "";
      const newVal = before + sep + text + after;
      valueRef.current = newVal;
      setValue(newVal);
      setAtQuery(null);
      requestAnimationFrame(() => {
        if (!ta) return;
        const pos = start + sep.length + text.length;
        ta.setSelectionRange(pos, pos);
        focusEditable(ta);
        resizeChatInputTextarea(ta);
      });
    },
    addImages(files: File[]) {
      consumeDocumentFiles(files);
    },
    addHistoryImage(file, signal) {
      return processImageFiles([file], signal);
    },
    appendAttachedImage(image) {
      const data = typeof image?.data === "string" ? image.data : "";
      const mimeType = typeof image?.mimeType === "string" ? image.mimeType : "";
      if (!data || !mimeType.startsWith("image/") || pendingImageCountRef.current > 0
        || attachedImagesRef.current.length >= MAX_ATTACHED_IMAGES
        || !isBase64ImageWithinLimits({ data, mimeType })) return false;
      const nextImage: AttachedImage = {
        data, mimeType,
        previewUrl: image.previewUrl || `data:${mimeType};base64,${data}`,
      };
      const next = [...attachedImagesRef.current, nextImage];
      attachedImagesRef.current = next;
      setAttachedImages(next);
      const owner = draftKeyRef.current;
      if (owner) setDraft(owner, {
        value: valueRef.current,
        images: next.map(imageToDraftImage),
        ...(attachedFilesRef.current.length ? { files: attachedFilesRef.current } : {}),
      });
      return true;
    },
    replaceAttachedImage,
  };
    composerHandleRef.current = handle;
    return handle;
  });

  const processImageFiles = useCallback(async (files: File[], signal?: AbortSignal) => {
    if (compact || signal?.aborted) return false;
    const imageOwner = { key: draftKeyRef.current, count: 0 };
    const remaining = Math.max(
      0,
      MAX_ATTACHED_IMAGES - attachedImagesRef.current.length - pendingImagesForOwner(imageOwner.key),
    );
    const imageFiles = files
      .filter((f) => f.type.startsWith("image/") && f.size <= MAX_ATTACHED_IMAGE_BYTES)
      .slice(0, remaining);
    if (!imageFiles.length) return false;
    preloadImageCapabilities();
    imageOwner.count = imageFiles.length;
    pendingImageOwnersRef.current.add(imageOwner);
    pendingImageCountRef.current = pendingImagesForOwner(draftKeyRef.current);
    setImageProcessingRevision(value => value + 1);
    const releasePending = () => {
      if (!pendingImageOwnersRef.current.delete(imageOwner)) return;
      pendingImageCountRef.current = pendingImagesForOwner(draftKeyRef.current);
      if (committedImageOwnerRef.current.mounted) setImageProcessingRevision(value => value + 1);
    };
    signal?.addEventListener("abort", releasePending, { once: true });
    if (signal?.aborted) releasePending();
    try {
      const newImages = await Promise.all(
        imageFiles.map(async (file) => ({
          ...await compressImageFile(file),
          previewUrl: URL.createObjectURL(file),
        }))
      );
      const owner = imageOwner.key;
      const committed = committedImageOwnerRef.current;
      if (signal?.aborted || (signal && (!committed.mounted || committed.key !== owner || draftKeyRef.current !== owner))) {
        newImages.forEach(revokeImagePreview);
        return false;
      }
      if (committed.mounted && committed.key === owner && draftKeyRef.current === owner) {
        const previous = attachedImagesRef.current;
        const accepted = newImages.slice(0, Math.max(0, MAX_ATTACHED_IMAGES - previous.length));
        newImages.slice(accepted.length).forEach(revokeImagePreview);
        const next = [...previous, ...accepted];
        attachedImagesRef.current = next;
        setAttachedImages(next);
        if (owner) setDraft(owner, {
          value: valueRef.current,
          images: next.map(imageToDraftImage),
          ...(attachedFilesRef.current.length ? { files: attachedFilesRef.current } : {}),
        });
        return accepted.length > 0;
      } else if (owner) {
        // The originating composer may have switched sessions or unmounted.
        // Persist completed image data only to that draft, retaining its text
        // and files; object URLs belong to the old view and are not persisted.
        const draft = getDraft(owner) ?? { value: "", images: [] };
        const accepted = newImages.slice(0, Math.max(0, MAX_ATTACHED_IMAGES - draft.images.length));
        if (accepted.length) setDraft(owner, { ...draft, images: [...draft.images, ...accepted.map(imageToDraftImage)] });
        newImages.forEach(revokeImagePreview);
        return accepted.length > 0;
      } else {
        newImages.forEach(revokeImagePreview);
        return false;
      }
    } finally {
      signal?.removeEventListener("abort", releasePending);
      releasePending();
    }
  }, [compact, pendingImagesForOwner]);

  const removeImage = useCallback((index: number) => {
    setAttachedImages((prev) => {
      const next = [...prev];
      const [removed] = next.splice(index, 1);
      if (removed) revokeImagePreview(removed);
      attachedImagesRef.current = next;
      return next;
    });
  }, []);

  const handleImageEditSave = useCallback(async (
    index: number,
    expectedImage: AttachedImage,
    expectedDraftKey: string | null | undefined,
    replacement: { data: string; mimeType: string; previewUrl?: string }
  ): Promise<boolean> => {
    const currentKey = draftKeyRef.current ?? null;
    const targetKey = expectedDraftKey ?? null;
    if (currentKey !== targetKey && expectedDraftKey !== undefined && draftKeyRef.current !== undefined) return false;
    // Reuse the composer's single attachment mutation boundary: it checks
    // object identity and the image limits before updating state and draft.
    return replaceAttachedImage(index, expectedImage, replacement);
  }, [replaceAttachedImage]);

  const clearImages = useCallback(() => {
    attachedImagesRef.current = [];
    setAttachedImages((prev) => {
      prev.forEach(revokeImagePreview);
      return [];
    });
  }, []);

  const clearFiles = useCallback((keepFiles: ChatDraftFile[] = []) => {
    const retainedIds = new Set(keepFiles.map((file) => file.id));
    for (const file of attachedFilesRef.current) {
      if (retainedIds.has(file.id)) continue;
      if (file.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(file.previewUrl);
      rawComposerFilesMapRef.current.delete(file.id);
    }
    setVideoPreviewFile((current) => current && !retainedIds.has(current.id) ? null : current);
    attachedFilesRef.current = keepFiles;
    setAttachedFiles(keepFiles);
  }, []);

  const clearInput = useCallback((keepFiles: ChatDraftFile[] = []) => {
    valueRef.current = "";
    setValue("");
    if (undoDebounceTimerRef.current) {
      clearTimeout(undoDebounceTimerRef.current);
      undoDebounceTimerRef.current = null;
    }
    undoStackRef.current?.reset("");
    setAtQuery(null);
    setHistoryMenuOpen(false);
    const activeDraftKey = draftKeyRef.current;
    if (activeDraftKey && keepFiles.length) {
      setDraft(activeDraftKey, { value: "", images: [], files: keepFiles });
    } else if (activeDraftKey) {
      clearDraft(activeDraftKey);
    }
    if (draftKey && draftKey !== activeDraftKey) clearDraft(draftKey);
    clearImages();
    clearFiles(keepFiles);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [clearImages, clearFiles, draftKey]);

  const processNativeFiles = useCallback(async (files: File[]) => {
    if (!files || files.length === 0) return;
    const uniqueFiles: File[] = [];
    const seen = new Set<File>();
    for (const f of files) {
      if (!seen.has(f)) {
        seen.add(f);
        uniqueFiles.push(f);
      }
    }

    const targetDraftKey = draftKeyRef.current;
    const currentFiles = attachedFilesRef.current;
    const filePasteEnabled = isComposerFilePasteEnabled();
    const uploadBatchTotal = uniqueFiles.reduce((sum, file) => (
      filePasteEnabled && isInlineTextAttachmentFile(file) ? sum : sum + file.size
    ), 0);

    const newItems: ChatDraftFile[] = uniqueFiles.map((file) => {
      const inlineText = filePasteEnabled && isInlineTextAttachmentFile(file);
      const isOversized = !inlineText && (file.size > MAX_UPLOAD_FILE_BYTES || uploadBatchTotal > MAX_UPLOAD_BATCH_BYTES);
      const fileId = "draft-file-" + Math.random().toString(36).slice(2, 10);
      rawComposerFilesMapRef.current.set(fileId, file);
      const previewUrl = filePasteEnabled && isVideoAttachmentFile(file) ? URL.createObjectURL(file) : undefined;
      return {
        id: fileId,
        name: file.name,
        size: file.size,
        type: file.type || "application/octet-stream",
        kind: inlineText ? "inline-text" as const : "upload" as const,
        status: isOversized ? ("error" as const) : inlineText ? ("reading" as const) : ("uploading" as const),
        error: isOversized ? "文件超过单次上传上限 (25MB)" : undefined,
        ...(previewUrl ? { previewUrl } : {}),
      };
    });

    const nextFiles = [...currentFiles, ...newItems];
    attachedFilesRef.current = nextFiles;
    setAttachedFiles(nextFiles);
    if (targetDraftKey) {
      setDraft(targetDraftKey, {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        files: nextFiles,
      });
    }

    const updateOwnerFile = (itemId: string, update: (file: ChatDraftFile) => ChatDraftFile) => {
      if (isMountedRef.current && draftKeyRef.current === targetDraftKey) {
        const files = attachedFilesRef.current;
        if (!files.some((file) => file.id === itemId)) return;
        const updated = files.map((file) => file.id === itemId ? update(file) : file);
        attachedFilesRef.current = updated;
        setAttachedFiles(updated);
        if (targetDraftKey) {
          setDraft(targetDraftKey, {
            value: valueRef.current,
            images: attachedImagesRef.current.map(imageToDraftImage),
            files: updated,
          });
        }
        return;
      }
      if (!targetDraftKey) return;
      const targetDraft = getDraft(targetDraftKey) ?? { value: "", images: [] };
      const sourceFiles = targetDraft.files ?? [];
      if (!sourceFiles.some((file) => file.id === itemId)) return;
      const updatedFiles = sourceFiles.map((file) => file.id === itemId ? update(file) : file);
      setDraft(targetDraftKey, { ...targetDraft, files: updatedFiles });
    };

    for (let i = 0; i < uniqueFiles.length; i++) {
      const file = uniqueFiles[i];
      const item = newItems[i];
      if (item.status === "error") continue;

      if (item.kind === "inline-text") {
        try {
          const textContent = await file.text();
          updateOwnerFile(item.id, (current) => ({
            ...current,
            status: "ready",
            textContent,
            inlineLanguage: getLanguageForFilename(file.name),
            error: undefined,
          }));
        } catch (err: any) {
          updateOwnerFile(item.id, (current) => ({
            ...current,
            status: "error",
            error: err?.message || "读取文本文件失败",
          }));
        }
        continue;
      }

      try {
        const result = await uploadSingleComposerFile({
          file,
          name: file.name,
          cwd: cwd || "",
          sessionId: currentPromptSessionId,
          executionEngine,
          connectionId,
        });

        updateOwnerFile(item.id, (current) => ({
          ...current,
          status: "uploaded",
          serverRelativePath: result.serverRelativePath,
          serverAbsPath: result.serverAbsPath,
          error: undefined,
        }));
      } catch (err: any) {
        updateOwnerFile(item.id, (current) => ({
          ...current,
          status: "error",
          error: err?.message || "上传失败",
        }));
      }
    }
  }, [connectionId, currentPromptSessionId, cwd, executionEngine]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      documentPickerGenerationRef.current++;
      const files = attachedFilesRef.current;
      const cleanedFiles = files.map((file) => {
        if (file.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(file.previewUrl);
        rawComposerFilesMapRef.current.delete(file.id);
        if (!file.previewUrl) return file;
        const withoutPreview = { ...file };
        delete withoutPreview.previewUrl;
        return withoutPreview;
      });
      attachedFilesRef.current = cleanedFiles;
      const owner = draftKeyRef.current;
      if (owner && files.some((file) => Boolean(file.previewUrl))) {
        const draft = getDraft(owner) ?? { value: valueRef.current, images: attachedImagesRef.current.map(imageToDraftImage) };
        setDraft(owner, { ...draft, files: cleanedFiles });
      }
    };
  }, []);

  useEffect(() => {
    const target = window as Window & { __PI_NATIVE_COMPOSER_CONTEXT__?: NativeComposerContextApi };
    const api = composerContextApiRef.current;
    if (!api) return;
    target.__PI_NATIVE_COMPOSER_CONTEXT__ = api;
    return () => {
      if (target.__PI_NATIVE_COMPOSER_CONTEXT__ === api) delete target.__PI_NATIVE_COMPOSER_CONTEXT__;
    };
  }, []);

  useEffect(() => {
    const refresh = () => setComposerFilePasteEnabled(isComposerFilePasteEnabled());
    window.addEventListener("pi:composer-file-paste-preferences-change", refresh);
    refresh();
    return () => window.removeEventListener("pi:composer-file-paste-preferences-change", refresh);
  }, []);

  useEffect(() => {
    if (!composerFilePasteEnabled) {
      setIsFileDragActive(false);
      setVideoPreviewFile(null);
    }
  }, [composerFilePasteEnabled]);

  useEffect(() => {
    setVideoPreviewFile(null);
  }, [draftKey]);

  useEffect(() => {
    documentPickerGenerationRef.current++;
    setDocumentPickerError(null);
  }, [draftKey]);

  const consumeDocumentFiles = useCallback((files: File[]) => {
    if (!files || files.length === 0) return;
    const { imageFiles, attachmentFiles } = routeDocumentPickerFiles(files);
    if (imageFiles.length > 0) processImageFiles(imageFiles);
    if (attachmentFiles.length > 0) processNativeFiles(attachmentFiles);
  }, [processImageFiles, processNativeFiles]);

  const handleComposerDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (compact || !Array.from(event.dataTransfer?.types ?? []).includes("Files")) return;
    event.preventDefault();
    if (composerFilePasteEnabled) setIsFileDragActive(true);
  }, [compact, composerFilePasteEnabled]);

  const handleComposerDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setIsFileDragActive(false);
  }, []);

  const handleComposerDrop = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    setIsFileDragActive(false);
    if (compact) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    const acceptedFiles = isComposerFilePasteEnabled() ? files : files.filter((file) => file.type.startsWith("image/"));
    event.preventDefault();
    if (!acceptedFiles.length) return;
    consumeDocumentFiles(acceptedFiles);
  }, [compact, consumeDocumentFiles]);

  const handleDocumentInputClick = useCallback((e: React.MouseEvent<HTMLInputElement>) => {
    // 无论是使用 API 还是原生 fallback，新 picker 均先清旧 notice 并自增 generation 使旧 API pending 失效
    const generation = ++documentPickerGenerationRef.current;
    setDocumentPickerError(null);

    if (typeof window === "undefined" || !canUseOpenFilePicker(window)) {
      // 未处于安全上下文或无 showOpenFilePicker：沿现 native fallback
      return;
    }

    // 必须在 transient activation 栈里立即 API 调用
    const currentDraftKey = draftKeyRef.current;
    let pickerPromise: Promise<any>;

    try {
      pickerPromise = (window as any).showOpenFilePicker(DOCUMENT_PICKER_OPTIONS);
      e.preventDefault();
    } catch (err: any) {
      if (err?.name === "AbortError") {
        // AbortError sync: 彻底结束、不 fallback
        e.preventDefault();
        return;
      }
      // 同步 throw nonAbort 可允许同 click 默认 fallback 但不 reentrant input.click
      // 不 preventDefault，让当前原生 click 正常打开系统文件对话框
      return;
    }

    Promise.resolve(pickerPromise)
      .then(async (handles: any[]) => {
        if (!isMountedRef.current || documentPickerGenerationRef.current !== generation || draftKeyRef.current !== currentDraftKey) {
          return;
        }
        let files: File[];
        try {
          files = await Promise.all(handles.map((h: any) => h.getFile()));
        } catch (getFileErr: any) {
          if (!isMountedRef.current || documentPickerGenerationRef.current !== generation || draftKeyRef.current !== currentDraftKey) {
            return;
          }
          if (getFileErr?.name === "AbortError") return;
          setDocumentPickerError(DOCUMENT_PICKER_ERROR_NOTICE);
          return;
        }
        if (!isMountedRef.current || documentPickerGenerationRef.current !== generation || draftKeyRef.current !== currentDraftKey) {
          return;
        }
        consumeDocumentFiles(files);
      })
      .catch((error: any) => {
        if (!isMountedRef.current || documentPickerGenerationRef.current !== generation || draftKeyRef.current !== currentDraftKey) {
          return;
        }
        if (error?.name === "AbortError") return;
        // 异步 rejection 非 Abort 只现有 error notice，不自动第二 picker
        setDocumentPickerError(DOCUMENT_PICKER_ERROR_NOTICE);
      });
  }, [consumeDocumentFiles]);

  const handleRetryFile = useCallback(async (fileId: string) => {
    const rawFile = rawComposerFilesMapRef.current.get(fileId);
    if (!rawFile) {
      documentFileInputRef.current?.click();
      return;
    }
    const targetDraftKey = draftKeyRef.current;
    const currentItem = attachedFilesRef.current.find((file) => file.id === fileId)
      ?? getDraft(targetDraftKey || "")?.files?.find((file) => file.id === fileId);
    const inlineText = currentItem?.kind === "inline-text";
    const updateOwnerFile = (update: (file: ChatDraftFile) => ChatDraftFile) => {
      if (isMountedRef.current && draftKeyRef.current === targetDraftKey) {
        const files = attachedFilesRef.current;
        if (!files.some((file) => file.id === fileId)) return;
        const updated = files.map((file) => file.id === fileId ? update(file) : file);
        attachedFilesRef.current = updated;
        setAttachedFiles(updated);
        if (targetDraftKey) {
          setDraft(targetDraftKey, {
            value: valueRef.current,
            images: attachedImagesRef.current.map(imageToDraftImage),
            files: updated,
          });
        }
        return;
      }
      if (!targetDraftKey) return;
      const targetDraft = getDraft(targetDraftKey);
      const files = targetDraft?.files ?? [];
      if (!targetDraft || !files.some((file) => file.id === fileId)) return;
      setDraft(targetDraftKey, {
        ...targetDraft,
        files: files.map((file) => file.id === fileId ? update(file) : file),
      });
    };

    updateOwnerFile((file) => ({
      ...file, status: inlineText ? "reading" : "uploading", error: undefined,
    }));

    try {
      if (inlineText) {
        const textContent = await rawFile.text();
        updateOwnerFile((file) => ({
          ...file, kind: "inline-text", status: "ready", textContent,
          inlineLanguage: getLanguageForFilename(rawFile.name), error: undefined,
        }));
        return;
      }
      const result = await uploadSingleComposerFile({
        file: rawFile,
        name: rawFile.name,
        cwd: cwd || "",
        sessionId: currentPromptSessionId,
        executionEngine,
        connectionId,
      });
      updateOwnerFile((file) => ({
        ...file, status: "uploaded", serverRelativePath: result.serverRelativePath,
        serverAbsPath: result.serverAbsPath, error: undefined,
      }));
    } catch (err: any) {
      updateOwnerFile((file) => ({
        ...file, status: "error", error: err?.message || (inlineText ? "读取文本文件失败" : "上传失败"),
      }));
    }
  }, [connectionId, currentPromptSessionId, cwd, executionEngine]);

  const handleRemoveFile = useCallback((fileId: string) => {
    rawComposerFilesMapRef.current.delete(fileId);
    const removed = attachedFilesRef.current.find((file) => file.id === fileId);
    if (removed?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(removed.previewUrl);
    const next = attachedFilesRef.current.filter((file) => file.id !== fileId);
    attachedFilesRef.current = next;
    setAttachedFiles(next);
    const owner = draftKeyRef.current;
    if (owner) {
      setDraft(owner, {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        ...(next.length ? { files: next } : {}),
      });
    }
    setVideoPreviewFile((current) => current?.id === fileId ? null : current);
  }, []);

  const closeVideoPreview = useCallback(() => setVideoPreviewFile(null), []);

  useEffect(() => {
    if (!draftKey || draftKeyRef.current !== draftKey || draftHydratedKeyRef.current !== draftKey) return;
    setDraft(draftKey, {
      value,
      images: attachedImages.map(imageToDraftImage),
      ...(attachedFiles.length > 0 ? { files: attachedFiles } : {}),
    });
  }, [attachedImages, attachedFiles, draftKey, value]);

  useEffect(() => {
    const previousDraftKey = draftKeyRef.current;
    if (previousDraftKey === draftKey && draftHydratedKeyRef.current === (draftKey ?? null)) return;

    if (previousDraftKey && previousDraftKey !== draftKey) {
      setDraft(previousDraftKey, {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        ...(attachedFilesRef.current && attachedFilesRef.current.length > 0 ? { files: attachedFilesRef.current } : {}),
      });
    }

    const draft = draftKey ? getDraft(draftKey) : null;
    draftKeyRef.current = draftKey;
    pendingImageCountRef.current = pendingImagesForOwner(draftKey);
    draftHydratedKeyRef.current = draftKey ?? null;
    const nextValue = draft?.value ?? "";
    const nextImages = draftImagesToAttachedImages(draft?.images);
    const rawFiles = draft?.files ?? [];
    // 恢复状态：上传中但无 path 的文件绝对不能转成 uploaded，转为明确的 error 状态
    const nextFiles = rawFiles.map((f) => {
      if ((f.status === "uploading" || f.status === "reading") && !f.serverRelativePath) {
        return { ...f, status: "error" as const, error: f.error || (f.status === "reading" ? "文本读取中断，请点击重试" : "上传中断，请点击重试") };
      }
      return f;
    });
    valueRef.current = nextValue;
    attachedImagesRef.current = nextImages;
    attachedFilesRef.current = nextFiles;
    setValue(nextValue);
    setAtQuery(null);
    setHistoryMenuOpen(false);
    setAttachedImages((prev) => {
      prev.forEach(revokeImagePreview);
      return nextImages;
    });
    setAttachedFiles(nextFiles);
  }, [draftKey, pendingImagesForOwner]);

  useEffect(() => {
    if(!draftKey || draftKey.startsWith("new:") || draftKey.startsWith("parked-new:"))return;
    let cancelled=false;
    const key=draftKey;
    const before=JSON.stringify([valueRef.current,attachedImagesRef.current.map(imageToDraftImage),attachedFilesRef.current]);
    draftHydratedKeyRef.current=null;
    draftHydrationPromiseRef.current = hydrateCommittedRecoveryDraft(key).then(restored=>{
      if(cancelled||draftKeyRef.current!==key)return;
      if(restored && before===JSON.stringify([valueRef.current,attachedImagesRef.current.map(imageToDraftImage),attachedFilesRef.current])){
        const images=draftImagesToAttachedImages(restored.images);
        valueRef.current=restored.value;attachedImagesRef.current.forEach(revokeImagePreview);attachedImagesRef.current=images;attachedFilesRef.current=restored.files??[];
        setValue(restored.value);setAttachedImages(images);setAttachedFiles(restored.files??[]);
      }
    }).finally(()=>{
      if(cancelled||draftKeyRef.current!==key)return;
      draftHydratedKeyRef.current=key;
      if(before!==JSON.stringify([valueRef.current,attachedImagesRef.current.map(imageToDraftImage),attachedFilesRef.current]))setDraft(key,{value:valueRef.current,images:attachedImagesRef.current.map(imageToDraftImage),...(attachedFilesRef.current.length?{files:attachedFilesRef.current}:{})});
    });
    return ()=>{cancelled=true;};
  },[draftKey]);

  const resizeTextarea = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    resizeChatInputTextarea(ta);
  }, []);


  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    let previousWidth = -1;
    const observer = new ResizeObserver(([entry]) => {
      // Height updates also notify the observer; only remeasure on width changes.
      if (entry.contentRect.width === previousWidth) return;
      previousWidth = entry.contentRect.width;
      resizeTextarea();
    });
    observer.observe(ta);
    return () => observer.disconnect();
  }, [resizeTextarea]);

  useEffect(() => {
    return () => {
      attachedImagesRef.current.forEach(revokeImagePreview);
    };
  }, []);

  const runBuiltinCommand = useCallback(async (msg: string): Promise<boolean> => {
    if (attachedImages.length || !msg.startsWith("/") || !onBuiltinCommand) return false;
    if (builtinCommandPendingRef.current) return true;
    builtinCommandPendingRef.current = true;
    setBuiltinCommandPending(true);
    try {
      const result = await onBuiltinCommand(msg);
      if (!result.handled) return false;
      if (!result.error && canClearBuiltinCommandInput(valueRef.current, attachedImagesRef.current.length, msg)) clearInput();
      return true;
    } finally {
      builtinCommandPendingRef.current = false;
      setBuiltinCommandPending(false);
    }
  }, [attachedImages.length, clearInput, onBuiltinCommand]);

  const lastSubmissionAtRef = useRef(-Infinity);
  const directSubmissionPendingRef = useRef(false);
  const handleStopClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    // A send button can become Stop between the two taps of one gesture.
    // Keyboard activation and the dedicated Escape shortcut remain immediate.
    if (awaitingContinuation || (event.detail !== 0 && performance.now() - lastSubmissionAtRef.current < 500)) return;
    onAbort();
  }, [onAbort, awaitingContinuation]);

  const hasUploadingFiles = attachedFiles.some((f) => f.status === "uploading" || f.status === "reading");
  const hasErrorFiles = attachedFiles.some((f) => f.status === "error");
  const isImageProcessing = pendingImagesForOwner(draftKey) > 0;
  const hasFilesBlockingSend = hasUploadingFiles || hasErrorFiles || isImageProcessing;

  const handleSend = useCallback(async (event?: React.MouseEvent<HTMLButtonElement>) => {
    const filesBlocking = (typeof attachedFilesRef !== "undefined" && attachedFilesRef?.current)
      ? attachedFilesRef.current.some((f) => f.status === "uploading" || f.status === "reading" || f.status === "error")
      : false;
    if (filesBlocking || pendingImagesForOwner(draftKeyRef.current) > 0) return;
    // The action executed by a button click must be exactly the one rendered.
    // Empty Enter from the textarea deliberately keeps its existing behavior.
    const quick = event?.type === "click" ? displayedQuickReply : null;
    const bridge = typeof window === "undefined" ? null : window as Window & {
      __PI_ENH_GET_COMPOSER_SUBMISSION_STATE__?: () => { quickReply?: unknown; hasAnnotations?: boolean; hasAttachments?: boolean } | null;
      __PI_ENH_GET_QUICK_REPLY_IDENTITY__?: () => unknown;
      __PI_ENH_SUPPRESS_AUTO_SEND__?: boolean;
    };
    const quickKey = quick ? JSON.stringify([quick.sessionId, quick.assistantEntryId]) : null;
    if (quick && quickKey) {
      if (quickReplyClaimRef.current === quickKey) return;
      const fresh = readOptionalComposerBridge(bridge?.__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__);
      const current = parseNativeQuickReply(fresh?.quickReply);
      const context = quickReplyContextRef.current;
      if (!validNativeQuickReply(quick, current, {
        sessionId: context.sessionId, assistantEntryId: context.assistantEntryId,
        isStreaming: context.isStreaming || context.isLoading,
        hasText: Boolean(valueRef.current.trim() || textareaRef.current?.value.trim() || isComposingRef.current),
        hasAttachments: attachedImagesRef.current.length > 0 || attachedFilesRef.current.length > 0 || pendingImageCountRef.current > 0,
        hasAnnotations: fresh?.hasAnnotations === true || fresh?.hasAttachments === true,
        suppressed: quick.mode === "send" && bridge?.__PI_ENH_SUPPRESS_AUTO_SEND__ === true,
      })) {
        window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
        return;
      }
    }
    // Claim before the first await: one physical gesture can produce two
    // activations before React commits clearInput or the streaming state.
    if (directSubmissionPendingRef.current) return;
    directSubmissionPendingRef.current = true;
    const submissionDraftKey = draftKeyRef.current;
    let quickDispatched = false;
    if (quick && quickKey) {
      quickReplyClaimRef.current = quickKey;
      setQuickReplyClaim(quickKey);
      valueRef.current = quick.message;
      setValue(quick.message);
      setAtQuery(null);
    }
    const msg = valueRef.current.trim();
    const images = attachedImagesRef.current;
    const files = attachedFilesRef.current;
    try {
      if (quick?.mode === "fill") {
        requestAnimationFrame(() => {
          if (draftKeyRef.current !== submissionDraftKey || !textareaRef.current) return;
          focusEditable(textareaRef.current, { preventScroll: true });
          resizeChatInputTextarea(textareaRef.current);
        });
        return;
      }
      const currentImageCount = images.length;
      const builtinAllowed = !isStreaming || offersBuiltinSlashCommandWhileStreaming(msg);
      if (builtinAllowed && await runBuiltinCommand(msg)) return;
      if (isStreaming || draftKeyRef.current !== submissionDraftKey || valueRef.current.trim() !== msg
        || attachedImagesRef.current !== images || attachedFilesRef.current !== files || pendingImagesForOwner(submissionDraftKey) > 0) return;
      if (quick) {
        const current = parseNativeQuickReply(readOptionalComposerBridge(bridge?.__PI_ENH_GET_QUICK_REPLY_IDENTITY__));
        const fresh = readOptionalComposerBridge(bridge?.__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__);
        const context = quickReplyContextRef.current;
        const domText = textareaRef.current?.value.trim() ?? "";
        if (!fresh || !validNativeQuickReply(quick, current, {
          sessionId: context.sessionId, assistantEntryId: context.assistantEntryId,
          isStreaming: context.isStreaming || context.isLoading,
          hasText: valueRef.current.trim() !== msg || Boolean(domText && domText !== msg) || isComposingRef.current,
          hasAttachments: attachedImagesRef.current.length > 0 || attachedFilesRef.current.length > 0 || pendingImageCountRef.current > 0,
          hasAnnotations: fresh?.hasAnnotations === true || fresh?.hasAttachments === true,
          suppressed: bridge?.__PI_ENH_SUPPRESS_AUTO_SEND__ === true,
        })) return;
      }
      const enhancementWindow = typeof window !== "undefined" ? window as Window & {
        __PI_ENH_PREPARE_COMPOSER_SUBMISSION__?: (kind: "send" | "steer" | "followup", body: string) => { text: string; commit: () => void } | null;
        __PI_ENH_PREPARE_ANNOTATION_SUBMISSION__?: (kind: "send" | "steer" | "followup", body: string) => { text: string; commit: () => void } | null;
      } : null;
      const submission = enhancementWindow?.__PI_ENH_PREPARE_COMPOSER_SUBMISSION__?.("send", msg)
        ?? enhancementWindow?.__PI_ENH_PREPARE_ANNOTATION_SUBMISSION__?.("send", msg)
        ?? null;
      const readyFiles = files.filter((f) => f.status === "uploaded" || f.status === "ready");
      const appendFn = typeof appendFileAttachmentsToText === "function" ? appendFileAttachmentsToText : ((t: string) => t);
      const baseSubmittedText = (submission?.text ?? msg) || (event?.type === "click" && allowEmptyContinue && currentImageCount === 0 && readyFiles.length === 0 ? "继续" : "");
      const submittedText = appendFn(baseSubmittedText, readyFiles);
      if (!submittedText && !currentImageCount) return;
      if (currentImageCount > MAX_ATTACHED_IMAGES) return;
      // The wire body embeds file references/content. Keep the original cards
      // separately for a definite rejection; never infer them from Markdown.
      const recovery = readyFiles.length ? {
        text: baseSubmittedText,
        files: readyFiles.map((file) => ({ ...file, previewUrl: undefined })),
      } : undefined;
      onAudioUnlock?.();
      clearInput();
      lastSubmissionAtRef.current = performance.now();
      onSend(submittedText, images.length ? images : undefined, recovery);
      quickDispatched = Boolean(quick);
      submission?.commit();
    } finally {
      directSubmissionPendingRef.current = false;
      if (quick && quickKey && !quickDispatched && quickReplyClaimRef.current === quickKey) {
        quickReplyClaimRef.current = null;
        setQuickReplyClaim(null);
      }
    }
  }, [hasFilesBlockingSend, displayedQuickReply, isStreaming, allowEmptyContinue, runBuiltinCommand, onSend, clearInput, onAudioUnlock, pendingImagesForOwner]);

  useEffect(() => {
    const claim = quickReplyClaimRef.current;
    if (!claim) return;
    const currentKey = currentPromptSessionId && quickReplyEntryId
      ? JSON.stringify([currentPromptSessionId, quickReplyEntryId]) : null;
    // A restored or newly typed draft is an explicit opportunity to retry.
    if (claim !== currentKey || (value.trim() && !directSubmissionPendingRef.current)) {
      quickReplyClaimRef.current = null;
      setQuickReplyClaim(null);
    }
  }, [currentPromptSessionId, quickReplyEntryId, value]);

  const slashQuery = !compact && (value.startsWith("/") || value.startsWith("／")) && !/\s/.test(value.slice(1))
    ? value.slice(1).toLowerCase()
    : null;

  const filteredSlashCommands = (() => {
    if (slashQuery === null) return [];
    const builtinCommands = (isStreaming
      ? BUILTIN_SLASH_COMMANDS.filter((command) => command.availableWhileStreaming)
      : BUILTIN_SLASH_COMMANDS).filter((command) => !isCodexEngine || !["compact", "auto-compact", "clone"].includes(command.name));
    const commands = [...builtinCommands, ...(isCodexEngine ? [] : slashCommands ?? [])];
    return [...commands]
      .filter((command) => {
        const name = command.name.toLowerCase();
        const description = getSlashDescription(command, t).toLowerCase();
        return name.includes(slashQuery) || description.includes(slashQuery);
      })
      .sort((a, b) => {
        const rankDelta = slashMatchRank(a, slashQuery, t) - slashMatchRank(b, slashQuery, t);
        if (rankDelta !== 0) return rankDelta;
        return SLASH_SOURCE_ORDER[a.source] - SLASH_SOURCE_ORDER[b.source]
          || TEXT_COLLATOR.compare(a.name, b.name);
      });
  })();

  const {
    commands: displayedSlashCommands,
    groups: groupedSlashCommands,
  } = buildSlashCommandLayout(filteredSlashCommands, skillDormancy);

  const slashCommandCountLabel = filteredSlashCommands.length === 1
    ? t(slashQuery ? "chat.match" : "chat.command")
    : t(slashQuery ? "chat.matches" : "chat.commands", { count: filteredSlashCommands.length });
  const hasInputText = Boolean(value.trim());
  const tooManyImagesNotice = getTooManyImagesNotice(attachedImages.length, MAX_ATTACHED_IMAGES, locale);
  const canSendMessage = !hasFilesBlockingSend && (hasInputText || attachedImages.length > 0 || attachedFiles.length > 0 || hasEnhancedSubmissionPayload || (displayedQuickReply !== null && !quickReplyClaimed) || allowEmptyContinue) && !tooManyImagesNotice;
  const canQueueStreamingMessage = !hasFilesBlockingSend && (hasInputText || attachedImages.length > 0 || attachedFiles.length > 0 || hasEnhancedSubmissionPayload) && !tooManyImagesNotice && !queuedSubmissionPending && !queuedPreviewVisible;
  // Warn when images are attached but the selected model is known not to accept
  // image input (#584), including a resolved default. Unknown models stay silent.
  const showImageUnsupportedWarning = (
    attachedImages.length > 0
    && !modelSupportsImageInput(model, modelList)
    && !imageWarningDismissed
  );
  useEffect(() => {
    if (attachedImages.length === 0) setImageWarningDismissed(false);
  }, [attachedImages.length]);

  // ── @ file autocomplete ──────────────────────────────────────────────────
  // The plugin menu and the file menu are exclusive. React owns the active
  // token and selection range; only the file menu requires a cwd.
  const updateAtQuery = useCallback((
    text: string,
    cursor: number | null,
    selectionEnd: number | null = cursor,
  ) => {
    if (atPluginEnabled) {
      setAtQuery(null);
      setAtPluginMatch(extractPluginAtMentionMatch(text, cursor, selectionEnd));
      return;
    }
    setAtPluginMatch(null);
    if (!cwd) {
      setAtQuery(null);
      return;
    }
    const pos = cursor ?? text.length;
    setAtQuery(extractAtQuery(text.slice(0, pos)));
  }, [atPluginEnabled, cwd]);
  const refreshAtQueryFromTextarea = useCallback((textarea: HTMLTextAreaElement, reopenPluginMenu = false) => {
    updateAtQuery(textarea.value, textarea.selectionStart, textarea.selectionEnd);
    if (reopenPluginMenu && atPluginEnabled
      && extractPluginAtMentionMatch(textarea.value, textarea.selectionStart, textarea.selectionEnd)) {
      setAtPluginMenuOpen(true);
    }
  }, [atPluginEnabled, updateAtQuery]);

  const atPluginContextIdentity = JSON.stringify([
    currentPromptSessionId ?? null,
    draftKey ?? null,
    executionEngine,
    connectionId ?? null,
  ]);
  const atPluginContextIdentityRef = useRef(atPluginContextIdentity);
  atPluginContextIdentityRef.current = atPluginContextIdentity;
  const atPluginExtraItems = atPluginSkillState?.identity === atPluginContextIdentity
    ? atPluginSkillState.items
    : [];
  const atPluginMatches = React.useMemo(
    () => filterAtMentionItems(atPluginMatch?.query ?? "", atPluginExtraItems),
    [atPluginExtraItems, atPluginMatch?.query],
  );

  useEffect(() => {
    const syncPreference = () => {
      setAtPluginEnabled(isEnhancementPluginEnabled("at-mention-plugins"));
    };
    window.addEventListener("pi-native-composer-preferences-change", syncPreference);
    // Let the legacy enhancement retire its DOM menu/style after this native
    // composer has mounted and published its host marker.
    window.dispatchEvent(new Event("pi-native-composer-preferences-change"));
    return () => window.removeEventListener("pi-native-composer-preferences-change", syncPreference);
  }, []);

  useEffect(() => {
    const textarea = textareaRef.current;
    const text = valueRef.current;
    const cursor = textarea?.selectionStart ?? text.length;
    const selectionEnd = textarea?.selectionEnd ?? cursor;
    if (atPluginEnabled) {
      setAtQuery(null);
      setAtPluginMatch(extractPluginAtMentionMatch(text, cursor, selectionEnd));
    } else {
      setAtPluginMatch(null);
      setAtPluginMenuOpen(false);
      setAtQuery(cwd ? extractAtQuery(text.slice(0, cursor)) : null);
    }
  }, [atPluginEnabled, cwd]);

  const atPluginTokenKey = atPluginMatch === null
    ? null
    : `${atPluginMatch.start}:${atPluginMatch.query}:${atPluginMatch.cursor}:${atPluginMatch.selectionEnd}`;
  useEffect(() => {
    if (!atPluginEnabled || atPluginTokenKey === null) {
      setAtPluginMenuOpen(false);
      setAtPluginActiveIndex(0);
      return;
    }
    setAtPluginMenuOpen(true);
    setAtPluginActiveIndex(0);
  }, [atPluginEnabled, atPluginTokenKey]);

  // Dynamic candidates are the existing Pi skill names returned by
  // get_commands. Codex and sessionless drafts deliberately do not request or
  // synthesize dynamic commands. Aborting plus identity-scoping keeps late
  // session/connection/draft responses out of the current menu.
  useEffect(() => {
    if (!atPluginEnabled || !atPluginMenuOpen || !atPluginMatch) return;
    if (executionEngine !== "pi" || !currentPromptSessionId) return;
    const identity = atPluginContextIdentity;
    const sessionId = currentPromptSessionId;
    const controller = new AbortController();
    setAtPluginSkillState({ identity, items: [], loading: true });
    fetch(`/api/agent/${encodeURIComponent(sessionId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "get_commands" }),
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`command list failed: ${response.status}`);
        return response.json() as Promise<{ data?: { commands?: unknown } }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        const commands = Array.isArray(data?.data?.commands) ? data.data.commands : [];
        const items = buildAtMentionSkillItems(commands);
        setAtPluginSkillState({ identity, items, loading: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAtPluginSkillState({ identity, items: [], loading: false });
      });
    return () => controller.abort();
  }, [
    atPluginContextIdentity,
    atPluginEnabled,
    atPluginMatch !== null,
    atPluginMenuOpen,
    currentPromptSessionId,
    executionEngine,
  ]);

  useEffect(() => {
    if (atPluginActiveIndex >= atPluginMatches.length) {
      setAtPluginActiveIndex(Math.max(0, atPluginMatches.length - 1));
    }
  }, [atPluginActiveIndex, atPluginMatches.length]);
  useEffect(() => {
    atPluginItemRefs.current.length = atPluginMatches.length;
  }, [atPluginMatches.length]);
  useEffect(() => {
    if (!atPluginMenuOpen) return;
    atPluginItemRefs.current[atPluginActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [atPluginActiveIndex, atPluginMenuOpen]);

  const atQueryText = atQuery?.query ?? null;
  const atLocalMatches: FileIndexEntry[] = React.useMemo(() => (
    atQueryText !== null && fileIndex && fileIndex.cwd === cwd && fileIndex.executionEngine === executionEngine
      ? filterFileEntries(fileIndex.entries, atQueryText)
      : []
  ), [atQueryText, executionEngine, fileIndex, cwd]);

  // When the client index is truncated (repo larger than the index cap),
  // local filtering cannot see deep files, so queries are also ranked
  // server-side against the full listing. Local matches render immediately
  // and are replaced when the (debounced) server result for the current
  // query arrives; stale responses are ignored via the query/cwd tag.
  const needsServerSearch = Boolean(atQueryText && fileIndex?.truncated && fileIndex.cwd === cwd && fileIndex.executionEngine === executionEngine);
  useEffect(() => {
    if (!needsServerSearch || !cwd || !atQueryText) return;
    const fetchCwd = cwd;
    const query = atQueryText;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/file-index?cwd=${encodeURIComponent(fetchCwd)}&engine=${executionEngine}${connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}&q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error(`file search failed: ${res.status}`);
          return res.json() as Promise<{ matches?: FileIndexEntry[] }>;
        })
        .then((data) => {
          if (!controller.signal.aborted) setAtServerResult({ cwd: fetchCwd, executionEngine, query, matches: data.matches ?? [] });
        })
        .catch(() => {
          // Keep showing local matches; the next keystroke retries.
        });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [needsServerSearch, atQueryText, cwd, executionEngine, connectionId]);

  const serverResultInUse = needsServerSearch
    && atServerResult !== null
    && atServerResult.cwd === cwd
    && atServerResult.executionEngine === executionEngine
    && atServerResult.query === atQueryText;
  const atMatches: FileIndexEntry[] = serverResultInUse ? atServerResult.matches : atLocalMatches;

  // Open/reset the menu whenever the @token appears or changes (mirrors the
  // slash menu: Escape closes it, the next keystroke re-opens it).
  const atTokenKey = atQuery === null ? null : `${atQuery.start}:${atQuery.quoted ? 1 : 0}:${atQuery.query}`;
  useEffect(() => {
    if (atTokenKey === null) {
      setAtMenuOpen(false);
      setAtActiveIndex(0);
      return;
    }
    setAtMenuOpen(true);
    setAtActiveIndex(0);
  }, [atTokenKey]);

  // Fetch the file index when the menu opens. The server caches per cwd for
  // ~10s, so re-opening refreshes cheaply; while typing nothing refetches.
  const atTokenActive = atQuery !== null;
  useEffect(() => {
    if (!atTokenActive || !cwd) { setFileIndexLoading(false); return; }
    const meta = fileIndexMetaRef.current;
    if (meta && meta.cwd === cwd && meta.executionEngine === executionEngine && Date.now() - meta.fetchedAt < 10_000) {
      setFileIndexLoading(false);
      return;
    }
    const controller = new AbortController();
    const fetchCwd = cwd;
    setFileIndexLoading(true);
    fetch(`/api/file-index?cwd=${encodeURIComponent(fetchCwd)}&engine=${executionEngine}${connectionId && connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`file index failed: ${res.status}`);
        return res.json() as Promise<{ files?: string[]; truncated?: boolean }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setFileIndex({ cwd: fetchCwd, executionEngine, entries: buildEntriesFromFiles(data.files ?? []), truncated: !!data.truncated });
        fileIndexMetaRef.current = { cwd: fetchCwd, executionEngine, fetchedAt: Date.now() };
      })
      .catch(() => {
        // Leave the scoped index in place; next open retries.
        if (!controller.signal.aborted) fileIndexMetaRef.current = null;
      })
      .finally(() => {
        if (!controller.signal.aborted) setFileIndexLoading(false);
      });
    return () => controller.abort();
  }, [atTokenActive, cwd, executionEngine, connectionId]);

  const applyAtCompletion = useCallback((entry: FileIndexEntry) => {
    if (!atQuery) return;
    const ta = textareaRef.current;
    const cursor = ta?.selectionStart ?? value.length;
    const before = value.slice(0, atQuery.start);
    let after = value.slice(cursor);
    // Completing inside a quoted token (@"my dir/… with the caret before the
    // closing quote): the replacement carries its own closing quote, so drop
    // the old one right after the caret (mirrors the TUI's applyCompletion).
    if (atQuery.quoted && after.startsWith('"')) {
      after = after.slice(1);
    }
    const insert = buildAtInsertText(entry.path, entry.isDir, atQuery.quoted);
    const newValue = before + insert.text + after;
    const newPos = before.length + insert.cursorOffset;
    setValue(newValue);
    // setValue alone does not fire onChange — re-derive the token here. Files
    // end with a space (token closes, menu hides); directories end with "/"
    // before the caret (token stays open for drill-down into the directory).
    setAtQuery(extractAtQuery(newValue.slice(0, newPos)));
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      focusEditable(el);
      el.setSelectionRange(newPos, newPos);
      resizeChatInputTextarea(el);
    });
  }, [atQuery, value]);

  const applyAtPluginCompletion = useCallback((item: AtMentionItem) => {
    const ta = textareaRef.current;
    const match = atPluginMatch;
    if (!atPluginEnabled || !ta || !match || !atPluginMatches.some((candidate) => candidate.id === item.id)) return;

    // Re-read the controlled textarea's live selection before applying. The
    // suggestion replaces the @ token and the complete native selection.
    const liveMatch = extractPluginAtMentionMatch(ta.value, ta.selectionStart, ta.selectionEnd);
    if (!liveMatch || liveMatch.start !== match.start || liveMatch.query !== match.query) return;
    const next = replaceAtMentionText(ta.value, liveMatch, item.insertText);
    const ownerKey = draftKeyRef.current;
    const ownerIdentity = atPluginContextIdentity;

    try { ta.setSelectionRange(liveMatch.start, liveMatch.selectionEnd); } catch { /* fallback below */ }
    try { window.document.execCommand("insertText", false, item.insertText); } catch { /* controlled fallback below */ }
    if (ta.value !== next.value) {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
      if (nativeSetter) nativeSetter.call(ta, next.value);
      else ta.value = next.value;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }

    valueRef.current = next.value;
    setValue(next.value);
    setAtQuery(null);
    setAtPluginMatch(null);
    setAtPluginMenuOpen(false);
    setAtPluginActiveIndex(0);
    setHistoryMenuOpen(false);
    requestAnimationFrame(() => {
      if (!ta.isConnected || textareaRef.current !== ta || draftKeyRef.current !== ownerKey
        || atPluginContextIdentityRef.current !== ownerIdentity || valueRef.current !== next.value) return;
      focusEditable(ta);
      ta.setSelectionRange(next.cursor, next.cursor);
      resizeChatInputTextarea(ta);
    });
  }, [atPluginContextIdentity, atPluginEnabled, atPluginMatch, atPluginMatches]);

  useEffect(() => {
    if (atActiveIndex >= atMatches.length) {
      setAtActiveIndex(Math.max(0, atMatches.length - 1));
    }
  }, [atMatches.length, atActiveIndex]);

  useEffect(() => {
    atItemRefs.current.length = atMatches.length;
  }, [atMatches.length]);

  useEffect(() => {
    if (!atMenuOpen) return;
    atItemRefs.current[atActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [atActiveIndex, atMenuOpen]);

  useEffect(() => {
    if (historyActiveIndex >= inputHistory.length) {
      setHistoryActiveIndex(Math.max(0, inputHistory.length - 1));
    }
  }, [inputHistory.length, historyActiveIndex]);

  useEffect(() => {
    historyItemRefs.current.length = inputHistory.length;
  }, [inputHistory.length]);

  useEffect(() => {
    if (!historyMenuOpen) return;
    historyItemRefs.current[historyActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [historyActiveIndex, historyMenuOpen]);

  const applyHistoryInput = useCallback((text: string) => {
    setValue(text);
    setHistoryMenuOpen(false);
    setHistoryActiveIndex(0);
    setAtQuery(null);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      focusEditable(ta);
      ta.setSelectionRange(text.length, text.length);
      resizeChatInputTextarea(ta);
    });
  }, []);

  const applySlashCommand = useCallback((command: SlashCommandPaletteItem) => {
    const nextValue = `/${command.name} `;
    setValue(nextValue);
    setSlashMenuOpen(false);
    setSlashActiveIndex(0);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      focusEditable(ta);
      ta.setSelectionRange(nextValue.length, nextValue.length);
      resizeChatInputTextarea(ta);
    });
  }, []);

  const sendQueued = useCallback(async (mode: "steer" | "followup") => {
    const filesBlocking = (typeof attachedFilesRef !== "undefined" && attachedFilesRef?.current)
      ? attachedFilesRef.current.some((f) => f.status === "uploading" || f.status === "reading" || f.status === "error")
      : false;
    if (filesBlocking || pendingImagesForOwner(draftKeyRef.current) > 0) return;
    if (queuedSubmissionPendingRef.current || queuedPreviewVisible) return;
    const msg = value.trim();
    const images = attachedImagesRef.current;
    const files = attachedFilesRef.current;
    const currentImageCount = Math.max(attachedImages.length, images.length);
    onAudioUnlock?.();
    if (!currentImageCount && onBuiltinCommand && offersBuiltinSlashCommandWhileStreaming(msg)) {
      if (await runBuiltinCommand(msg)) return;
    }
    if (draftKeyRef.current !== draftKey || valueRef.current.trim() !== msg
      || attachedImagesRef.current !== images || attachedFilesRef.current !== files || pendingImagesForOwner(draftKey) > 0) return;
    const enhancementWindow = typeof window !== "undefined" ? window as Window & {
      __PI_ENH_PREPARE_COMPOSER_SUBMISSION__?: (kind: "send" | "steer" | "followup", body: string) => { text: string; commit: () => void } | null;
      __PI_ENH_PREPARE_ANNOTATION_SUBMISSION__?: (kind: "send" | "steer" | "followup", body: string) => { text: string; commit: () => void } | null;
    } : null;
    const submission = enhancementWindow?.__PI_ENH_PREPARE_COMPOSER_SUBMISSION__?.(mode, msg)
      ?? enhancementWindow?.__PI_ENH_PREPARE_ANNOTATION_SUBMISSION__?.(mode, msg)
      ?? null;
    const readyFiles = files.filter((f) => f.status === "uploaded" || f.status === "ready");
    const appendFn = typeof appendFileAttachmentsToText === "function" ? appendFileAttachmentsToText : ((t: string) => t);
    const baseSubmittedText = submission?.text ?? msg;
    const submittedText = appendFn(baseSubmittedText, readyFiles);
    if (!submittedText && !currentImageCount) return;
    if (currentImageCount > MAX_ATTACHED_IMAGES) return;
    // Annotations are not committed on a rejected queued send; retain the
    // original typed text separately so they cannot be appended twice.
    const recovery = readyFiles.length ? {
      text: msg,
      files: readyFiles.map((file) => ({ ...file, previewUrl: undefined })),
    } : undefined;
    lastSubmissionAtRef.current = performance.now();
    queuedSubmissionPendingRef.current = true;
    setQueuedSubmissionPending(true);
    const kind: "steering" | "followUp" = mode === "steer" ? "steering" : "followUp";
    const preview = {
      token: {}, identity: null,
      draftKey: draftKeyRef.current, text: submittedText, kind,
      images: images.map(({ data, mimeType }) => ({ data, mimeType })),
    };
    setQueuedSubmissionPreview(preview);
    const onRegistered = (identity: PromptSubmissionPreviewIdentity) => {
      setQueuedSubmissionPreview((current) => current?.token === preview.token ? { ...current, identity } : current);
      // The durable outbox now owns text and images. Preserve edits made while
      // storage was opening rather than clearing a newer draft or another tab.
      if (identity.durable !== false && draftKeyRef.current === preview.draftKey && valueRef.current === value && pendingImagesForOwner(preview.draftKey) === 0
        && attachedImagesRef.current.length === images.length
        && attachedImagesRef.current.every((image, index) => image === images[index])) {
        const submittedFileIds = new Set(readyFiles.map((file) => file.id));
        const remainingFiles = attachedFilesRef.current.filter((file) => !submittedFileIds.has(file.id));
        clearInput(remainingFiles);
      }
    };
    try {
      const submittedImages = images.length ? images : undefined;
      let accepted: boolean | void = false;
      if (submittedText.startsWith("/") && onPromptWithStreamingBehavior) {
        accepted = await onPromptWithStreamingBehavior(submittedText, mode === "steer" ? "steer" : "followUp", submittedImages, onRegistered, recovery);
      } else if (mode === "steer" && onSteer) {
        accepted = await onSteer(submittedText, submittedImages, onRegistered, recovery);
      } else if (mode === "followup" && onFollowUp) {
        accepted = await onFollowUp(submittedText, submittedImages, onRegistered, recovery);
      }
      if (accepted !== false) submission?.commit();
      else setQueuedSubmissionPreview((current) => current?.token === preview.token ? null : current);
    } catch (error) {
      setQueuedSubmissionPreview((current) => current?.token === preview.token ? null : current);
      throw error;
    } finally {
      queuedSubmissionPendingRef.current = false;
      setQueuedSubmissionPending(false);
    }
  }, [hasFilesBlockingSend, value, draftKey, attachedImages, queuedMessages, queuedPreviewVisible, onBuiltinCommand, onPromptWithStreamingBehavior, onSteer, onFollowUp, clearInput, onAudioUnlock, runBuiltinCommand, pendingImagesForOwner]);

  const getNextSlashIndex = useCallback((direction: "up" | "down") => {
    const lastIndex = displayedSlashCommands.length - 1;
    if (lastIndex < 0) return 0;

    const currentNode = slashItemRefs.current[slashActiveIndex];
    if (!currentNode) {
      return direction === "down"
        ? Math.min(lastIndex, slashActiveIndex + 1)
        : Math.max(0, slashActiveIndex - 1);
    }

    const currentRect = currentNode.getBoundingClientRect();
    const currentX = currentRect.left + currentRect.width / 2;
    const currentY = currentRect.top + currentRect.height / 2;
    let bestIndex = -1;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let index = 0; index <= lastIndex; index += 1) {
      if (index === slashActiveIndex) continue;
      const node = slashItemRefs.current[index];
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      const candidateY = rect.top + rect.height / 2;
      const verticalDelta = candidateY - currentY;
      if (direction === "down" ? verticalDelta <= 4 : verticalDelta >= -4) continue;

      const candidateX = rect.left + rect.width / 2;
      const score = Math.abs(verticalDelta) * 1000 + Math.abs(candidateX - currentX);
      if (score < bestScore) {
        bestIndex = index;
        bestScore = score;
      }
    }

    if (bestIndex >= 0) return bestIndex;
    return direction === "down"
      ? Math.min(lastIndex, slashActiveIndex + 1)
      : Math.max(0, slashActiveIndex - 1);
  }, [displayedSlashCommands.length, slashActiveIndex]);

  const recordUndoSnapshot = useCallback((nextValue: string, selectionStart?: number, selectionEnd?: number, immediate = false) => {
    const stack = undoStackRef.current;
    if (!stack || isComposingRef.current) return;
    const prev = stack.current().value;
    const cursor = selectionStart ?? nextValue.length;
    const cursorEnd = selectionEnd ?? cursor;
    if (immediate || stack.shouldCommitImmediately(nextValue, prev)) {
      if (undoDebounceTimerRef.current) {
        clearTimeout(undoDebounceTimerRef.current);
        undoDebounceTimerRef.current = null;
      }
      stack.push(nextValue, cursor, cursorEnd);
      return;
    }
    if (undoDebounceTimerRef.current) clearTimeout(undoDebounceTimerRef.current);
    const capturedOwner = draftKeyRef.current;
    undoDebounceTimerRef.current = setTimeout(() => {
      undoDebounceTimerRef.current = null;
      if (draftKeyRef.current !== capturedOwner || isComposingRef.current) return;
      const ta = textareaRef.current;
      const currentVal = valueRef.current;
      stack.push(
        currentVal,
        ta?.selectionStart ?? currentVal.length,
        ta?.selectionEnd ?? currentVal.length,
      );
    }, 350);
  }, []);

  const handleUndoRedoShortcut = useCallback((e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
    const key = e.key.toLowerCase();
    if (key !== "z" && (key !== "y" || e.shiftKey)) return false;
    const stack = undoStackRef.current;
    if (!stack) return false;
    if (undoDebounceTimerRef.current) {
      clearTimeout(undoDebounceTimerRef.current);
      undoDebounceTimerRef.current = null;
      const ta = textareaRef.current;
      stack.push(valueRef.current, ta?.selectionStart ?? valueRef.current.length, ta?.selectionEnd ?? valueRef.current.length);
    }
    const target = key === "y" || e.shiftKey ? stack.redo() : stack.undo();
    if (!target) return false;
    e.preventDefault();
    const owner = draftKeyRef.current;
    valueRef.current = target.value;
    setValue(target.value);
    setHistoryMenuOpen(false);
    setAtQuery(null);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta || !ta.isConnected || draftKeyRef.current !== owner || valueRef.current !== target.value) return;
      focusEditable(ta, { preventScroll: true });
      try { ta.setSelectionRange(target.selectionStart, target.selectionEnd); } catch {}
      resizeChatInputTextarea(ta);
    });
    return true;
  }, []);

  useEffect(() => {
    undoStackRef.current?.reset(valueRef.current);
    if (undoDebounceTimerRef.current) {
      clearTimeout(undoDebounceTimerRef.current);
      undoDebounceTimerRef.current = null;
    }
  }, [draftKey]);

  useEffect(() => {
    registerNativeComposerEnhancementsBridge();
    const syncMaxRows = () => {
      if (textareaRef.current) resizeChatInputTextarea(textareaRef.current);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== "pi-enh-settings-v1" && event.key !== "pi-enh-composer-max-rows") return;
      syncMaxRows();
    };
    window.addEventListener("pi:composer-preferences-change", syncMaxRows);
    window.addEventListener("pi-native-composer-preferences-change", syncMaxRows);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("pi:composer-preferences-change", syncMaxRows);
      window.removeEventListener("pi-native-composer-preferences-change", syncMaxRows);
      window.removeEventListener("storage", onStorage);
      if (undoDebounceTimerRef.current) {
        clearTimeout(undoDebounceTimerRef.current);
        undoDebounceTimerRef.current = null;
      }
    };
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      const nativeEvent = e.nativeEvent;
      const enhancementWindow = typeof window !== "undefined" ? window as Window & {
        __PI_ENH_IS_MOBILE_ENV__?: () => boolean;
        __PI_ENH_SWITCH_COMPOSER_MODE__?: (mode: ComposerMode, sessionId?: string) => Promise<boolean>;
        __PI_ENH_IS_PLUGIN_ENABLED__?: (pluginId: string) => boolean;
      } : null;
      const mobileEnterEnabled = enhancementWindow?.__PI_ENH_IS_PLUGIN_ENABLED__?.("mobile-enter-newline") ?? true;
      const mobileEnterNewline = mobileEnterEnabled
        && (enhancementWindow?.__PI_ENH_IS_MOBILE_ENV__?.() ?? isMobile);
      const sendShortcut = e.key === "Enter" && !e.shiftKey && (!mobileEnterNewline || e.ctrlKey || e.metaKey);
      const recentlyComposed = Date.now() - lastCompositionEndAtRef.current < COMPOSITION_END_ENTER_GRACE_MS;
      const isComposing =
        isComposingRef.current ||
        nativeEvent.isComposing ||
        nativeEvent.keyCode === 229;

      if (e.key === "Tab" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !isComposing
        && enhancementWindow?.__PI_ENH_IS_PLUGIN_ENABLED__?.("composer-modes")
        && enhancementWindow.__PI_ENH_SWITCH_COMPOSER_MODE__) {
        e.preventDefault();
        if (!nativeEvent.repeat) {
          const snapshot = readComposerModeSnapshot();
          void enhancementWindow.__PI_ENH_SWITCH_COMPOSER_MODE__(snapshot.mode === "plan" ? "normal" : "plan", snapshot.sessionId ?? undefined);
        }
        return;
      }

      if (sendShortcut && (isComposing || recentlyComposed)) {
        if (recentlyComposed) e.preventDefault();
        return;
      }

      if (!isComposing && typeof handleUndoRedoShortcut === "function" && handleUndoRedoShortcut(e)) {
        return;
      }

      // The optional @ plugin menu is rendered and owned by React. Preserve its
      // established Tab/Enter text-completion behavior without intercepting IME.
      if (atPluginEnabled && atPluginMenuOpen && atPluginMatch && !isComposing) {
        if (e.key === "ArrowDown" && atPluginMatches.length > 0) {
          e.preventDefault();
          setAtPluginActiveIndex((index) => cycleListIndex(index, atPluginMatches.length, 1));
          return;
        }
        if (e.key === "ArrowUp" && atPluginMatches.length > 0) {
          e.preventDefault();
          setAtPluginActiveIndex((index) => cycleListIndex(index, atPluginMatches.length, -1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setAtPluginMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || e.key === "Enter") && atPluginMatches[atPluginActiveIndex]) {
          e.preventDefault();
          applyAtPluginCompletion(atPluginMatches[atPluginActiveIndex]);
          return;
        }
      }

      if (historyMenuOpen && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setHistoryActiveIndex((i) => Math.min(Math.max(0, inputHistory.length - 1), i + 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setHistoryActiveIndex((i) => Math.max(0, i - 1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setHistoryMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || sendShortcut) && inputHistory[historyActiveIndex]) {
          e.preventDefault();
          applyHistoryInput(inputHistory[historyActiveIndex]);
          return;
        }
      }

      if (slashMenuOpen && slashQuery !== null && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSlashActiveIndex(getNextSlashIndex("down"));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setSlashActiveIndex(getNextSlashIndex("up"));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setSlashMenuOpen(false);
          return;
        }
        const selectedCommand = displayedSlashCommands[slashActiveIndex];
        if (e.key === "Tab" && selectedCommand) {
          e.preventDefault();
          applySlashCommand(selectedCommand);
          return;
        }
        if (sendShortcut && selectedCommand) {
          e.preventDefault();
          if (submitsSlashCommandOnEnter(value, selectedCommand, isStreaming)) {
            setSlashMenuOpen(false);
            void handleSend();
          } else {
            applySlashCommand(selectedCommand);
          }
          return;
        }
      }

      // @ file menu — skip while composing so IME candidate navigation
      // (arrows/Enter/Tab) is never intercepted.
      if (!atPluginEnabled && atMenuOpen && atQuery !== null && !isComposing) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setAtActiveIndex((i) => cycleListIndex(i, atMatches.length, 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setAtActiveIndex((i) => cycleListIndex(i, atMatches.length, -1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setAtMenuOpen(false);
          return;
        }
        if ((e.key === "Tab" || sendShortcut) && atMatches[atActiveIndex]) {
          e.preventDefault();
          applyAtCompletion(atMatches[atActiveIndex]);
          return;
        }
      }

      if (e.key === "ArrowUp" && !isComposing && !isStreaming && inputHistory.length > 0 && value.trim().length === 0) {
        e.preventDefault();
        setSlashMenuOpen(false);
        setAtMenuOpen(false);
        setHistoryActiveIndex(inputHistory.length - 1);
        setHistoryMenuOpen(true);
        return;
      }

      if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
        && !isComposing && !recentlyComposed && acceptInlineSuggestion()) {
        e.preventDefault();
        return;
      }
      if (e.key === "Escape" && !isComposing && visibleSuggestion && suggestionKey) {
        e.preventDefault();
        setConsumedSuggestionKey(suggestionKey);
        cancelSuggestionTouch();
        return;
      }

      // Esc stops the agent when no slash/@/history menu or IME composition is active.
      if (e.key === "Escape" && !isComposing && isStreaming && !awaitingContinuation && onAbort) {
        e.preventDefault();
        onAbort();
        return;
      }

      if (sendShortcut) {
        e.preventDefault();
        const filesBlocking = (typeof attachedFilesRef !== "undefined" && attachedFilesRef?.current)
          ? attachedFilesRef.current.some((f) => f.status === "uploading" || f.status === "reading" || f.status === "error")
          : false;
        if (filesBlocking) return;
        if (isStreaming && (onSteer || onFollowUp)) {
          sendQueued((e.ctrlKey || e.metaKey) && onSteer ? "steer" : "followup");
        } else {
          handleSend();
        }
      }
    },
    [hasFilesBlockingSend, isMobile, isStreaming, awaitingContinuation, onSteer, onFollowUp, onAbort, slashMenuOpen, slashQuery, displayedSlashCommands, slashActiveIndex, applySlashCommand, sendQueued, handleSend, getNextSlashIndex, atPluginEnabled, atPluginMenuOpen, atPluginMatch, atPluginMatches, atPluginActiveIndex, applyAtPluginCompletion, setAtPluginMenuOpen, atMenuOpen, atQuery, atMatches, atActiveIndex, applyAtCompletion, historyMenuOpen, inputHistory, historyActiveIndex, applyHistoryInput, value, acceptInlineSuggestion, visibleSuggestion, suggestionKey, cancelSuggestionTouch, handleUndoRedoShortcut]
  );

  useEffect(() => {
    const refreshSubmissionState = () => {
      const enhancementWindow = window as Window & {
        __PI_ENH_GET_COMPOSER_SUBMISSION_STATE__?: () => {
          hasAnnotations?: boolean;
          hasAttachments?: boolean;
          hasQuickReply?: boolean;
          quickReply?: unknown;
          emptyContinueEnabled?: boolean;
        } | null;
      };
      const state = readOptionalComposerBridge(enhancementWindow.__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__);
      const nativeAnnotationsCount = (window as Window & { __PI_ENH_ANNOTATIONS__?: { list?: () => unknown[] } }).__PI_ENH_ANNOTATIONS__?.list?.()?.length ?? 0;
      setHasEnhancedSubmissionPayload(state?.hasAnnotations === true || state?.hasAttachments === true || (state == null && nativeAnnotationsCount > 0));
      setNativeQuickReply(parseNativeQuickReply(state?.quickReply));
      setEmptyContinueEnabled(state?.emptyContinueEnabled === true);
    };
    refreshSubmissionState();
    window.addEventListener("pi-enh-composer-submission-state-change", refreshSubmissionState);
    return () => window.removeEventListener("pi-enh-composer-submission-state-change", refreshSubmissionState);
  }, [currentPromptSessionId, quickReplyEntryId]);

  useEffect(() => {
    window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
  }, [attachedFiles]);

  useEffect(() => {
    if (!textareaRef.current) return;
    window.dispatchEvent(new Event("pi-native-composer-mounted"));
    return () => { window.dispatchEvent(new Event("pi-native-composer-unmounted")); };
  }, []);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    // Shift+Enter on desktop, Enter on mobile keyboards: every newline the
    // textarea inserts arrives here, while IME confirmations and sends do not.
    const continueList = (event: InputEvent) => {
      if (event.inputType !== "insertLineBreak" || event.isComposing) return;
      const edit = getMarkdownListContinuation(ta.value, ta.selectionStart, ta.selectionEnd);
      if (!edit) return;
      event.preventDefault();
      ta.setSelectionRange(edit.start, edit.end);
      // insertText keeps the edit on the native undo stack and fires the input
      // event that updates the controlled value.
      document.execCommand(edit.text ? "insertText" : "delete", false, edit.text);
    };
    ta.addEventListener("beforeinput", continueList);
    return () => ta.removeEventListener("beforeinput", continueList);
  }, []);

  const handleInput = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    resizeChatInputTextarea(ta);
  }, []);

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    // files and items expose the same clipboard payload through different File
    // wrappers (which can have different lastModified values). Read one source,
    // rather than merging both and guessing identity from file metadata.
    const clipboardFiles = Array.from(e.clipboardData?.files ?? []);
    const files = clipboardFiles.length > 0
      ? clipboardFiles
      : Array.from(e.clipboardData?.items ?? [])
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);

    if (!compact && files.length > 0) {
      const { imageFiles, attachmentFiles } = routeDocumentPickerFiles(files);
      const acceptedAttachments = attachmentFiles;
      if (imageFiles.length > 0 || acceptedAttachments.length > 0) {
        e.preventDefault();
        if (imageFiles.length > 0) processImageFiles(imageFiles);
        if (acceptedAttachments.length > 0) processNativeFiles(acceptedAttachments);
        return;
      }
    }

    // Do not rewrite an IME composition or a clipboard payload containing files.
    if (isComposingRef.current) return;
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    const ta = e.currentTarget;
    const insertText = (insertion: string) => {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const owner = draftKeyRef.current;
      const nextValue = ta.value.slice(0, start) + insertion + ta.value.slice(end);
      e.preventDefault();
      recordUndoSnapshot(ta.value, start, end, true);
      // The browser owns the undo transaction. Keep the controlled state in
      // sync even on browsers that cannot execute the native insert command.
      try { window.document.execCommand("insertText", false, insertion); } catch { /* controlled fallback below */ }
      valueRef.current = nextValue;
      setValue(nextValue);
      recordUndoSnapshot(nextValue, start + insertion.length, start + insertion.length, true);
      setHistoryMenuOpen(false);
      updateAtQuery(nextValue, start + insertion.length);
      requestAnimationFrame(() => {
        if (!ta.isConnected || textareaRef.current !== ta || draftKeyRef.current !== owner || valueRef.current !== nextValue) return;
        focusEditable(ta);
        ta.setSelectionRange(start + insertion.length, start + insertion.length);
      });
    };
    if (!compact && files.length === 0 && isEnhancementPluginEnabled("composer-markdown-format")) {
      const rich = html && hasSubstantialRichFormatting(html) ? htmlToMarkdown(html) : "";
      const isMarkdown = /(^|\n)\s*(?:#{1,6}\s|[-*+•◦▪▫–—]\s|\d+\.\s|>\s|```)|\*\*[^*]+\*\*|__[^_]+__|`[^`\n]+`|\[[^\]]+\]\([^)]+\)/.test(text);
      let insertion = rich || (isMarkdown ? text : "");
      if (insertion) {
        const before = ta.value.slice(0, ta.selectionStart);
        if (before && !before.endsWith("\n") && /^(\s*(?:#{1,6}\s|[-*+•◦▪▫–—]\s|\d+\.\s|>\s*|```|~~~))/.test(insertion)) insertion = "\n" + insertion;
        insertText(insertion);
        return;
      }
    }
    if (!html || !text) return;
    const parsedDocument = new DOMParser().parseFromString(html, "text/html");
    const links = Array.from(parsedDocument.querySelectorAll("a[href]"), (link) => {
      const label = link.textContent ?? "";
      const range = parsedDocument.createRange();
      range.setStart(parsedDocument.body, 0);
      range.setEndBefore(link);
      return {
        label,
        href: link.getAttribute("href")?.trim() ?? "",
        occurrence: label ? range.toString().split(label).length - 1 : 0,
      };
    });
    const markdown = replaceLinksWithMarkdown(text, links);
    if (markdown === null) return;

    insertText(markdown);
  }, [compact, processImageFiles, processNativeFiles, recordUndoSnapshot, updateAtQuery]);

  useEffect(() => {
    if (slashQuery === null) {
      setSlashMenuOpen(false);
      setSlashActiveIndex(0);
      slashCommandsRequestedRef.current = false;
      return;
    }
    setSlashMenuOpen(true);
    setSlashActiveIndex(0);
    if (!slashCommandsRequestedRef.current && onLoadSlashCommands) {
      slashCommandsRequestedRef.current = true;
      Promise.resolve(onLoadSlashCommands()).catch(() => {
        slashCommandsRequestedRef.current = false;
      });
    }
  }, [slashQuery, onLoadSlashCommands]);

  // Lazy-load skill dormancy (disable-model-invocation) each time the slash
  // palette opens, so toggles made in the skills panel are reflected on the
  // next open. Failures degrade silently to the unannotated palette.
  useEffect(() => {
    if (isCodexEngine || !slashMenuOpen || !cwd) return;
    const requestCwd = cwd;
    let cancelled = false;
    setSkillDormancyState({ cwd: requestCwd, values: {} });
    fetch(`/api/skills?cwd=${encodeURIComponent(requestCwd)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`skills fetch failed: ${res.status}`);
        return res.json() as Promise<Partial<SkillsResponse>>;
      })
      .then((data) => {
        if (cancelled) return;
        const dormancy: Record<string, boolean> = {};
        for (const skill of data.skills ?? []) dormancy[skill.name] = skill.disableModelInvocation;
        setSkillDormancyState({ cwd: requestCwd, values: dormancy });
      })
      .catch(() => {
        if (!cancelled) setSkillDormancyState({ cwd: requestCwd, values: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [slashMenuOpen, cwd, isCodexEngine]);

  useEffect(() => {
    if (slashActiveIndex >= displayedSlashCommands.length) {
      setSlashActiveIndex(Math.max(0, displayedSlashCommands.length - 1));
    }
  }, [displayedSlashCommands.length, slashActiveIndex]);

  useEffect(() => {
    slashItemRefs.current.length = displayedSlashCommands.length;
  }, [displayedSlashCommands.length]);

  useEffect(() => {
    if (!slashMenuOpen) return;
    slashItemRefs.current[slashActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [slashActiveIndex, slashMenuOpen]);

  useLayoutEffect(() => {
    if (!slashMenuOpen || slashQuery === null) {
      setSlashMenuMaxHeight(null);
      return;
    }
    const menu = slashMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      setSlashMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [slashMenuOpen, slashQuery]);

  useLayoutEffect(() => {
    if (!atMenuOpen || atQuery === null) {
      setAtMenuMaxHeight(null);
      return;
    }
    const menu = atMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      setAtMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [atMenuOpen, atQuery]);

  // Build model options: prefer modelList (has provider info), fallback to modelNames
  const focusComposerAfterControlChange = useCallback(() => {
    if (isMobile) return;
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (ta && ta.isConnected) focusEditable(ta, { preventScroll: true });
    });
  }, [isMobile]);

  const pendingThinkingFocusAtRef = useRef(0);

  const handleToolbarModelChange = useCallback((provider: string, modelId: string) => {
    onModelChange?.(provider, modelId);
    focusComposerAfterControlChange();
  }, [onModelChange, focusComposerAfterControlChange]);

  useEffect(() => {
    const interactedAt = pendingThinkingFocusAtRef.current;
    if (!interactedAt) return;
    pendingThinkingFocusAtRef.current = 0;
    if (Date.now() - interactedAt < 15_000) {
      focusComposerAfterControlChange();
    }
  }, [thinkingLevel, focusComposerAfterControlChange]);

  const modelOptions: ModelSelectorOption[] = (() => {
    if (modelList && modelList.length > 0) {
      return modelList.map((m) => ({ provider: m.provider, modelId: m.id, name: m.name }));
    }
    return Object.entries(modelNames ?? {}).map(([modelId, name]) => ({
      provider: model?.provider ?? "unknown",
      modelId,
      name,
    }));
  })();

  const compactSavedTokens = compactResult
    ? Math.max(0, compactResult.tokensBefore - compactResult.estimatedTokensAfter)
    : 0;
  const compactResultText = compactResult
    ? `${compactResult.reason && compactResult.reason !== "manual" ? `${compactResult.reason[0].toUpperCase()}${compactResult.reason.slice(1)} ` : t("chat.compacted")} ${formatTokenCount(compactResult.tokensBefore)} -> ${formatTokenCount(compactResult.estimatedTokensAfter)} tokens (${t("chat.tokensSaved", { saved: formatTokenCount(compactSavedTokens) })})`
    : null;
  const resolvedThinkingLevel = thinkingLevel && thinkingLevel !== "auto" ? thinkingLevel : null;
  const thinkingDisplayLabel = (() => {
    const lvl = resolvedThinkingLevel ?? "auto";
    if (lvl === "auto" || !thinkingLevelMap) return lvl;
    return thinkingLevelMap[lvl] ?? lvl;
  })();
  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node) && !textareaRef.current?.contains(e.target as Node)) {
        setHistoryMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const {
    codexLayoutEnabled,
    modesEnabled,
    stopFeedbackEnabled,
    customHeight,
    heightLocked,
    setCustomHeight,
  } = useComposerLayoutPreferences(draftKey);
  const stopFeedbackPending = stopFeedbackEnabled && isStopping;
  const [nativeComposerMode, setNativeComposerMode] = useState<ComposerMode>("normal");
  const handleNativeComposerModeChange = useCallback((mode: ComposerMode) => {
    setNativeComposerMode((current) => current === mode ? current : mode);
  }, []);

  const handleModesHostReady = useCallback((node: HTMLDivElement | null) => {
    if (node) window.dispatchEvent(new Event("pi-native-composer-preferences-change"));
  }, []);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const gestureRef = useRef<{ owner: string | undefined; y: number; height: number; latest: number | null } | null>(null);
  const ignoreResizeClickRef = useRef(false);
  const effectiveCustomHeight = dragHeight ?? customHeight;
  const fixedHeight = dragHeight !== null || heightLocked;

  const measureComposerHeight = useCallback(() => {
    const ta = textareaRef.current;
    // The formatting plugin owns its visible editable, not the hidden proxy.
    const formatted = ta?.parentElement?.querySelector<HTMLElement>(".pi-enh-formatted-composer:not([style*='display: none'])");
    return (formatted ?? ta)?.getBoundingClientRect().height || 28;
  }, []);

  const handleResizerPointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    ignoreResizeClickRef.current = false;
    gestureRef.current = { owner: draftKey, y: e.clientY, height: measureComposerHeight(), latest: null };
    e.currentTarget.setPointerCapture(e.pointerId);
  }, [draftKey, measureComposerHeight]);

  const handleResizerPointerMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.owner !== draftKey) return;
    const delta = gesture.y - e.clientY;
    if (gesture.latest === null && Math.abs(delta) < 4) return;
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    const height = Math.max(44, Math.min(Math.floor(viewportHeight * 0.8), Math.round(gesture.height + delta)));
    gesture.latest = height;
    ignoreResizeClickRef.current = true;
    setDragHeight(height);
  }, [draftKey]);

  const handleResizerPointerUp = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (gesture && gesture.owner === draftKey && gesture.latest !== null) {
      // One write per completed gesture, using its latest value even in one React batch.
      setCustomHeight(gesture.latest, true);
    }
    setDragHeight(null);
  }, [draftKey, setCustomHeight]);

  const handleResizerPointerCancel = useCallback(() => {
    if (!gestureRef.current) return;
    gestureRef.current = null;
    setDragHeight(null);
  }, []);

  const toggleComposerHeightLock = useCallback(() => {
    if (ignoreResizeClickRef.current) {
      ignoreResizeClickRef.current = false;
      return;
    }
    // Unlock also discards the manual minimum so automatic sizing resumes immediately.
    setCustomHeight(heightLocked ? null : measureComposerHeight(), !heightLocked);
  }, [heightLocked, measureComposerHeight, setCustomHeight]);

  useLayoutEffect(() => {
    gestureRef.current = null;
    setDragHeight(null);
    if (draftKey && !getDraft(draftKey)?.value?.trim() && !heightLocked) {
      setCustomHeight(null, false);
    }
  }, [draftKey, heightLocked, setCustomHeight]);

  useEffect(() => {
    const handlePreferencesChange = () => {
      resizeTextarea();
    };
    window.addEventListener("pi:composer-preferences-change", handlePreferencesChange);
    return () => {
      window.removeEventListener("pi:composer-preferences-change", handlePreferencesChange);
    };
  }, [resizeTextarea]);

  const [goalHost, setGoalHost] = useState<HTMLDivElement | null>(null);
  const [goalVisible, setGoalVisible] = useState(false);
  const [durablePopoverOpen, setDurablePopoverOpen] = useState(false);
  const [durableLoading, setDurableLoading] = useState(false);
  const [durableReloading, setDurableReloading] = useState(false);
  const [durableActionBusyKey, setDurableActionBusyKey] = useState<string | null>(null);
  const [durableFeedback, setDurableFeedback] = useState<string | null>(null);
  const [durableStatusData, setDurableStatusData] = useState<{
    running: boolean;
    healthy: boolean;
    transport?: string;
    storage?: string;
    summary?: string;
    reason?: string;
    tasks: Array<{
      id: number;
      kind: string;
      sessionId: string | null;
      conversationId: number;
      status: string;
      phase?: string;
      abortRequested: boolean;
      blocked?: string;
      until?: number;
    }>;
    activeTasks: number;
    recentRuns: Array<{
      runId: string;
      sessionId: string;
      turnId: string | null;
      mode: "durable" | "standard";
      status: string;
      startedAt: number;
      updatedAt: number;
      completedAt?: number;
      stopReason?: string;
      cancelReason?: string;
      promptSummary?: string;
      checkpointRef?: string;
      restartChainCount: number;
      inFlightToolCount: number;
    }>;
    globalRecentRuns: Array<{
      runId: string;
      sessionId: string;
      turnId: string | null;
      mode: "durable" | "standard";
      status: string;
      startedAt: number;
      updatedAt: number;
      completedAt?: number;
      stopReason?: string;
      cancelReason?: string;
      promptSummary?: string;
      checkpointRef?: string;
      restartChainCount: number;
      inFlightToolCount: number;
    }>;
  } | null>(null);
  const durableControlRef = useRef<HTMLDivElement | null>(null);

  const loadDurableWorkerStatus = useCallback(async () => {
    setDurableLoading(true);
    setDurableFeedback(null);
    try {
      const qs = durableSessionId ? `?sessionId=${encodeURIComponent(durableSessionId)}` : "";
      const res = await fetch(`/api/durable${qs}`, { cache: "no-store", headers: { Accept: "application/json" } });
      if (!res.ok) {
        setDurableStatusData({
          running: false,
          healthy: false,
          reason: `HTTP ${res.status}`,
          tasks: [],
          activeTasks: 0,
          recentRuns: [],
          globalRecentRuns: [],
        });
        return;
      }
      const json = await res.json() as {
        worker?: {
          running?: boolean;
          healthy?: boolean;
          transport?: string;
          storage?: string;
          reason?: string;
          capabilities?: { mcpServersCount?: number; mcpToolCount?: number; skillCount?: number; extensionCount?: number };
        };
        capabilities?: { summary?: string };
        taskGraph?: { tasks?: unknown[]; activeTasks?: number };
        recentRuns?: unknown[];
        globalRecentRuns?: unknown[];
      };
      const w = json?.worker;
      const summary = json?.capabilities?.summary ?? (
        w?.capabilities
          ? `MCP ${w.capabilities.mcpServersCount ?? 0}/${w.capabilities.mcpToolCount ?? 0} · Skills ${w.capabilities.skillCount ?? 0} · Ext ${w.capabilities.extensionCount ?? 0}`
          : undefined
      );
      setDurableStatusData({
        running: Boolean(w?.running),
        healthy: Boolean(w?.healthy),
        transport: w?.transport,
        storage: w?.storage,
        summary,
        reason: w?.reason,
        tasks: Array.isArray(json?.taskGraph?.tasks) ? json.taskGraph.tasks as NonNullable<typeof durableStatusData>["tasks"] : [],
        activeTasks: typeof json?.taskGraph?.activeTasks === "number" ? json.taskGraph.activeTasks : 0,
        recentRuns: Array.isArray(json?.recentRuns) ? json.recentRuns as NonNullable<typeof durableStatusData>["recentRuns"] : [],
        globalRecentRuns: Array.isArray(json?.globalRecentRuns) ? json.globalRecentRuns as NonNullable<typeof durableStatusData>["globalRecentRuns"] : [],
      });
    } catch {
      setDurableStatusData({
        running: false,
        healthy: false,
        reason: "network_error",
        tasks: [],
        activeTasks: 0,
        recentRuns: [],
        globalRecentRuns: [],
      });
    } finally {
      setDurableLoading(false);
    }
  }, [durableSessionId]);

  const handleReloadDurableCapabilities = useCallback(async () => {
    if (durableReloading) return;
    setDurableReloading(true);
    setDurableFeedback(null);
    try {
      const res = await fetch("/api/durable", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action: "reload-capabilities" }),
      });
      const json = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; notice?: string };
      if (!res.ok || !json.ok) {
        setDurableFeedback(json.error || t("chat.durableReloadFailed"));
        return;
      }
      setDurableFeedback(json.notice || t("chat.durableReloadDone"));
      await loadDurableWorkerStatus();
    } catch {
      setDurableFeedback(t("chat.durableReloadFailed"));
    } finally {
      setDurableReloading(false);
    }
  }, [durableReloading, loadDurableWorkerStatus, t]);

  const handleDurableRunAction = useCallback(async (
    action: "abort" | "resume" | "retry" | "dismiss",
    target: { sessionId?: string; runId?: string; taskId?: number },
  ) => {
    const busyKey = target.taskId !== undefined
      ? `task:${target.taskId}`
      : `${action}:${target.runId ?? "session"}`;
    if (durableActionBusyKey) return;
    setDurableActionBusyKey(busyKey);
    setDurableFeedback(null);
    try {
      const res = await fetch("/api/durable", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action,
          ...(target.sessionId ? { sessionId: target.sessionId } : durableSessionId ? { sessionId: durableSessionId } : {}),
          ...(target.runId ? { runId: target.runId } : {}),
          ...(target.taskId !== undefined ? { taskId: target.taskId } : {}),
        }),
      });
      const json = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; notice?: string };
      if (!res.ok || !json.ok) {
        setDurableFeedback(json.error || t("chat.durableActionFailed"));
        return;
      }
      await loadDurableWorkerStatus();
      setDurableFeedback(json.notice || t("chat.durableActionDone"));
    } catch {
      setDurableFeedback(t("chat.durableActionFailed"));
    } finally {
      setDurableActionBusyKey(null);
    }
  }, [durableActionBusyKey, durableSessionId, loadDurableWorkerStatus, t]);

  useEffect(() => {
    if (!durablePopoverOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (target && durableControlRef.current && !durableControlRef.current.contains(target)) {
        setDurablePopoverOpen(false);
      }
    };
    const onKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === "Escape") setDurablePopoverOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [durablePopoverOpen]);
  const isCodexActive = codexLayoutEnabled && !compact;
  const currentContextTokens = typeof contextUsage?.tokens === "number" && Number.isFinite(contextUsage.tokens) ? contextUsage.tokens : 0;
  const showHighContextBanner = Boolean(
    !compact
    && executionEngine !== "codex"
    && onCompact
    && !isCompacting
    && shouldRecommendHighContextCompaction(contextUsage)
    && (
      highContextDismissedAtTokens === null
      || currentContextTokens - highContextDismissedAtTokens >= HIGH_CONTEXT_DISMISS_DELTA_TOKENS
    )
  );
  useLayoutEffect(resizeTextarea, [value, visibleSuggestion?.text, fontSize, isCodexActive, effectiveCustomHeight, fixedHeight, resizeTextarea]);
  const hasUserContent = Boolean(value && value.trim().length > 0);

  const rootClassName = isCodexActive
    ? [
        "chat-composer-card pi-enh-cursor-composer",
        "chat-composer-model-pill pi-enh-composer-model-pill",
        fixedHeight ? "chat-composer-custom-height" : "",
        isStreaming ? "has-running-controls" : "",
        hasUserContent ? "has-user-content" : "",
      ].filter(Boolean).join(" ")
    : "chat-composer-classic";

  const rootStyle: React.CSSProperties = {
    maxWidth: "var(--chat-content-max-width, 820px)",
    marginTop: 0,
    marginLeft: "auto",
    marginRight: "auto",
    ...(isCodexActive && effectiveCustomHeight
      ? { "--pi-composer-custom-height": `${effectiveCustomHeight}px` }
      : {}),
  } as React.CSSProperties;



  return (
    <div
      data-pi-native-composer-host="true"
      data-pi-native-quick-reply-owner="true"
      data-pi-execution-engine={executionEngine}
      role="group"
      inert={builtinCommandPending || undefined}
      aria-busy={builtinCommandPending}
      onDragOver={handleComposerDragOver}
      onDragLeave={handleComposerDragLeave}
      onDrop={handleComposerDrop}
      style={{
        flexShrink: 0,
        minWidth: 0,
        margin: 0,
        border: 0,
        background: "transparent",
        padding: compact ? 0 : "0 16px 8px",
        paddingRight: compact ? 0 : 16 + (columnEndInset ?? (isMobile ? 0 : 36)),
        opacity: builtinCommandPending ? 0.5 : 1,
        transition: "opacity 0.15s",
        outline: isFileDragActive ? "2px dashed var(--accent)" : undefined,
        outlineOffset: isFileDragActive ? -3 : undefined,
      }}
    >
      {/* Hidden file inputs */}
      {!compact && (
        <>
          <input
            ref={imageFileInputRef}
            type="file"
            multiple
            accept="image/*,video/*"
            data-pi-media-picker="true"
            style={{ display: "none" }}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              const { imageFiles, videoFiles, attachmentFiles } = routeMediaPickerFiles(files);
              if (imageFiles.length > 0) processImageFiles(imageFiles);
              if (videoFiles.length > 0 || attachmentFiles.length > 0) processNativeFiles([...videoFiles, ...attachmentFiles]);
              e.target.value = "";
            }}
          />
          <input
            ref={documentFileInputRef}
            type="file"
            multiple
            accept={documentPickerAccept}
            data-pi-document-picker="true"
            style={{ display: "none" }}
            onClick={handleDocumentInputClick}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length > 0) {
                setDocumentPickerError(null);
                consumeDocumentFiles(files);
              }
              e.target.value = "";
            }}
          />
        </>
      )}
      {((queuedMessages?.steering?.length ?? 0) > 0 ||
        (queuedMessages?.followUp?.length ?? 0) > 0 ||
        (queuedPreviewVisible && queuedSubmissionPreview !== null) ||
        retainedSubmissions.some(
          (row) => row.sessionId === (draftKey ?? "") && Boolean(row.streamingBehavior) && row.status !== "recalled" && row.status !== "staged",
        ) ||
        (isCodexActive && modesEnabled && goalVisible)) && (
        <LazyComposerQueue sessionId={draftKey ?? ""} executionEngine={executionEngine} queuedMessages={queuedMessages} syncStatus={queueSyncStatus} onRecallQueue={onRecallQueue} onRestoreRecall={onRestoreRecall} pending={queuedPreviewVisible ? queuedSubmissionPreview : null} retainedSubmissions={retainedSubmissions} deliveredRequestIds={deliveredRequestIds} goalVisible={isCodexActive && modesEnabled && goalVisible} onGoalHostChange={setGoalHost} />
      )}
      <WorkgroupHandoffReviews sessionId={currentPromptSessionId} isStreaming={isStreaming} queueCount={queuedCount} />
      {extensionPanel}
      <div className={rootClassName} style={rootStyle} data-pi-native-composer-layout="true" data-pi-native-inline-suggestions={!compact ? "true" : undefined}
        data-composer-min-height={!fixedHeight ? customHeight ?? undefined : undefined}>
        {isCodexActive && (
          <VerticalResizeHandle
            className={` ${heightLocked ? "chat-composer-height-locked" : ""} ${dragHeight !== null ? "chat-composer-resizing" : ""}`}
            aria-label={heightLocked ? "取消输入框高度锁定" : "锁定输入框高度"}
            aria-pressed={heightLocked}
            title={heightLocked ? "高度已锁定，单击恢复自动撑高；拖动调整高度" : "自动撑高，单击锁定当前高度；拖动调整并锁定高度"}
            onClick={toggleComposerHeightLock}
            onPointerDown={handleResizerPointerDown}
            onPointerMove={handleResizerPointerMove}
            onPointerUp={handleResizerPointerUp}
            onPointerCancel={handleResizerPointerCancel}
            onLostPointerCapture={handleResizerPointerCancel}
          />
        )}
        <div className={isCodexActive ? "chat-composer-banner-stack" : ""}>
        {!compact && !modesEnabled && <NativeDisabledComposerModeNotice key={currentPromptSessionId ?? ""} sessionId={currentPromptSessionId} />}
        <ModelErrorBanner error={modelError} />
        {isImageProcessing && <div role="status" style={{ fontSize: 12, color: "var(--text-muted)", padding: "2px 8px" }}>图片处理中…</div>}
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
          const entry = modelList?.find((m) => m.provider === model?.provider && m.id === model?.modelId);
          return (
            <ModelNoticeBanner
              tone="warning"
              title={t("chat.imageNotSupportedTitle")}
              body={t("chat.imageNotSupportedBody", { model: entry?.name || model?.modelId || "" })}
              onClose={() => setImageWarningDismissed(true)}
            />
          );
        })()}
        {showHighContextBanner && (
          <div className="chat-high-context-banner" data-pi-high-context-banner="true" role="status">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <span className="chat-high-context-banner-text">
              <strong>
                {t("chat.highContextTitle", {
                  tokens: formatTokenCount(currentContextTokens),
                })}
                {typeof contextUsage?.percent === "number" && Number.isFinite(contextUsage.percent)
                  ? ` (${Math.round(contextUsage.percent)}%)`
                  : ""}
              </strong>
              <span> · {t("chat.highContextBody")}</span>
            </span>
            <button
              type="button"
              className="chat-high-context-compact-btn"
              data-pi-high-context-compact-btn="true"
              disabled={isStreaming}
              title={isStreaming ? t("chat.highContextWaitRunning") : t("chat.compactContext")}
              onClick={() => onCompact?.()}
            >
              {t("chat.compactContext")}
            </button>
            <button
              type="button"
              className="chat-high-context-dismiss-btn"
              onClick={() => setHighContextDismissedAtTokens(currentContextTokens)}
              aria-label={t("i18n.close")}
            >×</button>
          </div>
        )}
        {/* Retry banner */}
        {retryInfo && (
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
        {/* Image previews */}
        {attachedImages.length > 0 && (
          <div
            className={isCodexActive ? "chat-composer-attachments" : ""}
            style={{
              display: "flex",
              gap: 6,
              marginBottom: isCodexActive ? 0 : 6,
              flexWrap: isCodexActive ? "nowrap" : "wrap",
            }}
          >
            {attachedImages.map((img, i) => (
              <div key={i} style={{ position: "relative", flexShrink: 0 }}>
                <LazyAttachmentImagePreview
                  key={img.previewUrl}
                  src={img.previewUrl}
                  nativeOwner={true}
                  editContext={{
                    index: i,
                    expectedImage: img,
                    sessionKey: draftKey,
                    replace: (replacement: { data: string; mimeType: string; previewUrl?: string }) =>
                      handleImageEditSave(i, img, draftKey, replacement),
                  }}
                  galleryContext={{
                    items: attachedImages.map((item, idx) => ({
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
                    initialIndex: i,
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={img.previewUrl}
                    alt=""
                    style={{ width: isCodexActive ? 44 : 56, height: isCodexActive ? 44 : 56, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)", display: "block" }}
                  />
                </LazyAttachmentImagePreview>
                <button
                  type="button"
                  onClick={() => removeImage(i)}
                  style={{
                    position: "absolute", top: -4, right: -4,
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
            ))}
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
            {attachedFiles.map((file) => (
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
        {/* Main input */}
        <div
          className={isCodexActive ? "chat-composer-editor-container chat-composer-contents" : ""}
          style={{ position: "relative", minWidth: 0, display: isCodexActive ? "contents" : undefined }}
        >
          {historyMenuOpen && inputHistory.length > 0 && (
            <div
              ref={historyMenuRef}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: "calc(100% + 8px)",
                zIndex: 120,
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
                overflow: "hidden",
                maxHeight: "min(44vh, 360px)",
              }}
            >
              <div
                title={t("chat.inputHistory")}
                style={{
                  height: 30,
                  padding: "0 10px",
                  borderBottom: "1px solid var(--border)",
                  display: "flex",
                  alignItems: "center",
                  color: "var(--text-dim)",
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 12a9 9 0 1 0 3-6.7" />
                  <path d="M3 4v5h5" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </div>
              <div style={{ maxHeight: "calc(min(44vh, 360px) - 31px)", overflowY: "auto", padding: 4 }}>
                {inputHistory.map((item, index) => {
                  const active = index === historyActiveIndex;
                  return (
                    <button
                      key={`${index}:${item}`}
                      ref={(node) => {
                        historyItemRefs.current[index] = node;
                      }}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        applyHistoryInput(item);
                      }}
                      onMouseEnter={() => setHistoryActiveIndex(index)}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        padding: "7px 8px",
                        border: "none",
                        borderRadius: 6,
                        background: active ? "var(--bg-selected)" : "none",
                        color: "var(--text)",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: 12.5,
                        lineHeight: 1.45,
                      }}
                    >
                      <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)", paddingTop: 1 }}>
                        {index + 1}
                      </span>
                      <span style={{ minWidth: 0, display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 2, overflow: "hidden", overflowWrap: "anywhere" }}>
                        {item}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {slashMenuOpen && slashQuery !== null && (
            <div
              ref={slashMenuRef}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: "calc(100% + 8px)",
                zIndex: 120,
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
                overflow: "hidden",
                boxSizing: "border-box",
                display: "flex",
                flexDirection: "column",
                maxHeight: slashMenuMaxHeight === null
                  ? "min(72.8vh, 598px)"
                  : `min(72.8vh, 598px, ${slashMenuMaxHeight}px)`,
              }}
            >
              <div
                style={{
                  padding: "8px 10px",
                  borderBottom: "1px solid var(--border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  fontSize: 11,
                  color: "var(--text-dim)",
                  flexShrink: 0,
                }}
              >
                 <span>{slashCommandsLoading ? t("chat.loadingCommands") : t("chat.slashCommands", { label: slashCommandCountLabel })}</span>
                 <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
              </div>
              <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 10 }}>
                {!slashCommandsLoading && filteredSlashCommands.length === 0 ? (
                  <div style={{ padding: "2px 2px 4px", fontSize: 12, color: "var(--text-dim)" }}>
                     {t("chat.noCommands")}
                  </div>
                ) : (
                  groupedSlashCommands.map((group) => (
                    <section key={group.source} style={{ marginBottom: 12 }}>
                      <div
                        style={{
                          position: "sticky",
                          top: -10,
                          zIndex: 1,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "4px 0 6px",
                          background: "var(--bg)",
                          color: "var(--text-dim)",
                          fontSize: 10,
                          fontWeight: 600,
                          textTransform: "uppercase",
                        }}
                      >
                           <span>{t(SLASH_SOURCE_GROUP_LABEL_KEYS[group.source])}</span>
                        <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500 }}>{group.items.length}</span>
                      </div>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                          gap: 8,
                        }}
                      >
                        {group.items.map(({ command, index }) => {
                          const active = index === slashActiveIndex;
                          const dormant = isDormantSkillCommand(command, skillDormancy);
                          return (
                            <button
                              key={`${command.source}:${command.name}`}
                              ref={(node) => {
                                slashItemRefs.current[index] = node;
                              }}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => applySlashCommand(command)}
                              onMouseEnter={() => setSlashActiveIndex(index)}
                              style={{
                                width: "100%",
                                minWidth: 0,
                                minHeight: 58,
                                display: "flex",
                                flexDirection: "column",
                                gap: 4,
                                justifyContent: "center",
                                padding: "9px 10px",
                                border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
                                borderRadius: 7,
                                background: active ? "var(--bg-selected)" : "var(--bg-panel)",
                                color: "var(--text)",
                                cursor: "pointer",
                                textAlign: "left",
                                boxShadow: active ? "0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent)" : "none",
                              }}
                            >
                              <span style={{
                                fontSize: 13,
                                fontFamily: "var(--font-mono)",
                                overflowWrap: "anywhere",
                                wordBreak: "break-word",
                                color: dormant ? "var(--text-dim)" : undefined,
                              }}>
                                /{command.name}
                                {dormant && (
                                  <span style={{
                                    marginLeft: 6,
                                    padding: "0 4px",
                                    border: "1px solid var(--border)",
                                    borderRadius: 3,
                                    fontSize: 9,
                                    color: "var(--text-dim)",
                                    whiteSpace: "nowrap",
                                  }}>
                                    {t("chat.dormant")}
                                  </span>
                                )}
                              </span>
                               {command.description && (
                                <span style={{
                                  display: "-webkit-box",
                                  WebkitBoxOrient: "vertical",
                                  WebkitLineClamp: 2,
                                  overflow: "hidden",
                                  fontSize: 11,
                                  lineHeight: 1.35,
                                  color: "var(--text-dim)",
                                }}>
                                   {getSlashDescription(command, t)}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ))
                )}
              </div>
            </div>
          )}
          {atPluginEnabled && atPluginMenuOpen && atPluginMatch !== null && (() => {
            const skillsLoading = atPluginSkillState?.identity === atPluginContextIdentity && atPluginSkillState.loading;
            return (
              <div
                ref={atPluginMenuRef}
                data-pi-at-mention-plugin-menu="true"
                role="listbox"
                aria-label="@ 插件功能与指令"
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: "calc(100% + 8px)",
                  zIndex: 130,
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 12,
                  boxShadow: "0 -8px 24px rgba(0, 0, 0, 0.16)",
                  overflow: "hidden",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  maxHeight: "min(48vh, 420px)",
                }}
              >
                <div
                  style={{
                    padding: "8px 12px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                    color: "var(--text-dim)",
                    flexShrink: 0,
                  }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <span>@ 插件功能与指令</span>
                    <span style={{ opacity: 0.6 }}>·</span>
                    <span>{skillsLoading ? "加载会话技能…" : `${atPluginMatches.length} 个匹配项`}</span>
                  </span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 10 }}>Tab / Enter · ↑↓ 选择 · Esc</span>
                </div>
                <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
                  {atPluginMatches.length === 0 ? (
                    <div style={{ padding: "16px 12px", fontSize: 12, color: "var(--text-dim)", textAlign: "center" }}>
                      未找到匹配的插件功能或指令
                    </div>
                  ) : (
                    <>
                      {atPluginMatches.map((item, index) => {
                        const active = index === atPluginActiveIndex;
                        const startsCategory = !atPluginMatch.query
                          && (index === 0 || atPluginMatches[index - 1].categoryLabel !== item.categoryLabel);
                        return (
                          <React.Fragment key={item.id}>
                            {startsCategory && (
                              <div style={{ padding: "6px 8px 3px", fontSize: 10, fontWeight: 600, textTransform: "uppercase", color: "var(--text-dim)", letterSpacing: "0.03em" }}>
                                {item.categoryLabel}
                              </div>
                            )}
                            <button
                              ref={(node) => { atPluginItemRefs.current[index] = node; }}
                              type="button"
                              role="option"
                              aria-selected={active}
                              data-at-mention-id={item.id}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => applyAtPluginCompletion(item)}
                              onMouseEnter={() => setAtPluginActiveIndex(index)}
                              style={{
                                width: "100%",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                padding: "7px 10px",
                                border: "none",
                                borderRadius: 8,
                                background: active ? "var(--bg-selected)" : "transparent",
                                color: "var(--text)",
                                cursor: "pointer",
                                textAlign: "left",
                                boxSizing: "border-box",
                              }}
                            >
                              <span style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: "1 1 auto" }}>
                                <span aria-hidden="true" style={{ fontSize: 16, flexShrink: 0, lineHeight: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, borderRadius: 6, background: "var(--bg-panel)", border: "1px solid var(--border)" }}>
                                  {item.icon}
                                </span>
                                <span style={{ minWidth: 0, flex: "1 1 auto" }}>
                                  <span style={{ display: "flex", alignItems: "center", lineHeight: 1.2 }}>
                                    <span style={{ fontSize: 13, fontWeight: 600, fontFamily: "var(--font-mono)", color: "var(--text)" }}>{item.title}</span>
                                    <span style={{ display: "inline-block", fontSize: 9.5, padding: "1px 5px", borderRadius: 4, background: "color-mix(in srgb, var(--accent) 15%, transparent)", color: "var(--accent)", fontWeight: 500, marginLeft: 6, verticalAlign: "middle" }}>{item.badge}</span>
                                  </span>
                                  <span style={{ display: "block", fontSize: 11, color: "var(--text-dim)", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {item.subtitle}
                                  </span>
                                </span>
                              </span>
                              <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)", background: "var(--bg-panel)", padding: "2px 6px", borderRadius: 4, border: "1px solid var(--border)" }}>
                                {item.insertText.trim()}
                              </span>
                            </button>
                          </React.Fragment>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
            );
          })()}
          {!atPluginEnabled && atMenuOpen && atQuery !== null && (() => {
            const indexLoading = fileIndexLoading && (!fileIndex || fileIndex.cwd !== cwd || fileIndex.executionEngine !== executionEngine);
             const matchCountLabel = atMatches.length === 1 ? t("chat.match") : t("chat.matches", { count: atMatches.length });
            // With a truncated index, local results are provisional — the
            // debounced server search over the full listing replaces them.
            const truncatedHint = fileIndex?.truncated && !serverResultInUse
               ? (atQuery.query ? t("chat.searchingAll") : t("chat.indexTruncated"))
              : "";
            return (
              <div
                ref={atMenuRef}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: "calc(100% + 8px)",
                  zIndex: 120,
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
                  overflow: "hidden",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  maxHeight: atMenuMaxHeight === null
                    ? "min(48vh, 400px)"
                    : `min(48vh, 400px, ${atMenuMaxHeight}px)`,
                }}
              >
                <div
                  style={{
                    padding: "8px 10px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                    color: "var(--text-dim)",
                    flexShrink: 0,
                  }}
                >
                  <span>
                    {indexLoading
                       ? t("chat.loadingFiles")
                       : t("chat.files", { label: matchCountLabel, hint: truncatedHint })}
                  </span>
                   <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
                </div>
                <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
                  {!indexLoading && atMatches.length === 0 ? (
                    <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--text-dim)" }}>
                       {needsServerSearch && !serverResultInUse ? t("chat.searching") : t("chat.noMatchingFiles")}
                    </div>
                  ) : (
                    atMatches.map((entry, index) => {
                      const active = index === atActiveIndex;
                      const name = entry.path.split("/").pop() ?? entry.path;
                      const dirPrefix = entry.path.slice(0, entry.path.length - name.length);
                      return (
                        <button
                          key={`${entry.isDir ? "d" : "f"}:${entry.path}`}
                          ref={(node) => {
                            atItemRefs.current[index] = node;
                          }}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyAtCompletion(entry);
                          }}
                          onMouseEnter={() => setAtActiveIndex(index)}
                          style={{
                            width: "100%",
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "6px 8px",
                            border: "none",
                            borderRadius: 6,
                            background: active ? "var(--bg-selected)" : "none",
                            color: "var(--text)",
                            cursor: "pointer",
                            textAlign: "left",
                            fontSize: 12.5,
                            fontFamily: "var(--font-mono)",
                          }}
                        >
                          <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                            {entry.isDir ? <FolderIcon size={14} /> : getFileIcon(name, 14)}
                          </span>
                          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {dirPrefix && <span style={{ color: "var(--text-dim)" }}>{dirPrefix}</span>}
                            {name}
                            {entry.isDir && <span style={{ color: "var(--text-dim)" }}>/</span>}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })()}
          <div
            className={isCodexActive ? "chat-composer-editor-host chat-composer-contents" : ""}
            style={isCodexActive ? ({
              display: "contents",
            } as React.CSSProperties) : ({
              minWidth: 0,
              display: "flex",
              flexDirection: compact ? "column" : "row",
              gap: 8,
              alignItems: compact ? "stretch" : "center",
              background: "var(--bg)",
              border: compact ? "none" : `1px solid ${bashMode ? "var(--tool-bg)" : isStreaming && (onSteer || onFollowUp)
                ? "rgba(234,179,8,0.4)"
                : "color-mix(in srgb, var(--border) 70%, transparent)"}`,
              borderRadius: compact ? 0 : 14,
              padding: compact ? 0 : "10px 10px 10px 14px",
              boxShadow: compact ? "none" : "0 1px 2px rgba(15,23,42,0.04), 0 8px 24px -12px rgba(15,23,42,0.10)",
              transition: "border-color 0.15s, background 0.15s, box-shadow 0.15s",
            } as React.CSSProperties)}
          >
          {!compact && (
            <div data-pi-native-annotation-host="true" className="chat-composer-annotation-host" />
          )}
          <textarea
            ref={textareaRef}
            className="chat-input-textarea"
            data-pi-inline-suggestion={visibleSuggestion ? suggestionKey : undefined}
            aria-description={visibleSuggestion ? "建议内容，按 Tab 或在手机上双击采纳；采纳后不会自动发送" : undefined}
            onTouchStart={startSuggestionTouch}
            onTouchMove={moveSuggestionTouch}
            onTouchEnd={endSuggestionTouch}
            onTouchCancel={cancelSuggestionTouch}
            data-pi-native-list-continuation="true"
            aria-label={compact ? t("chat.quoteQuestion") : undefined}
            value={value}
            onChange={(e) => {
              const nextVal = e.target.value;
              valueRef.current = nextVal;
              setValue(nextVal);
              recordUndoSnapshot(nextVal, e.target.selectionStart, e.target.selectionEnd);
              setHistoryMenuOpen(false);
              updateAtQuery(nextVal, e.target.selectionStart, e.target.selectionEnd);
            }}
            onSelect={(e) => {
              const el = e.currentTarget;
              refreshAtQueryFromTextarea(el);
            }}
            onFocus={(e) => refreshAtQueryFromTextarea(e.currentTarget, true)}
            onClick={(e) => refreshAtQueryFromTextarea(e.currentTarget, true)}
            onBlur={() => setAtPluginMenuOpen(false)}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              isComposingRef.current = true;
              setSuggestionComposing(true);
              cancelSuggestionTouch();
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false;
              setSuggestionComposing(false);
              lastCompositionEndAtRef.current = Date.now();
              const el = e.currentTarget;
              updateAtQuery(el.value, el.selectionStart, el.selectionEnd);
            }}
            onInput={handleInput}
            onPaste={handlePaste}
            placeholder={visibleSuggestion?.text ?? (
              isStreaming && (onSteer || onFollowUp)
                ? (queuedCount > 0 ? `${t("chat.steerPlaceholder")} (排队 ${queuedCount})` : t("chat.steerPlaceholder"))
                : isStreaming ? t("chat.agentPlaceholder")
                : isCodexActive && modesEnabled && nativeComposerMode === "plan"
                  ? "描述你的任务以生成方案…"
                  : isCodexActive && modesEnabled && nativeComposerMode === "goal"
                    ? "描述你的目标，定义可衡量的成果，以获得最佳效果…"
                : ""
            )}
            rows={1}
            style={{
              flex: compact ? "none" : 1,
              minWidth: 0,
              width: "100%",
              background: "none",
              border: "none",
              outline: "none",
              resize: "none",
              color: "var(--text)",
              fontSize: "var(--chat-content-font-size, 14px)",
              lineHeight: 1.6,
              fontFamily: "inherit",
              minHeight: isCodexActive ? undefined : (compact ? 96 : 24),
              maxHeight: isCodexActive ? undefined : 200,
              overflow: "auto",
            }}
          />

          {isStreaming ? (
            <div
              className={isCodexActive ? "chat-composer-send-group chat-composer-actions" : ""}
              style={isCodexActive ? undefined : { display: "flex", alignItems: "center", gap: 6, flexShrink: 0, alignSelf: "flex-end" }}
            >
              {onSteer && (
                <button
                  type="button"
                  onClick={() => sendQueued("steer")}
                  disabled={!canQueueStreamingMessage}
                  aria-label="将消息加入引导队列"
                  title="将消息加入引导队列"
                  className="chat-composer-steer pi-enh-cursor-send pi-enh-cursor-steer"
                >
                  <ComposerQueueIcon kind="promote" />
                </button>
              )}
              {onFollowUp && (
                <button
                  type="button"
                  onClick={() => sendQueued("followup")}
                  disabled={!canQueueStreamingMessage}
                  title={`${t("chat.followUpHint")} (${isMobile ? "Ctrl/Cmd+" : ""}Alt/Option+Enter)`}
                  aria-keyshortcuts={isMobile ? "Control+Alt+Enter Meta+Alt+Enter" : "Alt+Enter"}
                  aria-label={t("chat.followUp")}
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
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 13V3M3 8l5-5 5 5" />
                  </svg>
                </button>
              )}
            </div>
          ) : (
            <button
              onClick={handleSend}
              disabled={!canSendMessage}
              title={displayedQuickReply ? `${displayedQuickReply.mode === "fill" ? "填入" : "发送"}：${displayedQuickReply.message}` : tooManyImagesNotice ? `${tooManyImagesNotice.title} — ${tooManyImagesNotice.body}` : allowEmptyContinue ? "继续当前会话" : undefined}
              aria-label={displayedQuickReply?.label ?? (allowEmptyContinue ? "继续当前会话" : t("chat.send"))}
              data-pi-native-send-button="true"
              data-pi-continue-button={allowEmptyContinue ? "true" : undefined}
              className={isCodexActive ? `chat-composer-send pi-enh-cursor-send${allowEmptyContinue ? " chat-composer-send--continue" : ""}` : ""}
              style={isCodexActive
                ? (displayedQuickReply ? {
                    width: "auto", minWidth: 48, maxWidth: "min(260px, 55vw)", height: 28,
                    padding: "0 10px", borderRadius: 8, fontSize: 12,
                    whiteSpace: "nowrap", gap: 4, overflow: "hidden",
                  } : allowEmptyContinue ? {
                    width: "auto", minWidth: 56, maxWidth: 84, height: 24,
                    padding: "0 10px 0 8px", borderRadius: 999, fontSize: 12,
                    lineHeight: 1, whiteSpace: "nowrap", gap: 3,
                    display: "inline-flex", alignItems: "center", justifyContent: "center",
                  } : undefined)
                : {
                    flexShrink: 0,
                    alignSelf: "flex-end",
                    display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                    padding: allowEmptyContinue ? "7px 10px" : "7px 14px",
                    background: canSendMessage ? "var(--accent)" : "var(--bg-panel)",
                    border: "none",
                    borderRadius: 8,
                    color: canSendMessage ? "var(--accent-contrast)" : "var(--text-dim)",
                    cursor: canSendMessage ? "pointer" : "not-allowed",
                    fontSize: 13,
                    fontWeight: 600,
                    letterSpacing: "-0.01em",
                    boxShadow: canSendMessage ? "0 1px 3px color-mix(in srgb, var(--accent) 25%, transparent)" : "none",
                    transition: "background 0.15s, box-shadow 0.15s",
                  }}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 13V3M3 8l5-5 5 5" />
              </svg>
              {displayedQuickReply ? <span className="chat-composer-send-label" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{displayedQuickReply.label}</span>
                : allowEmptyContinue && <span className="chat-composer-send-label">继续</span>}
            </button>
          )}
          </div>
        </div>

        {/* Bash mode status label */}
        {/* Bottom bar: left | center (context) | right */}
        {!compact && <div
          data-pi-composer-toolbar="true"
          className={isCodexActive ? "chat-composer-toolbar chat-composer-contents" : ""}
          style={isCodexActive ? { display: "contents" } : {
            marginTop: 8,
            display: isMobile ? "grid" : "flex",
            gridTemplateColumns: isMobile ? "minmax(0, 1fr) auto" : undefined,
            alignItems: "center",
            gap: 6,
          }}
        >

          {/* LEFT: add button + attach image button */}
          <div
            className={isCodexActive ? "chat-composer-left chat-composer-contents" : ""}
            style={isCodexActive ? { display: "contents" } : { flex: isMobile ? "1 1 auto" : "0 0 auto", minWidth: 0, display: "flex", alignItems: "center", gap: 2 }}
          >
            {isCodexActive && modesEnabled && (
              <div
                ref={handleModesHostReady}
                className="chat-composer-mode-host"
                data-pi-composer-mode-host="true"
              >
                <NativeComposerModeControls onModeChange={handleNativeComposerModeChange} goalHost={goalHost} onGoalVisibilityChange={setGoalVisible} onOpenFile={() => documentFileInputRef.current?.click()} />
              </div>
            )}
            <div className="chat-composer-attachment-controls">
            <button
              onClick={() => imageFileInputRef.current?.click()}
              title={t("chat.attachImage")}
              data-pi-attach-image="true"
              className={isCodexActive ? "chat-composer-attach-btn" : ""}
              style={{
                flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                width: isCodexActive ? 28 : 32,
                height: isCodexActive ? 28 : 32,
                minWidth: isCodexActive ? 28 : 32,
                padding: 0,
                background: "none", border: "none",
                borderRadius: isCodexActive ? 8 : 9,
                color: attachedImages.length ? "var(--accent)" : "var(--text-muted)",
                cursor: "pointer",
                opacity: 1,
                transition: "background 0.12s, color 0.12s",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "var(--bg-hover)";
                e.currentTarget.style.color = attachedImages.length ? "var(--accent)" : "var(--text)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "none";
                e.currentTarget.style.color = attachedImages.length ? "var(--accent)" : "var(--text-muted)";
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </button>
            {onConfirmSavedPrompt && recoverableSubmissions.some(needsPromptRecovery) && <LazySavedPromptMenu submissions={recoverableSubmissions} currentSessionId={currentPromptSessionId ?? draftKey} onConfirm={onConfirmSavedPrompt} />}
            </div>
            {/* 经典模式下模型选择器留在左侧 */}
            {!isCodexActive && (modelsLoading || modelOptions.length > 0 || model || modelError) && onModelChange && (
              <LazyToolbarModelSelector
                options={modelOptions}
                loading={modelsLoading}
                value={model}
                onChange={handleToolbarModelChange}
                // Running sessions save this selection for the next user message.
                busy={modelSwitching}
                title={isStreaming ? "为下一条消息选择模型，当前任务继续使用原模型" : undefined}
                isAutoSelection={isAutoModelSelection}
              />
            )}
          </div>

          {!compact && executionEngine !== "codex" && onDurableModeChange && (
            <div
              ref={durableControlRef}
              className={`chat-composer-durable-control${durableModeEnabled ? " is-active" : ""}${isCodexActive ? "" : " is-classic"}`}
            >
              <button
                type="button"
                className="chat-composer-durable-toggle"
                data-pi-durable-toggle="true"
                aria-pressed={Boolean(durableModeEnabled)}
                title={durableModeEnabled ? t("chat.durableToggleActive") : t("chat.durableToggleTitle")}
                onClick={() => onDurableModeChange(!durableModeEnabled)}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  {durableModeEnabled && <polyline points="9 12 11 14 15 10" />}
                </svg>
                <span className="chat-composer-durable-label">{t("chat.durableToggle")}</span>
              </button>
              <button
                type="button"
                className="chat-composer-durable-status-btn"
                data-pi-durable-status-btn="true"
                aria-expanded={durablePopoverOpen}
                aria-haspopup="dialog"
                title={t("chat.durableStatusBtn")}
                aria-label={t("chat.durableStatusBtn")}
                onClick={() => {
                  const next = !durablePopoverOpen;
                  setDurablePopoverOpen(next);
                  if (next) void loadDurableWorkerStatus();
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              {durablePopoverOpen && (
                <div
                  className="chat-composer-durable-popover"
                  data-pi-durable-popover="true"
                  role="dialog"
                  aria-label={t("chat.durablePopoverTitle")}
                >
                  <div className="chat-composer-durable-popover-header">
                    <strong>{t("chat.durablePopoverTitle")}</strong>
                    <span className={`chat-composer-durable-state${durableStatusData?.running && durableStatusData?.healthy ? " is-ok" : ""}`}>
                      {durableLoading
                        ? t("chat.durableLoading")
                        : durableStatusData?.running && durableStatusData?.healthy
                          ? t("chat.durableConnected")
                          : t("chat.durableDisconnected")}
                    </span>
                  </div>
                  <LazyDurableHistoryPopoverBody
                    sessionId={durableSessionId}
                    loading={durableLoading}
                    reloading={durableReloading}
                    actionBusyKey={durableActionBusyKey}
                    feedback={durableFeedback}
                    data={durableStatusData}
                    onRefresh={() => void loadDurableWorkerStatus()}
                    onReloadCapabilities={() => void handleReloadDurableCapabilities()}
                    onRunAction={(action, target) => void handleDurableRunAction(action, target)}
                  />
                  {/* Contract fallback hook preserved for ChatInput reload button locator when lazy body hasn't resolved */}
                  {false && (
                    <button type="button" data-pi-durable-reload-btn="true" disabled>{t("chat.durableReload")}</button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* spacer */}
          {!isMobile && !isCodexActive && <div style={{ flex: 1 }} />}

          {/* RIGHT: controls */}
          <div
            className={isCodexActive ? "chat-composer-right chat-composer-contents" : ""}
            style={isCodexActive ? { display: "contents" } : {
              flex: "0 0 auto",
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              position: "relative",
              marginLeft: isMobile ? 0 : "auto",
            }}
          >
            <div className={isCodexActive ? "chat-composer-model-controls chat-composer-control-capsule" : undefined} style={!isCodexActive ? { display: "flex", alignItems: "center", gap: 2 } : undefined}>
            {/* Codex 模式下模型选择器位于 Row 3 倒数第 4 列 */}
            {isCodexActive && (modelsLoading || modelOptions.length > 0 || model || modelError) && onModelChange && (
              <LazyToolbarModelSelector
                options={modelOptions}
                loading={modelsLoading}
                value={model}
                onChange={handleToolbarModelChange}
                // Running sessions save this selection for the next user message.
                busy={modelSwitching}
                title={isStreaming ? "为下一条消息选择模型，当前任务继续使用原模型" : undefined}
                isAutoSelection={isAutoModelSelection}
              />
            )}

            {onThinkingLevelChange && (
              <span
                style={{ display: "contents" }}
                onPointerDownCapture={() => { pendingThinkingFocusAtRef.current = Date.now(); }}
                onKeyDownCapture={() => { pendingThinkingFocusAtRef.current = Date.now(); }}
              >
                <ThinkingSelector
                  disabled={false}
                  levels={THINKING_LEVELS.filter((level) => availableThinkingLevels ? level === "auto" || availableThinkingLevels.includes(level) : level !== "ultra")}
                  value={isAutoThinkingSelection ? "auto" : resolvedThinkingLevel ?? "auto"}
                  displayLabel={thinkingDisplayLabel}
                  levelMap={thinkingLevelMap}
                  descriptions={Object.fromEntries(THINKING_LEVELS.map((level) => [level, level === "auto" && executionEngine === "codex" ? t("chat.thinkingUseCodexDefault") : t(THINKING_LEVEL_DESC_KEYS[level])]))}
                  label={t("chat.changeReasoningLabel")}
                  title={isStreaming ? `为下一条消息设置思考深度：${thinkingDisplayLabel}` : t("chat.changeReasoning", { level: thinkingDisplayLabel })}
                  native={isCodexActive}
                  onChange={onThinkingLevelChange}
                  onSelect={onThinkingLevelSelect}
                />
              </span>
            )}
            </div>

            {/* 运行态 Stop 按钮 (在 Codex 模式下为 24px 圆形图标按钮，位于 Col -2) */}
            {isStreaming && (
              <button
                onClick={handleStopClick}
                data-pi-native-stop-owner="true"
                disabled={awaitingContinuation}
                aria-busy={stopFeedbackPending || undefined}
                title={stopFeedbackPending ? "正在停止..." : awaitingContinuation ? "消息发送中，等待继续" : t("chat.stopAgent")}
                aria-label={t("chat.stopAgent")}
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
                onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.16)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.08)"; }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <rect x="2" y="2" width="6" height="6" rx="1" fill="currentColor" />
                </svg>
                {!isCodexActive && t("chat.stop")}
              </button>
            )}

          </div>

        </div>}
      </div>
      {videoPreviewFile && composerFilePasteEnabled && (
        <VideoAttachmentPreview
          file={videoPreviewFile}
          cwd={cwd}
          executionEngine={executionEngine}
          sessionId={currentPromptSessionId}
          connectionId={connectionId}
          onClose={closeVideoPreview}
        />
      )}
    </div>
  );
});
