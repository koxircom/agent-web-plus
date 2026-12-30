"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { queueBackupPresentation } from "@/lib/queue-backup-presentation";
import { discardPromptSubmission, releasePromptSubmission, type PendingPromptSubmission } from "@/lib/prompt-submissions";
import { recallPendingPrompt } from "@/lib/composer-queue-client";
import {
  isDeliveredTextReconciled,
  markDeliveredTextReconciled,
  selectVisibleRetainedSubmissions,
  type DeliveredUserMessage,
} from "@/lib/composer-queue-identity";
import {
  isRunningQueueRow,
  MAX_INLINE_QUEUE_ACTIONS,
  resolveQueueRowActions,
  splitQueueRowActions,
  type QueueRowAction,
} from "@/lib/composer-queue-actions";
import type { QueuedMessages } from "@/hooks/useAgentSession";
import { isQueueIdentityRecalled, markQueueIdentityRecalled, type RecalledPromptRestoration } from "@/lib/queue-recall-client";
import { isOptimisticSteerReconciled } from "@/lib/optimistic-steer-store";
import { useComposerQueueBridge } from "@/hooks/useComposerQueueBridge";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { calculateDragMetrics, optimisticReorder, type RowRectMetric } from "@/lib/composer-queue-drag";

type Entry = { kind: "steer" | "follow-up"; text: string; token?: string | null; requireToken?: boolean };
export type ComposerQueueImageAttachment = {
  data: string;
  mimeType: string;
  alt?: string;
  previewUrl?: string;
};
type Image = ComposerQueueImageAttachment;

export type ComposerQueueIconKind = "more" | "delete" | "promote" | "sort" | "edit" | "undo" | "stop" | "send";

export interface ComposerQueueProps {
  retainedSubmissions?: PendingPromptSubmission[];
  deliveredRequestIds?: readonly string[];
  deliveredUserMessages?: ReadonlyArray<DeliveredUserMessage>;
  isStreaming?: boolean;
  isToolBusy?: boolean;
  syncStatus?: "loading" | "ready" | "error";
  pending?: {
    previewKey?: string;
    kind: "steering" | "followUp";
    text: string;
    images: Image[];
    identity?: { requestId?: string | null } | null;
  } | null;
  pendingPreviews?: Array<{
    previewKey?: string;
    kind: "steering" | "followUp";
    text: string;
    images: Image[];
    identity?: { requestId?: string | null } | null;
  }>;
  sessionId: string;
  executionEngine?: "pi" | "codex" | "acp";
  queuedMessages?: QueuedMessages | null;
  onRecallQueue?: () => void;
  onRestoreRecall?: (payload: RecalledPromptRestoration) => Promise<boolean>;
  onStop?: () => void;
  onSendNow?: (text: string, images?: ComposerQueueImageAttachment[]) => void | Promise<void>;
  goalVisible?: boolean;
  onGoalHostChange?: React.RefCallback<HTMLDivElement>;
}

export function ComposerQueueIcon({ kind }: { kind: ComposerQueueIconKind }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-queue-icon={kind}
    >
      {kind === "more" ? (
        <>
          <circle cx="5" cy="12" r=".9" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r=".9" fill="currentColor" stroke="none" />
          <circle cx="19" cy="12" r=".9" fill="currentColor" stroke="none" />
        </>
      ) : kind === "delete" ? (
        <>
          <path d="M4 7h16" />
          <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
          <path d="M6.5 7 7.3 19.2A1.8 1.8 0 0 0 9.1 21h5.8a1.8 1.8 0 0 0 1.8-1.8L17.5 7" />
          <path d="M10 11v6" />
          <path d="M14 11v6" />
        </>
      ) : kind === "undo" ? (
        <>
          <path d="M9 14 4 9l5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
        </>
      ) : kind === "stop" ? (
        <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" fill="currentColor" stroke="none" />
      ) : kind === "send" || kind === "promote" ? (
        <>
          <path d="M5 12h14" />
          <path d="m13 6 6 6-6 6" />
        </>
      ) : kind === "edit" ? (
        <path d="m15 4 5 5M4 20l5-1L20 8a3.5 3.5 0 0 0-5-5L4 15Z" />
      ) : (
        <path d="M4 4v14h15m-4-4 4 4-4 4M9 6h10M9 11h6" />
      )}
    </svg>
  );
}

const QueueIcon = ComposerQueueIcon;

function normalizeImagesForSend(images: readonly Image[]): ComposerQueueImageAttachment[] | undefined {
  if (!images.length) return undefined;
  return images.map((img) => ({
    data: img.data,
    mimeType: img.mimeType,
    ...(img.alt ? { alt: img.alt } : {}),
    previewUrl: img.previewUrl || `data:${img.mimeType};base64,${img.data}`,
  }));
}

/**
 * Queue nodes belong to React from their first paint to consumption.
 * Queue actions and attachment data communicate through native hook/service,
 * without DOM script bridging or global custom events.
 */
