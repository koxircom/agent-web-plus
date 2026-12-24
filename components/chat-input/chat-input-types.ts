import type React from "react";
import type { BuiltinSlashCommandResult, CodexServiceTier, CompactResultInfo, EngineModeOption, QueuedMessages, SlashCommandInfo } from "@/hooks/useAgentSession";
import type { ChatDraftFile, ChatDraftImage, ComposerFileRecovery } from "@/lib/draft-store";
import type { InlineSuggestion } from "@/lib/inline-suggestion";
import type { PendingPromptSubmission, PromptSubmissionPreviewIdentity } from "@/lib/prompt-submissions";
import type { RecalledPromptRestoration } from "@/lib/queue-recall-client";
import type { ToolPreset } from "@/lib/tool-presets";
import type { DeliveredUserMessage } from "@/lib/composer-queue-identity";
import type { ComposerQueueImageAttachment } from "@/components/ComposerQueue";
import type { UserMessage } from "@/lib/types";

export interface PendingImageItem {
  id: string;
  previewUrl: string;
  progress: number; // 0..100
}

export interface PendingImageOwnerEntry {
  key: string | undefined;
  count: number;
  items?: PendingImageItem[];
}

export interface AttachedImage {
  data: string;   // base64, no prefix
  mimeType: string;
  previewUrl: string; // object URL for display
  /** Transient client-only metadata for closing the circular loading ring smoothly. */
  justCompletedAt?: number;
  initialRingProgress?: number;
}

export interface Props {
  onSend: (message: string, images?: AttachedImage[], recovery?: ComposerFileRecovery) => void;
  onAbort: () => void;
  onSteer?: (message: string, images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => void | boolean | Promise<void | boolean>;
  onFollowUp?: (message: string, images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => void | boolean | Promise<void | boolean>;
  onPromptWithStreamingBehavior?: (message: string, behavior: "steer" | "followUp", images?: AttachedImage[], onRegistered?: (identity: PromptSubmissionPreviewIdentity) => void, recovery?: ComposerFileRecovery) => void | boolean | Promise<void | boolean>;
  isStreaming: boolean;
  isToolBusy?: boolean;
  isStopping?: boolean;
  awaitingContinuation?: boolean;
  executionEngine?: "pi" | "codex" | "acp";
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
  /**
   * An extension's dialog, panel or claimed web card waits on the person. Esc does not stop the
   * run meanwhile: as in pi's TUI, where the extension's UI holds the keys, Esc is that UI's. A
   * waiting card sits in the transcript, so unlike `extensionUiOpen` it leaves the menus alone.
   */
  extensionUiWaiting?: boolean;
  model?: { provider: string; modelId: string } | null;
  isAutoModelSelection?: boolean;
  modelNames?: Record<string, string>;
  modelList?: { id: string; name: string; provider: string; input?: string[] }[];
  modelError?: string | null;
  modelsLoading?: boolean;
  /** Diagnostics from resolving `enabledModels`, e.g. a pattern that matched nothing. */
  onModelChange?: (provider: string, modelId: string) => void;
  modelSwitching?: boolean;
  contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null; postCompaction?: boolean; compactedFromTokens?: number | null; isEstimate?: boolean } | null;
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
  thinkingDefaultEngine?: "pi" | "codex" | "acp";
  thinkingLevel?: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
  /** New session has not committed a thinking level; the button still shows the resolved default. */
  isAutoThinkingSelection?: boolean;
  onThinkingLevelChange?: (level: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra") => void;
  onThinkingLevelSelect?: (level: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra") => void;
  availableThinkingLevels?: string[] | null;
  thinkingLevelMap?: Record<string, string | null> | null;
  engineModeId?: string;
  availableEngineModes?: EngineModeOption[];
  onEngineModeChange?: (modeId: string) => void;
  serviceTier?: CodexServiceTier;
  onServiceTierChange?: (tier: CodexServiceTier) => void;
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
  onDiscardSavedPrompt?: (submission: PendingPromptSubmission) => void;
  deliveredRequestIds?: readonly string[];
  deliveredUserMessages?: ReadonlyArray<DeliveredUserMessage>;
  onSendNow?: (text: string, images?: ComposerQueueImageAttachment[]) => void | Promise<void>;
  onRecallQueue?: () => void;
  onRestoreRecall?: (payload: RecalledPromptRestoration) => Promise<boolean>;
  onQueuePreviewChange?: (identity: PromptSubmissionPreviewIdentity | null) => void;
  slashCommands?: SlashCommandInfo[];
  slashCommandsLoading?: boolean;
  onLoadSlashCommands?: () => Promise<SlashCommandInfo[]> | SlashCommandInfo[];
  onGetArgumentCompletions?: (name: string, prefix: string, signal: AbortSignal) => Promise<Array<{ value: string; label: string; description?: string }> | null>;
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
  addSessionReference: (reference: import("@/lib/session-reference-target").SessionReferenceTarget) => void;
  insertIfEmpty: (text: string) => void;
  replaceMessage: (message: UserMessage) => void;
  persistDraftNow: () => boolean;
  prependText: (text: string) => void;
  addImages: (files: File[]) => void;
  addHistoryImage: (file: File, signal: AbortSignal) => Promise<boolean>;
  appendAttachedImage: (image: { data: string; mimeType: string; previewUrl?: string }) => boolean;
  replaceAttachedImage: (index: number, expectedImage: AttachedImage, replacement: { data: string; mimeType: string; previewUrl?: string }) => boolean;
  mergeExternalDraft: (draft: import("@/lib/draft-store").ChatDraft) => boolean;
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


export type { NativeComposerContext, NativeComposerContextApi };