export function ComposerQueue({
  sessionId,
  executionEngine = "pi",
  queuedMessages,
  onRecallQueue,
  onRestoreRecall,
  onStop,
  onSendNow,
  pending,
  pendingPreviews,
  syncStatus = "ready",
  isStreaming = true,
  isToolBusy = false,
  retainedSubmissions = [],
  deliveredRequestIds = [],
  deliveredUserMessages,
  goalVisible = false,
  onGoalHostChange,
}: ComposerQueueProps) {
  const host = useRef<HTMLElement>(null);
  const queueHeightRef = useRef(180);
  const queueResizer = useResizablePanel({
    ariaLabel: "调整排队消息高度",
    axis: "vertical",
    cssVariable: "--queue-max-height",
    defaultWidth: 180,
    getDefaultWidth: () => 180,
    getInitialDragWidth: () => listRef.current?.getBoundingClientRect().height ?? queueHeightRef.current,
    getMaxWidth: () => {
      const vh = typeof window !== "undefined" ? (window.visualViewport?.height || window.innerHeight) : 800;
      return Math.max(180, Math.min(500, Math.floor(vh * 0.6)));
    },
    growthDirection: "up",
    maxWidth: 500,
    minWidth: 40,
    panelRef: host as unknown as React.MutableRefObject<HTMLElement | null>,
    storageKey: "pi-web:composer-queue-height",
    widthRef: queueHeightRef,
  });
  const rawEntries: Entry[] = useMemo(
    () => [
      ...(queuedMessages?.steering ?? []).map((text, index) => ({ kind: "steer" as const, text, token: queuedMessages?.queueTokens?.steering?.[index] ?? null, requireToken: executionEngine === "codex" || executionEngine === "acp" })),
      ...(queuedMessages?.followUp ?? []).map((text, index) => ({ kind: "follow-up" as const, text, token: queuedMessages?.queueTokens?.followUp?.[index] ?? null, requireToken: executionEngine === "codex" || executionEngine === "acp" })),
    ],
    [queuedMessages?.steering, queuedMessages?.followUp, queuedMessages?.queueTokens, executionEngine],
  );
  const rawNativeIds = useMemo(
    () => [
      ...(queuedMessages?.steering ?? []).map((_, i) => queuedMessages?.requestIds?.steering?.[i] ?? null),
      ...(queuedMessages?.followUp ?? []).map((_, i) => queuedMessages?.requestIds?.followUp?.[i] ?? null),
    ],
    [queuedMessages?.steering, queuedMessages?.followUp, queuedMessages?.requestIds],
  );
  // Keep all unconsumed steering and follow-up items in the queue tray as the single source of truth.
  const reconciledEntryPairs = rawEntries
    .map((entry, index) => ({ entry, requestId: rawNativeIds[index] ?? null }))
    .filter((pair) => !isQueueIdentityRecalled(sessionId, pair.entry.token, pair.requestId));
  const entries: Entry[] = reconciledEntryPairs.map((pair) => pair.entry);
  const nativeIds: (string | null)[] = reconciledEntryPairs.map((pair) => pair.requestId);
  const textReconciledIds: string[] = [];
  const backups = selectVisibleRetainedSubmissions({
    sessionId,
    retainedSubmissions,
    nativeRequestIds: rawNativeIds,
    deliveredRequestIds,
    deliveredUserMessages,
    optimistic: [],
    isRecalled: (token, requestId) => isQueueIdentityRecalled(sessionId, token, requestId),
    isReconciled: (requestId) =>
      isOptimisticSteerReconciled(sessionId, requestId) ||
      isDeliveredTextReconciled(sessionId, requestId),
    reconciledOut: textReconciledIds,
  });
  const retainedSubmissionsRef = useRef(retainedSubmissions);
  retainedSubmissionsRef.current = retainedSubmissions;
  const textReconciledKey = textReconciledIds.join("|");
  useEffect(() => {
    if (!textReconciledKey) return;
    const currentRetained = retainedSubmissionsRef.current;
    for (const reqId of textReconciledKey.split("|")) {
      markDeliveredTextReconciled(sessionId, reqId);
      const matched = currentRetained.find((row) => row.sessionId === sessionId && row.requestId === reqId);
      releasePromptSubmission(reqId, sessionId, matched?.clientAttemptId);
    }
  }, [sessionId, textReconciledKey]);
  const rawPendingItems = [
    ...(pendingPreviews ?? []),
    ...(pending ? [pending] : []),
  ];
  const seenPendingKeys = new Set<string>();
  const visiblePendings = rawPendingItems.filter((item) => {
    if (!item || isQueueIdentityRecalled(sessionId, null, item.identity?.requestId)) return false;
    const dedupeKey = item.identity?.requestId
      ? `req:${item.identity.requestId}`
      : item.previewKey
        ? `key:${item.previewKey}`
        : `raw:${item.kind}:${item.text}`;
    if (seenPendingKeys.has(dedupeKey)) return false;
    seenPendingKeys.add(dedupeKey);
    return true;
  });
  const previewKeyByRequestIdRef = useRef<{ sessionId: string; map: Map<string, string> }>({
    sessionId,
    map: new Map(),
  });
  if (previewKeyByRequestIdRef.current.sessionId !== sessionId) {
    previewKeyByRequestIdRef.current = { sessionId, map: new Map() };
  }
  const previewKeyMap = previewKeyByRequestIdRef.current.map;
  for (const visiblePending of visiblePendings) {
    if (visiblePending.previewKey && visiblePending.identity?.requestId) {
      previewKeyMap.set(visiblePending.identity.requestId, visiblePending.previewKey);
      while (previewKeyMap.size > 64) {
        const oldest = previewKeyMap.keys().next().value;
        if (oldest === undefined) break;
        previewKeyMap.delete(oldest);
      }
    }
  }
  const rows = [
    ...entries.map((entry, index) => ({
      ...entry,
      pending: false,
      backup: undefined as PendingPromptSubmission | undefined,
      requestId: nativeIds[index],
      previewKey: undefined as string | undefined,
      pendingImages: undefined as Image[] | undefined,
    })),
    ...backups.map((row) => ({
      kind: row.streamingBehavior === "steer" ? ("steer" as const) : ("follow-up" as const),
      text: row.message,
      pending: true,
      backup: row,
      requestId: row.requestId,
      previewKey: undefined as string | undefined,
      pendingImages: undefined as Image[] | undefined,
    })),
    ...visiblePendings.map((visiblePending) => ({
      kind: visiblePending.kind === "steering" ? ("steer" as const) : ("follow-up" as const),
      text: visiblePending.text,
      pending: true,
      backup: undefined,
      requestId: visiblePending.identity?.requestId ?? null,
      previewKey: visiblePending.previewKey,
      pendingImages: visiblePending.images,
    })),
  ];

  // Remember locally sent images by requestId within the active session so
  // pending -> backup -> authoritative entry transitions never blink or re-download.
  const localKnownImagesRef = useRef<{ sessionId: string; map: Map<string, Image[]> }>({
    sessionId,
    map: new Map(),
  });
  const enteredQueueKeysRef = useRef<{ sessionId: string; initialized: boolean; seen: Set<string>; fresh: Set<string> }>({
    sessionId,
    initialized: false,
    seen: new Set(),
    fresh: new Set(),
  });
  if (enteredQueueKeysRef.current.sessionId !== sessionId) {
    enteredQueueKeysRef.current = { sessionId, initialized: false, seen: new Set(), fresh: new Set() };
  }
  useEffect(() => {
    enteredQueueKeysRef.current.initialized = true;
  }, [sessionId]);
  if (localKnownImagesRef.current.sessionId !== sessionId) {
    localKnownImagesRef.current = { sessionId, map: new Map() };
  }
  const knownImagesMap = localKnownImagesRef.current.map;
  for (const row of retainedSubmissions) {
    if (row.sessionId === sessionId && row.requestId && row.images && row.images.length > 0 && !knownImagesMap.has(row.requestId)) {
      knownImagesMap.set(row.requestId, row.images);
    }
  }
  for (const pendingItem of visiblePendings) {
    const pendingReqId = pendingItem.identity?.requestId;
    if (pendingReqId && pendingItem.images && pendingItem.images.length > 0 && !knownImagesMap.has(pendingReqId)) {
      knownImagesMap.set(pendingReqId, pendingItem.images);
    }
  }
  while (knownImagesMap.size > 30) {
    const oldest = knownImagesMap.keys().next().value;
    if (oldest === undefined) break;
    knownImagesMap.delete(oldest);
  }

  const actionsEnabled = syncStatus === "ready" && (executionEngine === "pi" || executionEngine === "codex" || executionEngine === "acp");
  const signature = JSON.stringify([sessionId, entries, nativeIds]);

  const [reorderError, setReorderError] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const backupBusyRef = useRef(false);
  const isRecoverableBackupRow = (backup?: PendingPromptSubmission): backup is PendingPromptSubmission =>
    Boolean(backup && (backup.status === "recalled" || backup.status === "unconfirmed" || backup.status === "uncertain"));
  const restoreLocalBackup = async (backup: PendingPromptSubmission) => {
    if (!onRestoreRecall) throw new Error("草稿恢复入口暂不可用，原文已保留");
    const restored = await onRestoreRecall({
      sessionId: backup.sessionId,
      targetDraftKey: backup.sessionId,
      entries: [
        {
          requestId: backup.requestId,
          ...(backup.clientAttemptId ? { clientAttemptId: backup.clientAttemptId } : {}),
          text: backup.message,
          images: backup.images,
        },
      ],
    });
    if (!restored) throw new Error("草稿恢复未确认，原文已保留");
    releasePromptSubmission(backup.requestId, backup.sessionId, backup.clientAttemptId);
  };
  const recallBackupEntry = async (backup: PendingPromptSubmission) => {
    if (backupBusyRef.current) return;
    backupBusyRef.current = true;
    setBackupBusy(true);
    setReorderError(null);
    try {
      await restoreLocalBackup(backup);
    } catch (err) {
      setReorderError((err as Error)?.message || "回填草稿失败，原文已保留");
    } finally {
      backupBusyRef.current = false;
      setBackupBusy(false);
    }
  };
  const undoBackupEntry = async (backup: PendingPromptSubmission) => {
    if (backupBusyRef.current) return;
    backupBusyRef.current = true;
    setBackupBusy(true);
    setReorderError(null);
    try {
      if (backup.status === "recalled") {
        await restoreLocalBackup(backup);
        return;
      }
      if (!backup.requestId) throw new Error("缺少排队消息标识，无法撤销");
      const result = await recallPendingPrompt({
        sessionId,
        requestId: backup.requestId,
        onRestoreRecall: async (payload) => {
          if (!onRestoreRecall) return false;
          return await onRestoreRecall(payload);
        },
      });
      if (result.recalled) {
        markQueueIdentityRecalled(sessionId, null, backup.requestId);
        releasePromptSubmission(backup.requestId, backup.sessionId, backup.clientAttemptId);
        return;
      }
      if (result.status === "already_loaded") {
        markQueueIdentityRecalled(sessionId, null, backup.requestId);
        releasePromptSubmission(backup.requestId, backup.sessionId, backup.clientAttemptId);
        setReorderError(result.reason || "消息已加载或完成，无法撤销");
        return;
      }
      if (result.status === "not_found" && (isRecoverableBackupRow(backup) || !isStreaming)) {
        await restoreLocalBackup(backup);
        return;
      }
      throw new Error(result.reason || "消息已加载或开始运行，无法撤销");
    } catch (err) {
      setReorderError((err as Error)?.message || "撤销失败，原文已保留");
    } finally {
      backupBusyRef.current = false;
      setBackupBusy(false);
    }
  };
  const undoPendingPreview = async (requestId?: string | null, text?: string, images?: Image[]) => {
    if (backupBusyRef.current) return;
    if (!requestId) {
      setReorderError("消息仍在发送确认中，暂时无法撤销，原文已保留");
      return;
    }
    backupBusyRef.current = true;
    setBackupBusy(true);
    setReorderError(null);
    try {
      const result = await recallPendingPrompt({
        sessionId,
        requestId,
        onRestoreRecall: async (payload) => {
          if (onRestoreRecall) return await onRestoreRecall(payload);
          return false;
        },
      });
      if (result.recalled) {
        markQueueIdentityRecalled(sessionId, null, requestId);
        return;
      }
      if (result.status === "not_found") {
        // The request may not have reached the server yet; never pretend it was
        // cancelled. Keep the row visible and the original retained locally.
        throw new Error("消息尚未入队确认，暂时无法撤销，原文已保留");
      }
      if (result.status === "already_loaded") {
        markQueueIdentityRecalled(sessionId, null, requestId);
        if (text) setReorderError(result.reason || "消息已加载，无法撤销");
        return;
      }
      throw new Error(result.reason || "消息已加载或开始运行，无法撤销");
    } catch (err) {
      setReorderError((err as Error)?.message || "撤销失败，原文已保留");
    } finally {
      backupBusyRef.current = false;
      setBackupBusy(false);
    }
  };
  const deletePendingPreview = async (requestId?: string | null) => {
    if (backupBusyRef.current) return;
    if (!requestId) {
      setReorderError("消息仍在发送确认中，暂时无法删除，原文已保留");
      return;
    }
    backupBusyRef.current = true;
    setBackupBusy(true);
    setReorderError(null);
    try {
      const result = await recallPendingPrompt({
        sessionId,
        requestId,
        onRestoreRecall: async () => true,
      });
      if (result.recalled) {
        markQueueIdentityRecalled(sessionId, null, requestId);
        if (!discardPromptSubmission(requestId, sessionId)) {
          releasePromptSubmission(requestId, sessionId);
        }
        return;
      }
      if (result.status === "already_loaded") {
        markQueueIdentityRecalled(sessionId, null, requestId);
        if (!discardPromptSubmission(requestId, sessionId)) {
          releasePromptSubmission(requestId, sessionId);
        }
        setReorderError(result.reason || "消息已加载，无法删除");
        return;
      }
      if (result.status === "not_found") {
        throw new Error("消息尚未入队确认，暂时无法删除，原文已保留");
      }
      throw new Error(result.reason || "消息已加载或开始运行，无法删除");
    } catch (err) {
      setReorderError((err as Error)?.message || "删除失败，原文已保留");
    } finally {
      backupBusyRef.current = false;
      setBackupBusy(false);
    }
  };

  // Direct native queue bridge without DOM events
  const bridge = useComposerQueueBridge({
    sessionId,
    entries,
    entryRequestIds: nativeIds,
    knownImagesByRequestId: knownImagesMap,
    signature,
    actionsEnabled,
    onRestoreRecall,
    onRecallQueue,
  });
  // Errors have one owner per operation and never enter the queue's flow.
  const errorMessage = (reorderError || bridge.errorMessage || "").trim();

  const [confirmation, setConfirmation] = useState<{ signature: string; index: number } | null>(null);
  const [menuConfirmDelete, setMenuConfirmDelete] = useState(false);
  const menuConfirmDeleteRef = useRef(false);
  menuConfirmDeleteRef.current = menuConfirmDelete;
  const menuConfirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hover, setHover] = useState<{ src: string; left: number; bottom: number; count: number } | null>(null);
  const [actionTooltip, setActionTooltip] = useState<{
    text: string;
    bottom: number;
    left?: number;
    right?: number;
    align: "center" | "left" | "right";
    anchor: HTMLElement;
  } | null>(null);
  const [gallery, setGallery] = useState<{
    items: Array<{ src: string; alt: string }>;
    index: number;
    triggerRef: React.RefObject<HTMLButtonElement | null>;
  } | null>(null);
  const [menu, setMenu] = useState<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPosition, setMenuPosition] = useState({ left: 0, top: 0 });

  // Optimistic order locking during RPC and awaiting authoritative signature
  const [pendingReorder, setPendingReorder] = useState<{
    fromIndex: number;
    targetIndex: number;
    initialSignature: string;
    expectedIds?: (string | null)[];
  } | null>(null);
  const currentPendingOpRef = useRef<{
    fromIndex: number;
    targetIndex: number;
    initialSignature: string;
    expectedIds?: (string | null)[];
  } | null>(null);
  const pendingReorderTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [dragView, setDragView] = useState<{
    index: number;
    target: number;
    offset: number;
    siblingOffsets: number[];
    dropLineTop: number | null;
    moved: boolean;
  } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dragFrame = useRef<number | null>(null);
  const activeCaptureRef = useRef<{ element: Element; pointerId: number } | null>(null);
  const multitouchCleanerRef = useRef<(() => void) | null>(null);
  const drag = useRef<{
    index: number;
    originalIndex: number;
    target: number;
    kind: "steer" | "follow-up";
    signature: string;
    pointerId: number;
    startY: number;
    startScrollTop: number;
    lastClientY: number;
    moved: boolean;
    slot: number;
    lastFrame: number;
    autoScrollDirection: -1 | 0 | 1;
    initialRowRects: (RowRectMetric | null)[];
  } | null>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const badgeRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isTooltipAnchorActive = (anchor: HTMLElement): boolean => {
    if (!anchor.isConnected || (anchor as HTMLButtonElement).disabled) return false;
    try {
      return anchor.matches(":hover") || anchor.matches(":focus-visible");
    } catch {
      return false;
    }
  };

  const showActionTooltip = (el: HTMLElement, text: string) => {
    if (typeof window === "undefined" || (el as HTMLButtonElement).disabled) return;
    const rect = el.getBoundingClientRect();
    const bottom = Math.max(8, window.innerHeight - rect.top + 8);
    const edgeGuard = Math.max(64, Math.min(180, text.length * 7));
    if (rect.right + edgeGuard > window.innerWidth) {
      setActionTooltip({
        text,
        bottom,
        right: Math.max(8, window.innerWidth - rect.right),
        align: "right",
        anchor: el,
      });
    } else if (rect.left < edgeGuard) {
      setActionTooltip({
        text,
        bottom,
        left: Math.max(8, rect.left),
        align: "left",
        anchor: el,
      });
    } else {
      setActionTooltip({
        text,
        bottom,
        left: rect.left + rect.width / 2,
        align: "center",
        anchor: el,
      });
    }
  };

  const tooltipHandlers = <T extends HTMLElement = HTMLButtonElement>(text: string) => ({
    onMouseEnter: (e: React.MouseEvent<T>) => {
      if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) return;
      showActionTooltip(e.currentTarget, text);
    },
    onMouseLeave: (e: React.MouseEvent<T>) => {
      const target = e.currentTarget;
      setActionTooltip((curr) => (curr?.anchor === target ? null : curr));
    },
    onFocus: (e: React.FocusEvent<T>) => {
      if (e.currentTarget.matches?.(":focus-visible")) {
        showActionTooltip(e.currentTarget, text);
      }
    },
    onBlur: (e: React.FocusEvent<T>) => {
      const target = e.currentTarget;
      setActionTooltip((curr) => (curr?.anchor === target ? null : curr));
    },
  });

  useEffect(() => {
    if (!confirmation) return;
    const clearConfirm = () => {
      if (confirmTimer.current) {
        clearTimeout(confirmTimer.current);
        confirmTimer.current = null;
      }
      setConfirmation(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".pi-enh-queue-delete-confirming")) return;
      clearConfirm();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      clearConfirm();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [confirmation]);

  useEffect(() => {
    setActionTooltip((curr) => {
      if (!curr) return null;
      if (!isTooltipAnchorActive(curr.anchor)) return null;
      if (curr.anchor.classList.contains("pi-enh-queue-delete-confirming")) return null;
      const nextText = curr.anchor.getAttribute("data-tooltip");
      if (!nextText) return null;
      return curr.text === nextText ? curr : { ...curr, text: nextText };
    });
  }, [confirmation]);

  useLayoutEffect(() => {
    if (!actionTooltip) return;
    const close = () => setActionTooltip(null);
    const handleScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !listRef.current?.contains(target) && !host.current?.contains(target)) return;
      close();
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && actionTooltip.anchor.contains(target)) return;
      close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", handleScroll, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", escape);
    };
  }, [actionTooltip]);

  const releaseOwnedCapture = (pointerId?: number) => {
    const cap = activeCaptureRef.current;
    if (cap && (pointerId === undefined || cap.pointerId === pointerId)) {
      activeCaptureRef.current = null;
      try {
        if (cap.element.hasPointerCapture(cap.pointerId)) {
          cap.element.releasePointerCapture(cap.pointerId);
        }
      } catch {}
    }
  };

  const endDrag = (clearPreview = true) => {
    if (multitouchCleanerRef.current) {
      multitouchCleanerRef.current();
      multitouchCleanerRef.current = null;
    }
    drag.current = null;
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
    dragFrame.current = null;
    if (clearPreview) setDragView(null);
  };

  const prevSignatureRef = useRef(signature);
  useLayoutEffect(() => {
    setHover(null);
    setActionTooltip(null);
    setMenu(null);
    setDragView(null);
    releaseOwnedCapture();
    endDrag(true);
    setReorderError(null);

    if (prevSignatureRef.current !== signature) {
      const activeOp = currentPendingOpRef.current;
      if (activeOp) {
        currentPendingOpRef.current = null;
        if (pendingReorderTimer.current) clearTimeout(pendingReorderTimer.current);
        setPendingReorder((curr) => (curr === activeOp ? null : curr));
      }
      prevSignatureRef.current = signature;
    }
  }, [signature]);

  useLayoutEffect(() => {
    const handleBlur = () => {
      if (drag.current) {
        releaseOwnedCapture();
        endDrag(true);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag.current) {
        e.preventDefault();
        e.stopPropagation();
        releaseOwnedCapture();
        endDrag(true);
      }
    };
    window.addEventListener("blur", handleBlur);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  useLayoutEffect(() => {
    if (!hover) return;
    const close = () => setHover(null);
    const handleScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !listRef.current?.contains(target) && !host.current?.contains(target)) return;
      close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("blur", close);
    window.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("keydown", escape);
    };
  }, [hover]);

  useLayoutEffect(() => {
    if (menuConfirmTimer.current) {
      clearTimeout(menuConfirmTimer.current);
      menuConfirmTimer.current = null;
    }
    setMenuConfirmDelete(false);
    if (menu === null) return;
    setActionTooltip(null);
    const trigger = host.current
      ?.querySelector<HTMLDivElement>(`[data-queue-original-index="${menu}"]`)
      ?.querySelector<HTMLButtonElement>(".pi-enh-queue-more");
    const popup = menuRef.current;
    if (!trigger || !popup) return;
    const clearMenuConfirm = () => {
      if (menuConfirmTimer.current) {
        clearTimeout(menuConfirmTimer.current);
        menuConfirmTimer.current = null;
      }
      setMenuConfirmDelete(false);
    };
    const close = () => {
      clearMenuConfirm();
      setMenu(null);
    };
    const positionMenu = () => {
      if (!trigger.isConnected) {
        close();
        return;
      }
      const rect = trigger.getBoundingClientRect();
      const bounds = popup.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.right - bounds.width, window.innerWidth - bounds.width - 8));
      // Queue sits right above the composer input; prefer opening upward whenever space allows
      // so the overflow menu never obscures the composer textarea.
      const preferUpward = rect.top - bounds.height - 8 >= 8;
      const top = preferUpward
        ? rect.top - bounds.height - 4
        : Math.max(8, Math.min(window.innerHeight - bounds.height - 8, rect.bottom + 4));
      setMenuPosition((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
    };
    positionMenu();
    popup.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !popup.contains(event.target) && !trigger.contains(event.target)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (menuConfirmDeleteRef.current) {
        event.stopImmediatePropagation?.();
        clearMenuConfirm();
        return;
      }
      close();
      trigger.focus({ preventScroll: true });
    };
    const handleScroll = (event: Event) => {
      const target = event.target;
      // Only react when the queue list itself or an ancestor of the trigger scrolls;
      // unrelated chat streaming auto-scrolls must never close the open menu.
      if (target instanceof Node && !listRef.current?.contains(target) && !target.contains(trigger)) {
        return;
      }
      if (!trigger.isConnected) {
        close();
        return;
      }
      const listRect = listRef.current?.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      if (listRect && (triggerRect.bottom <= listRect.top || triggerRect.top >= listRect.bottom)) {
        close();
        return;
      }
      positionMenu();
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", positionMenu);
    window.addEventListener("blur", close);
    window.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    return () => {
      clearMenuConfirm();
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("blur", close);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [menu]);

  const getRowRects = (): (RowRectMetric | null)[] => {
    return rowRefs.current.map((row) => {
      if (!row) return null;
      const rect = row.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
        offsetTop: row.offsetTop,
      };
    });
  };

  const getContainerBounds = () => {
    if (!listRef.current) return null;
    const rect = listRef.current.getBoundingClientRect();
    return {
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
    };
  };

  const updateDrag = (currentClientY: number) => {
    const d = drag.current,
      list = listRef.current;
    if (!d || !list) return;
    const rowRects = d.initialRowRects;
    const containerBounds = getContainerBounds();
    const metrics = calculateDragMetrics({
      pointerY: currentClientY,
      startY: d.startY,
      scrollTop: list.scrollTop,
      startScrollTop: d.startScrollTop,
      dragIndex: d.index,
      dragKind: d.kind,
      // Retained or still-pending rows are not sortable targets, even if their
      // kind matches an authoritative queue entry across another group.
      rows: effectiveRows.slice(0, entries.length),
      rowRects,
      containerBounds,
    });

    d.target = metrics.targetIndex;
    d.slot = metrics.slot;
    d.moved = d.moved || metrics.hasMoved;
    d.autoScrollDirection = metrics.autoScrollDirection;

    setDragView((prev) => {
      if (
        prev &&
        prev.index === d.index &&
        prev.target === metrics.targetIndex &&
        Math.abs(prev.offset - metrics.offset) < 0.5 &&
        prev.dropLineTop === (metrics.dropLine.visible ? metrics.dropLine.top : null) &&
        prev.moved === d.moved &&
        prev.siblingOffsets.length === metrics.siblingOffsets.length &&
        prev.siblingOffsets.every((v, i) => v === metrics.siblingOffsets[i])
      ) {
        return prev;
      }
      return {
        index: d.index,
        target: metrics.targetIndex,
        offset: metrics.offset,
        siblingOffsets: metrics.siblingOffsets,
        dropLineTop: metrics.dropLine.visible ? metrics.dropLine.top : null,
        moved: d.moved,
      };
    });
  };

  const scrollDrag = (now: number) => {
    const d = drag.current,
      list = listRef.current;
    if (!d || !list) {
      dragFrame.current = null;
      return;
    }
    const elapsed = Math.min(32, now - d.lastFrame);
    d.lastFrame = now;
    if (d.moved && d.autoScrollDirection !== 0) {
      list.scrollTop += d.autoScrollDirection * elapsed * 0.4;
      updateDrag(d.lastClientY);
    }
    dragFrame.current = requestAnimationFrame(scrollDrag);
  };

  useLayoutEffect(
    () => () => {
      if (multitouchCleanerRef.current) {
        multitouchCleanerRef.current();
        multitouchCleanerRef.current = null;
      }
      currentPendingOpRef.current = null;
      drag.current = null;
      releaseOwnedCapture();
      if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
      if (menuConfirmTimer.current) clearTimeout(menuConfirmTimer.current);
      if (pendingReorderTimer.current) clearTimeout(pendingReorderTimer.current);
    },
    [],
  );

  const move = (fromIndex: number, targetIndex: number) => {
    if (fromIndex === targetIndex || fromIndex < 0 || targetIndex < 0) return;
    if (entries[fromIndex]?.kind !== entries[targetIndex]?.kind) return;
    if (pendingReorder || currentPendingOpRef.current) return;

    const hasIds = nativeIds.some((id) => id !== null);
    const expectedIds = hasIds
      ? optimisticReorder(nativeIds, fromIndex, targetIndex)
      : undefined;

    const op = {
      fromIndex,
      targetIndex,
      initialSignature: signature,
      expectedIds,
    };

    currentPendingOpRef.current = op;
    setReorderError(null);
    setPendingReorder(op);

    if (pendingReorderTimer.current) clearTimeout(pendingReorderTimer.current);
    pendingReorderTimer.current = setTimeout(() => {
      if (currentPendingOpRef.current === op) {
        currentPendingOpRef.current = null;
        setPendingReorder((current) => {
          if (current === op) {
            setReorderError("队列排序确认超时，请刷新同步");
            return null;
          }
          return current;
        });
      }
    }, 10000);

    void (async () => {
      const ok = await bridge.action("reorder", fromIndex, targetIndex);
      if (!ok) {
        if (currentPendingOpRef.current === op) {
          currentPendingOpRef.current = null;
          if (pendingReorderTimer.current) clearTimeout(pendingReorderTimer.current);
          setPendingReorder((current) => (current === op ? null : current));
        }
      }
    })();
  };

  const effectiveRows = useMemo(() => {
    if (pendingReorder && pendingReorder.initialSignature === signature) {
      return optimisticReorder(rows, pendingReorder.fromIndex, pendingReorder.targetIndex);
    }
    return rows;
  }, [rows, pendingReorder, signature]);

  const visibleRows = effectiveRows;

  useEffect(() => {
    if (!actionTooltip) return;
    if (!isTooltipAnchorActive(actionTooltip.anchor)) {
      setActionTooltip(null);
    }
  }, [actionTooltip, visibleRows.length, isStreaming, bridge.busy, backupBusy, pendingReorder]);

  const getRowDelivery = (originalIdx: number) =>
    queuedMessages?.deliveryStates?.[originalIdx] ?? bridge.statuses?.[originalIdx];

  const getRowImages = (originalIdx: number): Image[] => {
    const targetRow = rows[originalIdx];
    if (!targetRow) return [];
    return targetRow.backup?.images ?? (targetRow.pending ? targetRow.pendingImages ?? pending?.images ?? [] : bridge.images[originalIdx] ?? []);
  };

  const remove = (originalIdx: number) => {
    const targetRow = rows[originalIdx];
    if (!targetRow) return;
    const delivery = getRowDelivery(originalIdx);
    if (isRunningQueueRow({ deliveryStatus: delivery?.status, backupStatus: targetRow.backup?.status })) return;
    const recoverableBackup = isRecoverableBackupRow(targetRow.backup) ? targetRow.backup : null;
    if (targetRow.backup) {
      if (backupBusyRef.current || bridge.busy || pendingReorder) return;
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
      if (confirmation?.signature === signature && confirmation.index === originalIdx) {
        setConfirmation(null);
        setActionTooltip(null);
        if (recoverableBackup) {
          const discarded = discardPromptSubmission(recoverableBackup.requestId, sessionId);
          if (!discarded) {
            releasePromptSubmission(recoverableBackup.requestId, sessionId, recoverableBackup.clientAttemptId);
          }
        } else {
          void undoBackupEntry(targetRow.backup);
        }
      } else {
        setActionTooltip(null);
        setConfirmation({ signature, index: originalIdx });
        confirmTimer.current = setTimeout(() => setConfirmation(null), 4500);
      }
      return;
    }
    if (targetRow.pending) {
      if (backupBusyRef.current || bridge.busy || pendingReorder) return;
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
      if (confirmation?.signature === signature && confirmation.index === originalIdx) {
        setConfirmation(null);
        setActionTooltip(null);
        void deletePendingPreview(targetRow.requestId);
      } else {
        setActionTooltip(null);
        setConfirmation({ signature, index: originalIdx });
        confirmTimer.current = setTimeout(() => setConfirmation(null), 4500);
      }
      return;
    }
    if (!actionsEnabled || !bridge.enabled || bridge.busy) return;
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
    if (confirmation?.signature === signature && confirmation.index === originalIdx) {
      setConfirmation(null);
      setActionTooltip(null);
      void bridge.action("delete", originalIdx);
    } else {
      setActionTooltip(null);
      setConfirmation({ signature, index: originalIdx });
      confirmTimer.current = setTimeout(() => setConfirmation(null), 4500);
    }
  };

  const triggerUndoRow = (originalIdx: number, rowImages: Image[]) => {
    const targetRow = rows[originalIdx];
    if (!targetRow) return;
    const delivery = getRowDelivery(originalIdx);
    if (isRunningQueueRow({ deliveryStatus: delivery?.status, backupStatus: targetRow.backup?.status })) return;
    const recoverableBackup = isRecoverableBackupRow(targetRow.backup) ? targetRow.backup : null;
    if (targetRow.backup) {
      if (recoverableBackup && recoverableBackup.status === "recalled") void recallBackupEntry(recoverableBackup);
      else void undoBackupEntry(targetRow.backup);
    } else if (targetRow.pending) {
      void undoPendingPreview(targetRow.requestId, targetRow.text, rowImages);
    } else {
      void bridge.action("recall", originalIdx);
    }
  };

  const sendNowRow = async (originalIdx: number, rowImages: Image[]) => {
    if (!onSendNow || backupBusyRef.current || bridge.busy || pendingReorder) return;
    const targetRow = rows[originalIdx];
    if (!targetRow) return;
    const delivery = getRowDelivery(originalIdx);
    if (isRunningQueueRow({ deliveryStatus: delivery?.status, backupStatus: targetRow.backup?.status })) return;
    const normalizedImages = normalizeImagesForSend(rowImages);

    backupBusyRef.current = true;
    setBackupBusy(true);
    setReorderError(null);
    try {
      if (targetRow.backup) {
        const backup = targetRow.backup;
        const isRecoverable =
          backup.status === "recalled" ||
          backup.status === "unconfirmed" ||
          backup.status === "uncertain";
        if (isRecoverable) {
          const discarded = discardPromptSubmission(backup.requestId, sessionId);
          if (!discarded) {
            releasePromptSubmission(backup.requestId, sessionId, backup.clientAttemptId);
          }
          await onSendNow(targetRow.text, normalizedImages);
          return;
        }
        if (backup.requestId) {
          const result = await recallPendingPrompt({
            sessionId,
            requestId: backup.requestId,
            onRestoreRecall: async () => true,
          });
          if (result.recalled) {
            markQueueIdentityRecalled(sessionId, null, backup.requestId);
            releasePromptSubmission(backup.requestId, backup.sessionId, backup.clientAttemptId);
            await onSendNow(result.text ?? targetRow.text, normalizedImages);
            return;
          }
          if (result.status === "already_loaded") {
            markQueueIdentityRecalled(sessionId, null, backup.requestId);
            releasePromptSubmission(backup.requestId, backup.sessionId, backup.clientAttemptId);
            setReorderError(result.reason || "消息已加载或完成，无需重复发送");
            return;
          }
          if (result.status === "not_found") {
            markQueueIdentityRecalled(sessionId, null, backup.requestId);
            releasePromptSubmission(backup.requestId, backup.sessionId, backup.clientAttemptId);
            await onSendNow(targetRow.text, normalizedImages);
            return;
          }
          throw new Error(result.reason || "消息状态未确认，暂无法立即发送");
        }
        releasePromptSubmission(backup.requestId, backup.sessionId, backup.clientAttemptId);
        await onSendNow(targetRow.text, normalizedImages);
        return;
      }

      if (targetRow.pending) return;
      if (!actionsEnabled || !bridge.enabled) return;
      const deleted = await bridge.action("delete", originalIdx);
      if (!deleted) return;
      await onSendNow(targetRow.text, normalizedImages);
    } catch (err) {
      setReorderError((err as Error)?.message || "立即发送失败，原文已保留");
    } finally {
      backupBusyRef.current = false;
      setBackupBusy(false);
    }
  };

  const getEffectiveRowKind = (
    originalIdx: number,
    entry: (typeof rows)[number] | undefined,
  ): "steer" | "follow-up" => {
    if (!entry) return "follow-up";
    if (entry.kind === "steer") return "steer";
    const rowToken = ("token" in entry && entry.token) || bridge.tokens[originalIdx] || null;
    if (rowToken && bridge.promotedTokens.has(rowToken)) return "steer";
    return entry.kind;
  };

  const computeRowActionState = (originalIdx: number) => {
    const entry = rows[originalIdx];
    const effectiveKind = getEffectiveRowKind(originalIdx, entry);
    const delivery = getRowDelivery(originalIdx);
    const isPendingAction = !!pendingReorder || bridge.busy || backupBusy;
    const isBackupRow = Boolean(entry?.backup);
    const recoverableBackup = isRecoverableBackupRow(entry?.backup) ? entry.backup : null;
    const rowIsRunning = isRunningQueueRow({
      deliveryStatus: delivery?.status,
      backupStatus: entry?.backup?.status,
    });
    const canDeleteOrRecall = recoverableBackup
      ? !isPendingAction && !rowIsRunning
      : rowIsRunning
        ? false
        : isBackupRow
          ? !isPendingAction && (Boolean(entry?.backup?.requestId) || !actionsEnabled)
          : entry?.pending
            ? !isPendingAction && Boolean(entry.requestId)
            : actionsEnabled && bridge.enabled && !isPendingAction;
    const canUndo = canDeleteOrRecall;
    const canPromote =
      Boolean(entry) &&
      effectiveKind === "follow-up" &&
      !entry.pending &&
      !entry.backup &&
      isStreaming &&
      !rowIsRunning &&
      actionsEnabled &&
      bridge.enabled &&
      !isPendingAction &&
      delivery?.status !== "unknown";
    const canSendNow =
      Boolean(entry) &&
      !isStreaming &&
      !rowIsRunning &&
      !isPendingAction &&
      Boolean(onSendNow) &&
      (isBackupRow || (!entry.pending && actionsEnabled && bridge.enabled));
    const canStop = rowIsRunning && Boolean(onStop);

    const allActions = entry
      ? resolveQueueRowActions({
          kind: effectiveKind,
          isStreaming,
          isRunning: rowIsRunning,
          deliveryStatus: delivery?.status,
          backupStatus: entry.backup?.status,
          canStop,
          canPromote,
          canSendNow,
          canUndo,
          canDelete: canDeleteOrRecall,
        })
      : [];
    const { inline, overflow } = splitQueueRowActions(allActions, MAX_INLINE_QUEUE_ACTIONS);

    return {
      effectiveKind,
      delivery,
      isPendingAction,
      isBackupRow,
      recoverableBackup,
      rowIsRunning,
      canDeleteOrRecall,
      canUndo,
      canPromote,
      canSendNow,
      canStop,
      inline,
      overflow,
    };
  };

  const queueActionsAvailable = executionEngine === "pi" || executionEngine === "codex" || executionEngine === "acp";
  // A native queue item ID survives reordering even when client IDs repeat.
  // Fall back to request identity and finally row position when unavailable.
  const tokenCounts = new Map<string, number>();
  const requestIdCounts = new Map<string, number>();
  for (const row of rows) {
    if ("token" in row && row.token) tokenCounts.set(row.token, (tokenCounts.get(row.token) ?? 0) + 1);
    if (row.requestId) requestIdCounts.set(row.requestId, (requestIdCounts.get(row.requestId) ?? 0) + 1);
  }

  const renderInlineActionButton = (
    action: QueueRowAction,
    originalIndex: number,
    renderIndex: number,
    rowImages: Image[],
    confirming: boolean,
  ) => {
    if (action.id === "stop") {
      const tip = action.label;
      return (
        <button
          key="stop"
          type="button"
          className="pi-enh-queue-stop"
          aria-label={`停止第 ${renderIndex + 1} 条正在执行的消息`}
          data-tooltip={tip}
          disabled={action.disabled}
          {...tooltipHandlers(tip)}
          onClick={() => {
            setActionTooltip(null);
            onStop?.();
          }}
        >
          <QueueIcon kind="stop" />
        </button>
      );
    }
    if (action.id === "promote") {
      const tip = action.label;
      return (
        <button
          key="promote"
          type="button"
          className="pi-enh-queue-promote"
          aria-label={`立即引导第 ${renderIndex + 1} 条排队消息`}
          data-tooltip={tip}
          disabled={action.disabled}
          {...tooltipHandlers(tip)}
          onClick={() => {
            setActionTooltip(null);
            void bridge.action("promote", originalIndex);
          }}
        >
          <QueueIcon kind="promote" />
        </button>
      );
    }
    if (action.id === "send-now") {
      const tip = action.label;
      return (
        <button
          key="send-now"
          type="button"
          className="pi-enh-queue-send-now"
          aria-label={`立即发送第 ${renderIndex + 1} 条排队消息`}
          data-tooltip={tip}
          disabled={action.disabled}
          {...tooltipHandlers(tip)}
          onClick={() => {
            setActionTooltip(null);
            void sendNowRow(originalIndex, rowImages);
          }}
        >
          <QueueIcon kind="send" />
        </button>
      );
    }
    if (action.id === "undo") {
      const tip = action.label;
      return (
        <button
          key="undo"
          type="button"
          className="pi-enh-queue-undo"
          aria-label={`撤销第 ${renderIndex + 1} 条排队消息`}
          data-tooltip={tip}
          disabled={action.disabled}
          {...tooltipHandlers(tip)}
          onClick={() => {
            setActionTooltip(null);
            triggerUndoRow(originalIndex, rowImages);
          }}
        >
          <QueueIcon kind="undo" />
        </button>
      );
    }
    const deleteTip = confirming ? undefined : action.label;
    return (
      <button
        key="delete"
        type="button"
        className={`pi-enh-queue-delete${confirming ? " pi-enh-queue-delete-confirming" : ""}`}
        aria-label={confirming ? `再次点击确认删除第 ${renderIndex + 1} 条排队消息` : `删除第 ${renderIndex + 1} 条排队消息`}
        data-tooltip={deleteTip}
        disabled={action.disabled}
        {...(deleteTip ? tooltipHandlers(deleteTip) : {})}
        onClick={() => remove(originalIndex)}
      >
        <QueueIcon kind="delete" />
        {confirming && <span className="pi-enh-queue-delete-confirm-text">确认</span>}
      </button>
    );
  };

  const menuRowState = menu !== null && rows[menu] ? computeRowActionState(menu) : null;
  const showOverflowMenu =
    queueActionsAvailable &&
    menu !== null &&
    menuRowState !== null &&
    !menuRowState.rowIsRunning &&
    menuRowState.overflow.length > 0;

  return (
    <section
      ref={host}
      className="pi-enh-queue-panel chat-composer-stack-panel"
      data-pi-native-queue="true"
      aria-label={goalVisible ? "排队消息和进行中的目标" : "排队消息"}
      aria-busy={syncStatus === "loading" || undefined}
      hidden={!visibleRows.length && !goalVisible && syncStatus === "ready" && !errorMessage}
      style={{ "--queue-max-height": `${queueResizer.width}px` } as React.CSSProperties}
    >
      {visibleRows.length > 0 && (
        <div
          className={`pi-enh-queue-resizer${queueResizer.isResizing ? " pi-enh-queue-resizing" : ""}`}
          title="双击恢复默认高度；拖动调整队列高度"
          {...queueResizer.separatorProps}
        >
          <span className="pi-enh-queue-resizer-line" />
        </div>
      )}
      {syncStatus !== "ready" && (
        <div role="status" className="px-3 py-1 text-[11px] text-text-muted">
          {syncStatus === "error"
            ? visibleRows.length
              ? "队列暂未同步，已保留上次显示"
              : "队列暂未同步"
            : visibleRows.length
              ? "正在核对排队消息…"
              : "正在同步排队消息…"}
        </div>
      )}
      {(visibleRows.length > 0 || goalVisible) && <div className="chat-composer-stack-frame" data-has-queue={visibleRows.length > 0 ? "true" : undefined}>
      <div ref={listRef} className="pi-enh-queue-list chat-composer-stack-list">
        {visibleRows.map((entry, renderIndex) => {
          const originalIndex = rows.indexOf(entry);
          const images: Image[] = getRowImages(originalIndex);
          const src = images[0] ? `data:${images[0].mimeType};base64,${images[0].data}` : "";
          const confirming = confirmation?.signature === signature && confirmation.index === originalIndex;
          const rowState = computeRowActionState(originalIndex);
          const {
            effectiveKind,
            delivery,
            isPendingAction,
            isBackupRow,
            rowIsRunning,
            canUndo,
            inline: inlineActions,
            overflow: overflowActions,
          } = rowState;
          const isWaitingForAgent = !entry.backup
            || entry.backup.status === "accepted"
            || entry.backup.status === "sending";
          const showProcessingDot = rowIsRunning || (isStreaming && isWaitingForAgent);
          const showIdlePendingBadge = !rowIsRunning && !isStreaming && isWaitingForAgent;
          const showSteerBadge = isStreaming && !rowIsRunning && isWaitingForAgent && effectiveKind === "steer";
          const steerDotTip = isToolBusy
            ? "已加入引导队列 · 需等当前工具/子任务结束后切入"
            : "已加入引导队列 · 当前步骤结束后立即切入";
          const disabled =
            ((delivery?.status === "unknown" && !isBackupRow) ||
              (!actionsEnabled && !isBackupRow) ||
              isPendingAction);
          const isMenuOpen = menu !== null;
          const sortable =
            queueActionsAvailable &&
            !rowIsRunning &&
            !disabled &&
            !entry.pending &&
            !isMenuOpen &&
            bridge.reorder &&
            visibleRows.filter((row) => !row.pending && row.kind === entry.kind).length > 1;

          const isDragging = dragView?.index === renderIndex;
          const isMoved = dragView?.moved ?? false;
          const siblingOffset = isMoved ? dragView?.siblingOffsets[renderIndex] ?? 0 : 0;

          let rowClassName = `pi-enh-queue-row${isDragging ? " pi-enh-queue-row-dragging" : ""}`;
          if (!isDragging && dragView && isMoved) {
            rowClassName += " pi-enh-queue-row-shifting";
          }

          let rowTransform: string | undefined;
          if (isDragging && isMoved) {
            rowTransform = `translateY(${dragView.offset}px)`;
          } else if (!isDragging && dragView && isMoved) {
            rowTransform = siblingOffset !== 0 ? `translateY(${siblingOffset}px)` : "translateY(0px)";
          }

          const mappedPreviewKey = entry.requestId ? previewKeyMap.get(entry.requestId) : undefined;
          const rowPreviewKey = mappedPreviewKey ?? entry.previewKey;
          const rowKey = rowPreviewKey
            ? `preview:${rowPreviewKey}`
            : entry.requestId && requestIdCounts.get(entry.requestId) === 1
              ? `id:${entry.requestId}`
              : "token" in entry && entry.token && tokenCounts.get(entry.token) === 1
                ? `token:${entry.token}`
                : `index:${originalIndex}`;
          const queueTracker = enteredQueueKeysRef.current;
          if (!queueTracker.seen.has(rowKey)) {
            queueTracker.seen.add(rowKey);
            if (queueTracker.initialized || entry.pending) {
              queueTracker.fresh.add(rowKey);
            }
          }
          const shouldAnimateQueueRow = !isDragging && !isMoved && queueTracker.fresh.has(rowKey);

          return (
            <div
              ref={(node) => {
                rowRefs.current[renderIndex] = node;
              }}
              data-queue-index={renderIndex}
              data-queue-original-index={originalIndex}
              data-retained-request-id={entry.backup?.requestId}
              data-queue-running={rowIsRunning ? "true" : undefined}
              data-awp-queue-enter={shouldAnimateQueueRow ? "true" : undefined}
              className={rowClassName}
              style={rowTransform ? { transform: rowTransform } : undefined}
              aria-busy={entry.pending || undefined}
              key={rowKey}
              onContextMenu={() => {
                if (drag.current) {
                  releaseOwnedCapture();
                  endDrag(true);
                }
              }}
            >
              {queueActionsAvailable && (
                <button
                  type="button"
                  className="pi-enh-queue-sort"
                  aria-label={`拖动排序第 ${renderIndex + 1} 条排队消息`}
                  title={sortable ? "拖动调整同类消息顺序；也可用上下方向键" : rowIsRunning ? "执行中的消息不可排序" : disabled ? "队列更新中" : "至少两条同类消息时可拖动排序"}
                  disabled={!sortable}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                      e.preventDefault();
                      if (!sortable) return;
                      const targetRenderIndex = renderIndex + (e.key === "ArrowUp" ? -1 : 1);
                      const targetEntry = visibleRows[targetRenderIndex];
                      if (targetEntry && targetEntry.kind === entry.kind) {
                        const targetOriginalIndex = rows.indexOf(targetEntry);
                        if (targetOriginalIndex !== -1 && originalIndex !== -1) {
                          move(originalIndex, targetOriginalIndex);
                        }
                      }
                    }
                  }}
                  onPointerDown={(e) => {
                    if (!sortable || !e.isPrimary || e.button !== 0) return;
                    if (drag.current) {
                      releaseOwnedCapture();
                      endDrag(true);
                    }
                    e.preventDefault();
                    const pointerId = e.pointerId;
                    const targetEl = e.currentTarget;
                    try {
                      targetEl.setPointerCapture(pointerId);
                      activeCaptureRef.current = { element: targetEl, pointerId };
                    } catch {}

                    const initialRowRects = getRowRects();

                    drag.current = {
                      index: renderIndex,
                      originalIndex,
                      target: renderIndex,
                      kind: entry.kind,
                      signature,
                      pointerId,
                      startY: e.clientY,
                      startScrollTop: listRef.current?.scrollTop ?? 0,
                      lastClientY: e.clientY,
                      moved: false,
                      slot: 0,
                      lastFrame: performance.now(),
                      autoScrollDirection: 0,
                      initialRowRects,
                    };
                    setMenu(null);
                    setHover(null);
                    setActionTooltip(null);

                    const onSecondContact = (evt: PointerEvent) => {
                      if (drag.current && evt.pointerId !== drag.current.pointerId) {
                        releaseOwnedCapture();
                        endDrag(true);
                      }
                    };
                    window.addEventListener("pointerdown", onSecondContact, { capture: true, passive: true });
                    multitouchCleanerRef.current = () => {
                      window.removeEventListener("pointerdown", onSecondContact, { capture: true } as any);
                    };

                    dragFrame.current = requestAnimationFrame(scrollDrag);
                  }}
                  onPointerMove={(e) => {
                    const d = drag.current;
                    if (!d || d.pointerId !== e.pointerId || d.signature !== signature) return;
                    if (!e.isPrimary) {
                      releaseOwnedCapture(e.pointerId);
                      endDrag(true);
                      return;
                    }
                    d.lastClientY = e.clientY;
                    updateDrag(e.clientY);
                  }}
                  onPointerUp={(e) => {
                    const d = drag.current;
                    if (!d || d.pointerId !== e.pointerId) return;

                    const finalMetrics = calculateDragMetrics({
                      pointerY: e.clientY,
                      startY: d.startY,
                      scrollTop: listRef.current?.scrollTop ?? 0,
                      startScrollTop: d.startScrollTop,
                      dragIndex: d.index,
                      dragKind: d.kind,
                      rows: effectiveRows.slice(0, entries.length),
                      rowRects: d.initialRowRects,
                    });
                    const fromOriginalIndex = d.originalIndex;
                    const targetRenderIndex = finalMetrics.targetIndex;
                    const targetEntry = effectiveRows[targetRenderIndex];
                    const targetOriginalIndex = targetEntry ? rows.indexOf(targetEntry) : -1;
                    const commit =
                      (d.moved || finalMetrics.hasMoved) &&
                      d.signature === signature &&
                      targetOriginalIndex !== -1 &&
                      targetOriginalIndex !== fromOriginalIndex;

                    endDrag(true);
                    releaseOwnedCapture(e.pointerId);

                    if (commit) {
                      move(fromOriginalIndex, targetOriginalIndex);
                    }
                  }}
                  onPointerCancel={(e) => {
                    if (drag.current && drag.current.pointerId === e.pointerId) {
                      releaseOwnedCapture(e.pointerId);
                      endDrag(true);
                    }
                  }}
                  onLostPointerCapture={(e) => {
                    if (drag.current && drag.current.pointerId === e.pointerId) {
                      releaseOwnedCapture(e.pointerId);
                      endDrag(true);
                    }
                  }}
                >
                  <QueueIcon kind="sort" />
                </button>
              )}
              {showProcessingDot && (() => {
                const queueDotKind = rowIsRunning ? "running" : effectiveKind;
                const queueDotTip =
                  queueDotKind === "running"
                    ? "正在执行中"
                    : queueDotKind === "steer"
                      ? steerDotTip
                      : "已排队 · 本轮结束后发送（点 → 可提前引导）";
                return (
                  <span
                    className="pi-enh-queue-processing"
                    data-queue-processing="true"
                    data-queue-dot-kind={queueDotKind}
                    data-tooltip={queueDotTip}
                    role="status"
                    aria-label={queueDotTip}
                    {...tooltipHandlers<HTMLSpanElement>(queueDotTip)}
                  >
                    <span className="pi-enh-queue-processing-dot" data-status-glyph="running" aria-hidden="true" />
                  </span>
                );
              })()}
              {queueActionsAvailable && !!images.length && (
                <button
                  ref={(node) => {
                    badgeRefs.current[originalIndex] = node;
                  }}
                  type="button"
                  className="pi-enh-queue-image-badge"
                  aria-label="查看排队消息附带图片"
                  disabled={entry.pending || isPendingAction}
                  onClick={() => {
                    if (entry.pending || isPendingAction) return;
                    setHover(null);
                    const galleryItems = images.map((img, i) => ({
                      src: `data:${img.mimeType};base64,${img.data}`,
                      alt: img.alt || `图片附件 ${i + 1}`,
                    }));
                    setGallery({
                      items: galleryItems,
                      index: 0,
                      triggerRef: { current: badgeRefs.current[originalIndex] },
                    });
                  }}
                  onMouseEnter={(e) => {
                    if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHover({
                      src,
                      count: images.length,
                      left: Math.max(10, Math.min(window.innerWidth - 250, rect.left)),
                      bottom: window.innerHeight - rect.top + 8,
                    });
                  }}
                  onMouseLeave={() => setHover(null)}
                >
                  <img className="pi-enh-queue-thumb" src={src} alt={images[0].alt || "图片附件"} data-no-zoom="true" />
                  {images.length > 1 && <span className="pi-enh-queue-image-count">{images.length}</span>}
                </button>
              )}
              {queueActionsAvailable && !rowIsRunning ? (
                <button
                  type="button"
                  className="pi-enh-queue-text"
                  disabled={!canUndo}
                  title={`点击撤销并移回输入框编辑：${entry.text || "图片消息"}`}
                  onClick={() => triggerUndoRow(originalIndex, images)}
                >
                  {entry.text || (images.length ? "" : "图片消息")}
                </button>
              ) : (
                <span className="pi-enh-queue-text" title={entry.text || (images.length ? "图片消息" : undefined)}>
                  {entry.text || (images.length ? "" : "图片消息")}
                </span>
              )}
              {showSteerBadge && (
                <span
                  className="pi-enh-queue-steer-badge"
                  data-queue-steer-badge="true"
                  data-tooltip={steerDotTip}
                  role="status"
                  aria-label={steerDotTip}
                  {...tooltipHandlers<HTMLSpanElement>(steerDotTip)}
                >
                  已引导
                </span>
              )}
              {showIdlePendingBadge && (
                <span
                  className="pi-enh-queue-idle-badge"
                  role="status"
                  title="当前会话已空闲，可立即发送、撤销或删除"
                >
                  待发送
                </span>
              )}
              {entry.backup && !isWaitingForAgent && (
                <span role="status" title={queueBackupPresentation(entry.backup.status, entry.backup.recoveryReason).title}>
                  {queueBackupPresentation(entry.backup.status, entry.backup.recoveryReason).label}
                </span>
              )}
              {delivery?.status === "unknown" && !entry.backup && <span role="status" title="内容已保留；确认结果前不会自动重发，可回填草稿或放弃">发送待确认</span>}
              {delivery?.status === "failed" && <span role="status" title={delivery.error || "内容已保留，可移回输入框编辑"}>发送失败，内容已保留</span>}
              {queueActionsAvailable && (
                <div className="pi-enh-queue-actions">
                  {inlineActions.map((action) =>
                    renderInlineActionButton(action, originalIndex, renderIndex, images, confirming),
                  )}
                  {overflowActions.length > 0 && (
                    <button
                      type="button"
                      className="pi-enh-queue-more"
                      aria-label={`更多操作：第 ${renderIndex + 1} 条排队消息`}
                      aria-expanded={menu === originalIndex}
                      aria-haspopup="menu"
                      data-tooltip="更多操作"
                      disabled={disabled}
                      {...tooltipHandlers("更多操作")}
                      onClick={() => {
                        if (confirmTimer.current) clearTimeout(confirmTimer.current);
                        setConfirmation(null);
                        setActionTooltip(null);
                        setMenu(menu === originalIndex ? null : originalIndex);
                      }}
                    >
                      <QueueIcon kind="more" />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {dragView && dragView.dropLineTop !== null && dragView.moved && dragView.target !== dragView.index && (
          <div
            className="pi-enh-queue-drop-line"
            style={{ top: `${dragView.dropLineTop}px` }}
            aria-hidden="true"
          />
        )}
      </div>
      {goalVisible && <div ref={onGoalHostChange} className="chat-composer-goal-host" data-pi-native-goal-row="true" />}
      </div>}
      {showOverflowMenu &&
        createPortal(
          <div
            ref={menuRef}
            className="pi-enh-queue-menu"
            role="menu"
            aria-label="排队消息操作"
            style={menuPosition}
            onKeyDown={(e) => {
              const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
                e.preventDefault();
                buttons[
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? buttons.length - 1
                      : (index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length
                ]?.focus();
              }
              if (e.key === "Tab") {
                e.stopPropagation();
                setMenu(null);
                host.current
                  ?.querySelector<HTMLDivElement>(`[data-queue-original-index="${menu}"]`)
                  ?.querySelector<HTMLButtonElement>(".pi-enh-queue-more")
                  ?.focus({ preventScroll: true });
              }
            }}
          >
            {menuRowState.overflow.map((action) => {
              if (action.id === "delete") {
                return (
                  <button
                    key="delete"
                    type="button"
                    role="menuitem"
                    disabled={action.disabled}
                    className={menuConfirmDelete ? "pi-enh-queue-delete-confirming" : undefined}
                    onClick={() => {
                      if (action.disabled) return;
                      if (menuConfirmDelete) {
                        if (menuConfirmTimer.current) {
                          clearTimeout(menuConfirmTimer.current);
                          menuConfirmTimer.current = null;
                        }
                        setMenuConfirmDelete(false);
                        const targetIndex = menu;
                        setMenu(null);
                        const targetRow = rows[targetIndex];
                        if (targetRow?.backup) {
                          if (isRecoverableBackupRow(targetRow.backup)) {
                            const discarded = discardPromptSubmission(targetRow.backup.requestId, sessionId);
                            if (!discarded) releasePromptSubmission(targetRow.backup.requestId, sessionId, targetRow.backup.clientAttemptId);
                          } else {
                            void undoBackupEntry(targetRow.backup);
                          }
                        } else if (targetRow?.pending) {
                          void deletePendingPreview(targetRow.requestId);
                        } else if (targetIndex >= 0) {
                          void bridge.action("delete", targetIndex);
                        }
                      } else {
                        if (menuConfirmTimer.current) clearTimeout(menuConfirmTimer.current);
                        setMenuConfirmDelete(true);
                        menuConfirmTimer.current = setTimeout(() => {
                          menuConfirmTimer.current = null;
                          setMenuConfirmDelete(false);
                        }, 4500);
                      }
                    }}
                  >
                    <QueueIcon kind="delete" />
                    {menuConfirmDelete ? "确认删除排队消息" : "删除排队消息"}
                  </button>
                );
              }
              return (
                <button
                  key={action.id}
                  type="button"
                  role="menuitem"
                  disabled={action.disabled}
                  onClick={() => {
                    if (menuConfirmTimer.current) {
                      clearTimeout(menuConfirmTimer.current);
                      menuConfirmTimer.current = null;
                    }
                    setMenuConfirmDelete(false);
                    const targetIndex = menu;
                    const targetImages = getRowImages(targetIndex);
                    setMenu(null);
                    if (action.id === "undo") {
                      triggerUndoRow(targetIndex, targetImages);
                    } else if (action.id === "promote") {
                      void bridge.action("promote", targetIndex);
                    } else if (action.id === "send-now") {
                      void sendNowRow(targetIndex, targetImages);
                    } else if (action.id === "stop") {
                      onStop?.();
                    }
                  }}
                >
                  <QueueIcon kind={action.icon} />
                  {action.label}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
      {actionTooltip &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="pi-enh-queue-tooltip"
            role="tooltip"
            data-align={actionTooltip.align}
            style={{
              bottom: actionTooltip.bottom,
              ...(actionTooltip.align === "right"
                ? { right: actionTooltip.right }
                : { left: actionTooltip.left }),
            }}
          >
            {actionTooltip.text}
          </div>,
          document.body,
        )}
      {queueActionsAvailable &&
        hover &&
        createPortal(
          <div className="pi-enh-queue-hover-preview" style={{ left: hover.left, bottom: hover.bottom }}>
            <img src={hover.src} alt="图片附件预览" />
            <span>{hover.count > 1 ? `共 ${hover.count} 张图片 · 点击放大` : "图片附件预览 · 点击放大"}</span>
          </div>,
          document.body,
        )}
      {errorMessage && (
        <div role="alert" className="pi-enh-queue-feedback pi-enh-queue-error">
          {errorMessage}
        </div>
      )}
      {gallery && (
        <QueueGalleryDialog
          items={gallery.items}
          initialIndex={gallery.index}
          triggerRef={gallery.triggerRef}
          onClose={() => setGallery(null)}
        />
      )}
    </section>
  );
}

function QueueGalleryDialog({
  items,
  initialIndex = 0,
  onClose,
  triggerRef,
}: {
  items: Array<{ src: string; alt: string }>;
  initialIndex?: number;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const [index, setIndex] = useState(initialIndex);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    closeButtonRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previousOverflow === "hidden" ? "" : previousOverflow;
      if (dialog.open) dialog.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [triggerRef]);

  const current = items[index] || items[0];
  const count = items.length;

  const prev = () => {
    setIndex((prevIdx) => (prevIdx > 0 ? prevIdx - 1 : count - 1));
  };
  const next = () => {
    setIndex((prevIdx) => (prevIdx < count - 1 ? prevIdx + 1 : 0));
  };

  return (
    <dialog
      ref={dialogRef}
      className="image-preview-dialog pi-enh-queue-gallery-dialog"
      aria-label="查看排队消息附带图片"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === "ArrowLeft" && count > 1) {
          e.preventDefault();
          prev();
        } else if (e.key === "ArrowRight" && count > 1) {
          e.preventDefault();
          next();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative flex flex-col items-center justify-center max-w-full max-h-full">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="image-preview-image max-w-[90vw] max-h-[85vh] object-contain rounded"
          src={current.src}
          alt={current.alt}
        />
        {count > 1 && (
          <div className="absolute inset-y-0 left-2 right-2 flex items-center justify-between pointer-events-none">
            <button
              type="button"
              className="pointer-events-auto bg-black/60 hover:bg-black/80 text-white rounded-full w-9 h-9 flex items-center justify-center transition-colors"
              aria-label="上一张图片"
              onClick={(e) => {
                e.stopPropagation();
                prev();
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <button
              type="button"
              className="pointer-events-auto bg-black/60 hover:bg-black/80 text-white rounded-full w-9 h-9 flex items-center justify-center transition-colors"
              aria-label="下一张图片"
              onClick={(e) => {
                e.stopPropagation();
                next();
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          </div>
        )}
        {count > 1 && (
          <div className="mt-2 px-3 py-1 bg-black/70 text-white text-xs rounded-full pointer-events-none">
            {index + 1} / {count}
          </div>
        )}
      </div>
      <button
        ref={closeButtonRef}
        type="button"
        className="image-preview-close"
        onClick={onClose}
        aria-label="关闭"
        title="关闭"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </dialog>
  );
}
