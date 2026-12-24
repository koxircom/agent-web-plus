"use client";

import "../app/swarm.css";

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatCompactTokens } from "@/lib/format-tokens";
import { focusModalPanel, listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import type { Translate } from "@/lib/i18n/types";
import { createSwarmTranslator } from "./swarm-messages";
import { notifySwarmBoardsChanged } from "./app-shell/useUnifiedTasksSync";
import {
  SWARM_BUILTIN_CHAINS,
  SWARM_BUILTIN_ROLE_PRESETS,
  type SwarmChainTemplate,
  type SwarmRolePreset,
} from "@/lib/swarm-presets";
import {
  SWARM_API_BASE,
  SWARM_ROLE_MODEL_KEYS,
  SWARM_MAX_CONCURRENCY,
  SWARM_MIN_CONCURRENCY,
  applyChainTemplateToDraft,
  applyDraftIsolationToggle,
  applyPlannedDagToDraft,
  applyStrategyPresetToDraft,
  SWARM_STRATEGY_PRESETS,
  inferDraftStrategyId,
  type SwarmStrategyPresetId,
  aggregateSwarmWorktreeDiffs,
  applyRolePresetToWorkerDraft,
  applySwarmRealtimeEvent,
  boardStatusTone,
  buildCreateSwarmPayload,
  canResumeSwarmBoard,
  clampConcurrency,
  composeTargetedMessage,
  computeSwarmStats,
  createDefaultSwarmDraft,
  deriveWorkerGateDisplayState,
  deriveWorkerVerificationState,
  detectSwarmUiLocale,
  verificationStateTone,
  workerOutcomeLabel,
  workerVerificationLabel,
  formatSwarmRelativeTime,
  formatSwarmValidationError,
  gateStatusTone,
  normalizeSwarmBoard,
  normalizeSwarmUsageSummary,
  normalizeSwarmListResponse,
  normalizeSwarmPresetsPayload,
  parseMessageMentionSegments,
  sortSwarmWorkers,
  subscribeSwarmBoardChannel,
  summarizeSwarmBoard,
  validateCreateSwarmDraft,
  workerOutcomeTone,
  workerStatusTone,
  type SwarmBoard,
  type SwarmAggregatedUsage,
  type SwarmBoardSummary,
  type SwarmChannelSubscriptionHandle,
  type SwarmCreateDraft,
  type SwarmCreateWorkerDraft,
  type SwarmExecutionBackend,
  type SwarmWorkerExecutionEngine,
  type SwarmIsolationMode,
  type SwarmConflictResolutionStrategy,
  type SwarmRoleModels,
  type SwarmSyncIndicator,
  type SwarmWorker,
  type SwarmWorktreeConflictDetail,
  type SwarmWorktreeDiffSummary,
} from "./swarm-panel-state";

export interface SwarmPanelProps {
  /** Whether the panel is visible (defaults to true for conditional mounting). */
  open?: boolean;
  /** Active chat session ID passed as parentSessionId when creating a swarm. */
  sessionId?: string | null;
  /** Active project directory passed when creating a swarm. */
  cwd?: string | null;
  /** Optional swarm ID to preselect when opening the panel. */
  initialSwarmId?: string | null;
  /** Optional flag to open the new-swarm form directly when opening the panel. */
  initialCreate?: boolean;
  /** Monotonic request counter so repeated "new swarm" clicks reopen the form. */
  initialCreateSeq?: number;
  /** Default execution engine seeded into newly opened drafts. */
  defaultExecutionEngine?: SwarmWorkerExecutionEngine;
  /** Presentation mode: adaptive drawer overlay (default) or inline split pane. */
  mode?: "drawer" | "inline" | "topbar";
  /** Optional callback to return to the unified Tasks & Collab popover. */
  onBackToTasks?: () => void;
  /** Optional shortcut opening the workspace Git multi-diff review modal. */
  onOpenGitDiffReview?: () => void;
  /** Optional callback syncing fresh swarm summaries back to AppShell. */
  onBoardsChange?: (boards: SwarmBoardSummary[]) => void;
  /** Invoked when closing the panel via button, backdrop, or Escape key. */
  onClose?: () => void;
  /** Optional callback reporting active swarm count for top-bar badges. */
  onActiveCountChange?: (count: number) => void;
  /** Ensures an active parent session exists before creating a swarm from a blank page. */
  onEnsureSession?: () => Promise<string | null>;
  /** Opens a worker's live subagent chat session inside the main workspace. */
  onOpenWorkerSession?: (sessionId: string, workerName?: string) => void;
}

export interface SwarmPanelViewProps {
  boards: readonly SwarmBoardSummary[];
  selectedBoardId: string | null;
  board: SwarmBoard | null;
  loadingList: boolean;
  loadingBoard: boolean;
  refreshing: boolean;
  syncIndicator: SwarmSyncIndicator;
  mode: "drawer" | "inline" | "topbar";
  createOpen: boolean;
  createDraft: SwarmCreateDraft;
  createError: string | null;
  creating: boolean;
  stopping: boolean;
  steerWorkerName: string | null;
  steerText: string;
  steering: boolean;
  messageTarget: string;
  messageText: string;
  sendingMessage: boolean;
  expandedDiffWorkers: ReadonlySet<string>;
  confirmAction: "merge" | "cleanup" | null;
  mergeBusy: boolean;
  cleanupBusy: boolean;
  feedback: { tone: "ok" | "error"; text: string } | null;
  nowMs: number;
  t: Translate;
  onSelectBoard: (id: string) => void;
  onRefresh: () => void;
  onToggleCreate: () => void;
  onUpdateCreateDraft: (next: SwarmCreateDraft) => void;
  onSubmitCreate: (event: FormEvent) => void;
  onStopSwarm: () => void;
  panelRef?: RefObject<HTMLElement | null>;
  onClose?: () => void;
  onOpenSteer: (workerName: string) => void;
  onCancelSteer: () => void;
  onSteerTextChange: (text: string) => void;
  onSubmitSteer: (worker: SwarmWorker) => void;
  onPickMessageTarget: (target: string) => void;
  onMessageTextChange: (text: string) => void;
  onSubmitMessage: (event: FormEvent) => void;
  onToggleDiffWorker: (workerId: string) => void;
  onRequestConfirm: (action: "merge" | "cleanup" | null) => void;
  onConfirmMerge: () => void;
  onConfirmCleanup: () => void;
  onDismissFeedback: () => void;
  rolePresets?: readonly SwarmRolePreset[];
  chainTemplates?: readonly SwarmChainTemplate[];
  decisionInputs?: Record<string, string>;
  resolvingDecisionWorker?: string | null;
  onDecisionInputChange?: (workerName: string, text: string) => void;
  onResolveDecision?: (worker: SwarmWorker, answer: string) => void;
  planningDraft?: boolean;
  planFeedback?: { tone: "ok" | "error"; text: string } | null;
  resuming?: boolean;
  onAutoPlan?: () => void;
  onResumeSwarm?: () => void;
  usageSummary?: SwarmAggregatedUsage | null;
  diffViewMode?: "by_worker" | "aggregated";
  onChangeDiffViewMode?: (mode: "by_worker" | "aggregated") => void;
  expandedPatchKeys?: ReadonlySet<string>;
  patchCache?: Record<string, { loading?: boolean; patch?: string; truncated?: boolean; error?: string }>;
  onTogglePatch?: (workerId: string, filePath: string) => void;
  mergeTargetWorkerId?: string | null;
  onRequestMergeWorker?: (workerId: string) => void;
  conflictFile?: string | null;
  conflictDetail?: SwarmWorktreeConflictDetail | null;
  conflictLoading?: boolean;
  conflictError?: string | null;
  conflictManualContent?: string;
  conflictResolving?: boolean;
  onOpenConflictResolver?: (filePath: string) => void;
  onCloseConflictResolver?: () => void;
  onConflictManualContentChange?: (content: string) => void;
  onResolveConflict?: (strategy: SwarmConflictResolutionStrategy, workerId?: string) => void;
  rerunningWorker?: string | null;
  onRerunWorker?: (
    worker: SwarmWorker,
    params: { instruction?: string; model?: string; cascadeDownstream: boolean },
  ) => void;
  rollingBackCheckpoint?: boolean;
  confirmRollbackRef?: string | null;
  onRequestRollbackConfirm?: (checkpointRef: string | null) => void;
  onConfirmRollbackCheckpoint?: (checkpointRef: string) => void;
  onInspectWorkerSession?: (worker: SwarmWorker) => void;
  createAdvancedOpen?: boolean;
  onToggleCreateAdvanced?: () => void;
  messagesExpanded?: boolean;
  onToggleMessagesExpanded?: () => void;
  onBackToTasks?: () => void;
  onOpenGitDiffReview?: () => void;
}

import {
  BranchIcon,
  CloseIcon,
  DiffSummaryRow,
  PatchDiffPreview,
  PlusIcon,
  RefreshIcon,
  StopIcon,
  SwarmIcon,
  WorkerCard,
  readErrorMessage,
} from "./swarm-panel/SwarmWorkerAndDiffCards";

export function SwarmPanel({
  open = true,
  sessionId = null,
  cwd = null,
  initialSwarmId = null,
  initialCreate = false,
  initialCreateSeq = 0,
  defaultExecutionEngine = "pi",
  mode = "drawer",
  onBackToTasks,
  onOpenGitDiffReview,
  onBoardsChange,
  onClose,
  onActiveCountChange,
  onEnsureSession,
  onOpenWorkerSession,
}: SwarmPanelProps) {
  const { locale, t: baseT } = useI18n();
  const t = useMemo(() => createSwarmTranslator(locale, baseT), [locale, baseT]);

  const [boards, setBoards] = useState<SwarmBoardSummary[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(initialSwarmId);
  const [board, setBoard] = useState<SwarmBoard | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingBoard, setLoadingBoard] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncIndicator, setSyncIndicator] = useState<SwarmSyncIndicator>("idle");

  const [createOpen, setCreateOpen] = useState(Boolean(initialCreate));
  const [createAdvancedOpen, setCreateAdvancedOpen] = useState(false);
  const [messagesExpanded, setMessagesExpanded] = useState(false);
  const [createDraft, setCreateDraft] = useState<SwarmCreateDraft>(() =>
    createDefaultSwarmDraft(t, { executionEngine: defaultExecutionEngine }),
  );
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [planningDraft, setPlanningDraft] = useState(false);
  const [planFeedback, setPlanFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [autoPlanPopulated, setAutoPlanPopulated] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [resuming, setResuming] = useState(false);

  const [rolePresets, setRolePresets] = useState<SwarmRolePreset[]>(() => [...SWARM_BUILTIN_ROLE_PRESETS]);
  const [chainTemplates, setChainTemplates] = useState<SwarmChainTemplate[]>(() => [...SWARM_BUILTIN_CHAINS]);
  const [decisionInputs, setDecisionInputs] = useState<Record<string, string>>({});
  const [resolvingDecisionWorker, setResolvingDecisionWorker] = useState<string | null>(null);

  const [steerWorkerName, setSteerWorkerName] = useState<string | null>(null);
  const [steerText, setSteerText] = useState("");
  const [steering, setSteering] = useState(false);

  const [messageTarget, setMessageTarget] = useState("all");
  const [messageText, setMessageText] = useState("");
  const [sendingMessage, setSendingMessage] = useState(false);

  const [expandedDiffWorkers, setExpandedDiffWorkers] = useState<Set<string>>(() => new Set());
  const [diffViewMode, setDiffViewMode] = useState<"by_worker" | "aggregated">("by_worker");
  const [expandedPatchKeys, setExpandedPatchKeys] = useState<Set<string>>(() => new Set());
  const [patchCache, setPatchCache] = useState<Record<string, { loading?: boolean; patch?: string; truncated?: boolean; error?: string }>>({});
  const [mergeTargetWorkerId, setMergeTargetWorkerId] = useState<string | null>(null);
  const [usageSummary, setUsageSummary] = useState<SwarmAggregatedUsage | null>(null);
  const [confirmAction, setConfirmAction] = useState<"merge" | "cleanup" | null>(null);
  const [mergeBusy, setMergeBusy] = useState(false);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [conflictFile, setConflictFile] = useState<string | null>(null);
  const [conflictDetail, setConflictDetail] = useState<SwarmWorktreeConflictDetail | null>(null);
  const [conflictLoading, setConflictLoading] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [conflictManualContent, setConflictManualContent] = useState("");
  const [conflictResolving, setConflictResolving] = useState(false);
  const [rerunningWorker, setRerunningWorker] = useState<string | null>(null);
  const [confirmRollbackRef, setConfirmRollbackRef] = useState<string | null>(null);
  const [rollingBackCheckpoint, setRollingBackCheckpoint] = useState(false);
  const [durablePreviewWorker, setDurablePreviewWorker] = useState<SwarmWorker | null>(null);
  const [durablePreviewLoading, setDurablePreviewLoading] = useState(false);
  const [durablePreviewError, setDurablePreviewError] = useState<string | null>(null);
  const [durablePreviewEntries, setDurablePreviewEntries] = useState<Array<{ id: number; kind: string; role?: string; text: string }>>([]);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const selectedBoardIdRef = useRef(selectedBoardId);
  selectedBoardIdRef.current = selectedBoardId;
  const boardRef = useRef(board);
  boardRef.current = board;
  const boardsRef = useRef(boards);
  boardsRef.current = boards;
  const confirmActionRef = useRef(confirmAction);
  confirmActionRef.current = confirmAction;
  const confirmRollbackRefState = useRef(confirmRollbackRef);
  confirmRollbackRefState.current = confirmRollbackRef;
  const confirmBusyRef = useRef(false);
  confirmBusyRef.current = mergeBusy || cleanupBusy || rollingBackCheckpoint;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const panelRef = useRef<HTMLElement | null>(null);
  const durablePreviewWorkerRef = useRef(durablePreviewWorker);
  durablePreviewWorkerRef.current = durablePreviewWorker;
  const conflictFileRef = useRef(conflictFile);
  conflictFileRef.current = conflictFile;
  const conflictDetailRef = useRef(conflictDetail);
  conflictDetailRef.current = conflictDetail;
  const conflictRequestSeqRef = useRef(0);
  const durablePreviewSeqRef = useRef(0);
  const subRef = useRef<SwarmChannelSubscriptionHandle | null>(null);

  const publishBoards = useCallback((nextList: SwarmBoardSummary[], explicitActiveCount?: number) => {
    boardsRef.current = nextList;
    setBoards(nextList);
    onBoardsChange?.(nextList);
    const activeCount = typeof explicitActiveCount === "number"
      ? explicitActiveCount
      : nextList.filter((item) => item.status === "running" || item.activeWorkers > 0).length;
    onActiveCountChange?.(activeCount);
    notifySwarmBoardsChanged({ boards: nextList, activeCount });
  }, [onActiveCountChange, onBoardsChange]);

  const upsertBoardSummary = useCallback((nextBoard: SwarmBoard) => {
    const summary = summarizeSwarmBoard(nextBoard);
    const current = boardsRef.current;
    const idx = current.findIndex((item) => item.id === summary.id);
    const nextList = idx === -1
      ? [summary, ...current]
      : current.map((item, i) => (i === idx ? summary : item));
    publishBoards(nextList);
  }, [publishBoards]);

  useEffect(() => {
    if (open && initialSwarmId) {
      setSelectedBoardId(initialSwarmId);
      setMessagesExpanded(false);
    }
  }, [open, initialSwarmId]);

  const lastCreateSeqRef = useRef(initialCreateSeq);
  useEffect(() => {
    if (!open) return;
    const seqChanged = initialCreateSeq !== lastCreateSeqRef.current;
    lastCreateSeqRef.current = initialCreateSeq;
    if (initialCreate || seqChanged) {
      setCreateError(null);
      setPlanFeedback(null);
      setAutoPlanPopulated(false);
      setCreateAdvancedOpen(false);
      setCreateDraft(createDefaultSwarmDraft(t, { executionEngine: defaultExecutionEngine }));
      setCreateOpen(true);
    }
  }, [open, initialCreate, initialCreateSeq, defaultExecutionEngine, t]);

  const loadBoardDetail = useCallback(async (swarmId: string, silent = false) => {
    if (!swarmId) return;
    if (!silent) setLoadingBoard(true);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(swarmId)}`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        if (!silent) {
          const msg = await readErrorMessage(res, t("swarm.error.loadBoard"));
          setFeedback({ tone: "error", text: msg });
        }
        return;
      }
      const json = await res.json();
      const normalized = normalizeSwarmBoard(json);
      const nextUsage = normalizeSwarmUsageSummary(json);
      if (normalized && selectedBoardIdRef.current === swarmId) {
        boardRef.current = normalized;
        setBoard(normalized);
        setUsageSummary(nextUsage);
        upsertBoardSummary(normalized);
      }
    } catch (err) {
      if (!silent) {
        setFeedback({
          tone: "error",
          text: err instanceof Error ? err.message : t("swarm.error.network"),
        });
      }
    } finally {
      if (!silent) setLoadingBoard(false);
    }
  }, [t, upsertBoardSummary]);

  const loadBoards = useCallback(async (silent = false) => {
    if (!silent) setLoadingList(true);
    try {
      const params = new URLSearchParams();
      if (!silent) {
        params.set("includePresets", "1");
        if (cwd) params.set("cwd", cwd);
      }
      const query = params.toString();
      const res = await fetch(query ? `${SWARM_API_BASE}?${query}` : SWARM_API_BASE, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        if (!silent) {
          const msg = await readErrorMessage(res, t("swarm.error.loadList"));
          setFeedback({ tone: "error", text: msg });
        }
        return;
      }
      const json = (await res.json()) as { activeCount?: number; presets?: unknown };
      if (!silent && json.presets) {
        const normalizedPresets = normalizeSwarmPresetsPayload(json);
        setRolePresets(normalizedPresets.roles);
        setChainTemplates(normalizedPresets.chains);
      }
      const list = normalizeSwarmListResponse(json);
      const activeCount =
        typeof json.activeCount === "number"
          ? json.activeCount
          : list.filter((item) => item.status === "running" || item.activeWorkers > 0).length;
      publishBoards(list, activeCount);

      const currentId = selectedBoardIdRef.current;
      if (!currentId && list.length > 0) {
        setSelectedBoardId(list[0].id);
      } else if (currentId && list.length > 0 && !list.some((item) => item.id === currentId)) {
        setSelectedBoardId(list[0].id);
      } else if (list.length === 0) {
        setSelectedBoardId(null);
        setBoard(null);
      }
    } catch (err) {
      if (!silent) {
        setFeedback({
          tone: "error",
          text: err instanceof Error ? err.message : t("swarm.error.network"),
        });
      }
    } finally {
      if (!silent) setLoadingList(false);
    }
  }, [cwd, publishBoards, t]);

  // Initial list load when opened
  useEffect(() => {
    if (!open) return;
    void loadBoards(false);
  }, [open, loadBoards]);

  // Load detail & bind shared /api/events/multiplex?channels=swarm:<id> subscription
  useEffect(() => {
    // Reset all board-scoped transient UI state whenever switching or clearing the active board.
    conflictRequestSeqRef.current += 1;
    durablePreviewSeqRef.current += 1;
    setMessageTarget("all");
    setMessageText("");
    setSteerWorkerName(null);
    setSteerText("");
    setConfirmAction(null);
    setMergeTargetWorkerId(null);
    setConfirmRollbackRef(null);
    setDecisionInputs({});
    setExpandedDiffWorkers(new Set());
    setExpandedPatchKeys(new Set());
    setPatchCache({});
    setConflictFile(null);
    setConflictDetail(null);
    setConflictError(null);
    setConflictLoading(false);
    setConflictManualContent("");
    setDurablePreviewWorker(null);
    setDurablePreviewLoading(false);
    setDurablePreviewError(null);
    setDurablePreviewEntries([]);
    setFeedback(null);

    if (!open || !selectedBoardId) {
      setSyncIndicator("idle");
      return;
    }

    void loadBoardDetail(selectedBoardId, false);
    const activeId = selectedBoardId;
    const handle = subscribeSwarmBoardChannel({
      swarmId: activeId,
      onEvent: (payload) => {
        const prev = boardRef.current;
        const next = applySwarmRealtimeEvent(prev, payload);
        boardRef.current = next;
        setBoard(next);
        if (next === null && prev !== null) {
          void loadBoards(true);
        } else if (next) {
          upsertBoardSummary(next);
        }
        // Refresh diff summary when board or worker reaches a terminal milestone
        if (payload && typeof payload === "object") {
          const rec = payload as { type?: string; worker?: { status?: string }; board?: { status?: string } };
          if (
            rec.type === "board_updated" ||
            (rec.type === "worker_updated" && (rec.worker?.status === "done" || rec.worker?.status === "failed"))
          ) {
            void loadBoardDetail(activeId, true);
          }
        }
      },
      onSnapshot: (snapshotBoard) => {
        if (selectedBoardIdRef.current !== activeId) return;
        boardRef.current = snapshotBoard;
        setBoard(snapshotBoard);
        upsertBoardSummary(snapshotBoard);
      },
      onTransportChange: (_transport, indicator) => {
        setSyncIndicator(indicator);
      },
    });
    subRef.current = handle;

    return () => {
      handle.unsubscribe();
      if (subRef.current === handle) {
        subRef.current = null;
      }
    };
  }, [open, selectedBoardId, loadBoardDetail, loadBoards, upsertBoardSummary]);

  // Keep relative timestamps fresh while visible
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [open]);

  // Move focus into the dialog surface when opened so background composer never steals Escape.
  useLayoutEffect(() => {
    if (!open || mode === "inline") return;
    return focusModalPanel(document, panelRef.current, { restoreTextEntry: false });
  }, [open, mode]);

  // Escape closes nested dialogs/confirmations first, then closes panel (capture phase beats composer).
  useEffect(() => {
    if (!open || mode === "inline") return;
    return listenForStackedDialogEscape(document, () => {
      if (confirmBusyRef.current) return;
      if (confirmRollbackRefState.current) {
        setConfirmRollbackRef(null);
        return;
      }
      if (confirmActionRef.current) {
        setConfirmAction(null);
        return;
      }
      if (durablePreviewWorkerRef.current) {
        durablePreviewSeqRef.current += 1;
        setDurablePreviewWorker(null);
        setDurablePreviewLoading(false);
        return;
      }
      if (conflictDetailRef.current || conflictFileRef.current) {
        conflictRequestSeqRef.current += 1;
        setConflictFile(null);
        setConflictDetail(null);
        setConflictError(null);
        setConflictLoading(false);
        return;
      }
      onCloseRef.current?.();
    });
  }, [open, mode]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadBoards(true);
      if (selectedBoardIdRef.current) {
        await loadBoardDetail(selectedBoardIdRef.current, true);
      }
    } finally {
      setRefreshing(false);
    }
  }, [loadBoards, loadBoardDetail]);

  const handleToggleCreate = useCallback(() => {
    setCreateError(null);
    setPlanFeedback(null);
    setAutoPlanPopulated(false);
    setCreateOpen((prev) => {
      if (!prev) {
        setCreateAdvancedOpen(false);
        setCreateDraft(createDefaultSwarmDraft(t, { executionEngine: defaultExecutionEngine }));
      }
      return !prev;
    });
  }, [defaultExecutionEngine, t]);

  const handleAutoPlan = useCallback(async () => {
    if (creating || planningDraft) return;
    const goalText = createDraft.goal.trim();
    if (!goalText) {
      setCreateError(t("swarm.create.errGoalRequired"));
      return;
    }
    setCreateError(null);
    setPlanFeedback(null);
    setPlanningDraft(true);
    try {
      const res = await fetch(`${SWARM_API_BASE}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          goal: goalText,
          ...(sessionId ? { parentSessionId: sessionId } : {}),
          ...(cwd ? { cwd } : {}),
          isolation: createDraft.isolation,
          ...(() => {
            if (!createDraft.roleModels) return {};
            const cleaned: SwarmRoleModels = {};
            for (const k of SWARM_ROLE_MODEL_KEYS) {
              const v = createDraft.roleModels[k]?.trim();
              if (v) cleaned[k] = v;
            }
            return Object.keys(cleaned).length > 0 ? { roleModels: cleaned } : {};
          })(),
        }),
      });
      if (!res.ok) {
        const msg = await readErrorMessage(res, t("swarm.create.errPlan"));
        setPlanFeedback({ tone: "error", text: msg });
        return;
      }
      const json = (await res.json()) as {
        workers?: unknown[];
        usedLlm?: boolean;
        fallbackReason?: string;
      };
      const nextDraft = applyPlannedDagToDraft(createDraft, json, rolePresets);
      setCreateDraft(nextDraft);
      setAutoPlanPopulated(true);
      const count = nextDraft.workers.length;
      if (json.usedLlm) {
        setPlanFeedback({ tone: "ok", text: t("swarm.create.autoPlanReady", { count }) });
      } else {
        setPlanFeedback({
          tone: "ok",
          text: t("swarm.create.autoPlanFallback", {
            count,
            reason: json.fallbackReason || t("swarm.plan.modeAuto"),
          }),
        });
      }
    } catch (err) {
      setPlanFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : t("swarm.error.network"),
      });
    } finally {
      setPlanningDraft(false);
    }
  }, [createDraft, creating, planningDraft, sessionId, cwd, rolePresets, t]);

  const handleSubmitCreate = useCallback(async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    const validationErr = validateCreateSwarmDraft(createDraft);
    if (validationErr) {
      setCreateError(formatSwarmValidationError(validationErr, t));
      return;
    }
    setCreateError(null);
    setCreating(true);
    try {
      let parentSessionId = sessionId;
      if (!parentSessionId && onEnsureSession) {
        parentSessionId = await onEnsureSession();
        if (!parentSessionId) {
          setCreateError(t("swarm.error.ensureSession"));
          return;
        }
      }
      const hasCustomTasks = createDraft.workers.some((w) => w.task.trim().length > 0);
      const omitWorkersForAutoPlan =
        createDraft.autoPlan && !createDraft.chain?.trim() && !autoPlanPopulated && !hasCustomTasks;
      const payload = buildCreateSwarmPayload(createDraft, {
        sessionId: parentSessionId,
        cwd,
        omitWorkersForAutoPlan,
      });
      const res = await fetch(SWARM_API_BASE, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setCreateError(await readErrorMessage(res, t("swarm.error.create")));
        return;
      }
      const json = await res.json();
      const created = normalizeSwarmBoard(json);
      if (created) {
        boardRef.current = created;
        setBoard(created);
        setSelectedBoardId(created.id);
        upsertBoardSummary(created);
      } else {
        notifySwarmBoardsChanged();
      }
      setCreateOpen(false);
      setCreateAdvancedOpen(false);
      setPlanFeedback(null);
      setAutoPlanPopulated(false);
      setFeedback(null);
      void loadBoards(true);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : t("swarm.error.network"));
    } finally {
      setCreating(false);
    }
  }, [createDraft, creating, autoPlanPopulated, sessionId, cwd, onEnsureSession, t, loadBoards, upsertBoardSummary]);

  const handleResumeSwarm = useCallback(async () => {
    if (!board || resuming || stopping) return;
    setResuming(true);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action: "resume" }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = await res.json();
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setFeedback({ tone: "ok", text: t("swarm.resume.success") });
      void loadBoards(true);
      void loadBoardDetail(board.id, true);
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setResuming(false);
    }
  }, [board, resuming, stopping, t, loadBoards, loadBoardDetail, upsertBoardSummary]);

  const handleStopSwarm = useCallback(async () => {
    if (!board || stopping || resuming) return;
    setStopping(true);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action: "stop" }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = await res.json();
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      void loadBoards(true);
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setStopping(false);
    }
  }, [board, stopping, resuming, t, loadBoards, upsertBoardSummary]);

  const handleSubmitSteer = useCallback(async (worker: SwarmWorker) => {
    if (!board || steering) return;
    const instruction = steerText.trim();
    if (!instruction) return;
    setSteering(true);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "steer",
          worker: worker.name,
          workerId: worker.id,
          instruction,
          from: "user",
        }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = await res.json();
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setSteerWorkerName(null);
      setSteerText("");
      setFeedback({ tone: "ok", text: t("swarm.fleet.steerSuccess", { name: worker.name }) });
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setSteering(false);
    }
  }, [board, steering, steerText, t, upsertBoardSummary]);

  const handleResolveDecision = useCallback(async (worker: SwarmWorker, answer: string) => {
    if (!board || resolvingDecisionWorker) return;
    const cleanAnswer = answer.trim();
    if (!cleanAnswer) return;
    setResolvingDecisionWorker(worker.name);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "resolve_decision",
          worker: worker.name,
          workerId: worker.id,
          answer: cleanAnswer,
          resolvedBy: "user",
        }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = await res.json();
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setDecisionInputs((prev) => {
        const next = { ...prev };
        delete next[worker.name];
        return next;
      });
      setFeedback({ tone: "ok", text: t("swarm.decision.resolved", { name: worker.name }) });
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setResolvingDecisionWorker(null);
    }
  }, [board, resolvingDecisionWorker, t, upsertBoardSummary]);

  const handleSubmitMessage = useCallback(async (event: FormEvent) => {
    event.preventDefault();
    if (!board || sendingMessage) return;
    const text = composeTargetedMessage(messageTarget, messageText);
    if (!text) return;
    setSendingMessage(true);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "post_message",
          text,
          from: "user",
          kind: "update",
        }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = await res.json();
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setMessageText("");
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setSendingMessage(false);
    }
  }, [board, sendingMessage, messageTarget, messageText, t, upsertBoardSummary]);

  const handleConfirmMerge = useCallback(async () => {
    if (!board || mergeBusy || cleanupBusy) return;
    setMergeBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "merge",
          cleanup: false,
          ...(mergeTargetWorkerId ? { workerId: mergeTargetWorkerId } : {}),
        }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = (await res.json()) as {
        checkpointRef?: string;
        merges?: Array<{ workerName?: string }>;
        skipped?: Array<{ workerId: string; reason: string }>;
      };
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setConfirmAction(null);
      setMergeTargetWorkerId(null);
      const skippedText = Array.isArray(json.skipped) && json.skipped.length > 0 && (!json.merges || json.merges.length === 0)
        ? t("swarm.diff.mergeSkippedNote", { detail: json.skipped.map((s) => s.reason).join("；") })
        : "";
      if (skippedText) {
        setFeedback({ tone: "error", text: skippedText });
      } else {
        const refText = typeof json.checkpointRef === "string" && json.checkpointRef.trim()
          ? `${t("swarm.diff.mergeSuccess")} · ${t("swarm.diff.checkpointCreated", { ref: json.checkpointRef.trim() })}`
          : t("swarm.diff.mergeSuccess");
        setFeedback({ tone: "ok", text: refText });
      }
      void loadBoardDetail(board.id, true);
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setMergeBusy(false);
    }
  }, [board, mergeBusy, cleanupBusy, mergeTargetWorkerId, t, loadBoardDetail, upsertBoardSummary]);

  const handleConfirmCleanup = useCallback(async () => {
    if (!board || cleanupBusy || mergeBusy) return;
    setCleanupBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action: "cleanup" }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = await res.json();
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setConfirmAction(null);
      setFeedback({ tone: "ok", text: t("swarm.diff.cleanupSuccess") });
      void loadBoardDetail(board.id, true);
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setCleanupBusy(false);
    }
  }, [board, cleanupBusy, mergeBusy, t, loadBoardDetail, upsertBoardSummary]);

  const handleToggleDiffWorker = useCallback((workerId: string) => {
    setExpandedDiffWorkers((prev) => {
      const next = new Set(prev);
      if (next.has(workerId)) next.delete(workerId);
      else next.add(workerId);
      return next;
    });
  }, []);

  const handleTogglePatch = useCallback(async (workerId: string, filePath: string) => {
    if (!board) return;
    const targetBoardId = board.id;
    const key = `${workerId}\0${filePath}`;
    const wasExpanded = expandedPatchKeys.has(key);
    setExpandedPatchKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (wasExpanded || patchCache[key]?.patch !== undefined || patchCache[key]?.loading) return;
    setPatchCache((prev) => ({ ...prev, [key]: { loading: true } }));
    try {
      const params = new URLSearchParams({ patchWorker: workerId, patchFile: filePath });
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(targetBoardId)}?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (selectedBoardIdRef.current !== targetBoardId) return;
      if (!res.ok) {
        const msg = await readErrorMessage(res, t("swarm.error.action"));
        if (selectedBoardIdRef.current !== targetBoardId) return;
        setPatchCache((prev) => ({ ...prev, [key]: { error: msg } }));
        return;
      }
      const data = (await res.json()) as { patch?: string; truncated?: boolean };
      if (selectedBoardIdRef.current !== targetBoardId) return;
      setPatchCache((prev) => ({
        ...prev,
        [key]: { patch: typeof data.patch === "string" ? data.patch : "", truncated: Boolean(data.truncated) },
      }));
    } catch (err) {
      if (selectedBoardIdRef.current !== targetBoardId) return;
      setPatchCache((prev) => ({
        ...prev,
        [key]: { error: err instanceof Error ? err.message : t("swarm.error.network") },
      }));
    }
  }, [board, expandedPatchKeys, patchCache, t]);

  const handleRequestMergeWorker = useCallback((workerId: string) => {
    setMergeTargetWorkerId(workerId);
    setConfirmAction("merge");
  }, []);

  const handleOpenConflictResolver = useCallback(async (filePath: string) => {
    if (!board) return;
    const targetBoardId = board.id;
    if (conflictFile === filePath) {
      conflictRequestSeqRef.current += 1;
      setConflictFile(null);
      setConflictDetail(null);
      setConflictError(null);
      setConflictLoading(false);
      return;
    }
    const seq = ++conflictRequestSeqRef.current;
    setConflictFile(filePath);
    setConflictDetail(null);
    setConflictError(null);
    setConflictLoading(true);
    try {
      const params = new URLSearchParams({ conflictFile: filePath });
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(targetBoardId)}?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (conflictRequestSeqRef.current !== seq || selectedBoardIdRef.current !== targetBoardId) return;
      if (!res.ok) {
        const errMsg = await readErrorMessage(res, t("swarm.error.action"));
        if (conflictRequestSeqRef.current !== seq || selectedBoardIdRef.current !== targetBoardId) return;
        setConflictError(errMsg);
        return;
      }
      const data = (await res.json()) as { conflict?: SwarmWorktreeConflictDetail };
      if (conflictRequestSeqRef.current !== seq || selectedBoardIdRef.current !== targetBoardId) return;
      const detail = data.conflict ?? null;
      setConflictDetail(detail);
      if (detail) {
        setConflictManualContent(
          detail.mergedPreview
          ?? detail.current.content
          ?? detail.workers[0]?.content
          ?? "",
        );
      }
    } catch (err) {
      if (conflictRequestSeqRef.current !== seq || selectedBoardIdRef.current !== targetBoardId) return;
      setConflictError(err instanceof Error ? err.message : t("swarm.error.network"));
    } finally {
      if (conflictRequestSeqRef.current === seq) {
        setConflictLoading(false);
      }
    }
  }, [board, conflictFile, t]);

  const handleResolveConflict = useCallback(async (
    strategy: SwarmConflictResolutionStrategy,
    workerId?: string,
  ) => {
    if (!board || !conflictFile || conflictResolving) return;
    setConflictResolving(true);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "resolve_conflict",
          filePath: conflictFile,
          strategy,
          ...(workerId ? { workerId } : {}),
          ...(strategy === "manual" ? { content: conflictManualContent } : {}),
          resolvedBy: "user",
        }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = await res.json();
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setFeedback({ tone: "ok", text: t("swarm.conflict.resolvedOk", { file: conflictFile }) });
      setConflictFile(null);
      setConflictDetail(null);
      void loadBoardDetail(board.id, true);
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setConflictResolving(false);
    }
  }, [board, conflictFile, conflictManualContent, conflictResolving, loadBoardDetail, t, upsertBoardSummary]);

  const loadDurablePreview = useCallback(async (worker: SwarmWorker) => {
    const sid = worker.durableSessionId?.trim();
    if (!sid) return;
    const seq = ++durablePreviewSeqRef.current;
    const targetBoardId = selectedBoardIdRef.current;
    setDurablePreviewWorker(worker);
    setDurablePreviewLoading(true);
    setDurablePreviewError(null);
    try {
      const res = await fetch(`/api/durable?sessionId=${encodeURIComponent(sid)}&includeEntries=1`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const json = (await res.json()) as {
        error?: string;
        conversationState?: {
          entries?: Array<{ id: number; kind: string; role?: string; text: string }>;
        } | null;
      };
      if (durablePreviewSeqRef.current !== seq || selectedBoardIdRef.current !== targetBoardId) return;
      if (!res.ok) {
        setDurablePreviewError(json.error || t("swarm.error.action"));
        setDurablePreviewEntries([]);
        return;
      }
      setDurablePreviewEntries(Array.isArray(json.conversationState?.entries) ? json.conversationState.entries : []);
    } catch (err) {
      if (durablePreviewSeqRef.current !== seq || selectedBoardIdRef.current !== targetBoardId) return;
      setDurablePreviewError(err instanceof Error ? err.message : t("swarm.error.network"));
      setDurablePreviewEntries([]);
    } finally {
      if (durablePreviewSeqRef.current === seq) {
        setDurablePreviewLoading(false);
      }
    }
  }, [t]);

  const handleInspectWorkerSession = useCallback((worker: SwarmWorker) => {
    if (worker.subagentSessionId && onOpenWorkerSession) {
      onOpenWorkerSession(worker.subagentSessionId, worker.name);
      return;
    }
    if (worker.durableSessionId) {
      void loadDurablePreview(worker);
      return;
    }
    if (worker.subagentSessionId && onOpenWorkerSession === undefined) {
      return;
    }
  }, [loadDurablePreview, onOpenWorkerSession]);

  const handleConfirmRollbackCheckpoint = useCallback(async (checkpointRef: string) => {
    if (!board || rollingBackCheckpoint) return;
    setRollingBackCheckpoint(true);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "rollback_checkpoint",
          checkpointRef,
          requestedBy: "user",
        }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = (await res.json()) as {
        restoredRef?: string;
        restoredFilesCount?: number;
      };
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setConfirmRollbackRef(null);
      setFeedback({
        tone: "ok",
        text: t("swarm.diff.rollbackSuccess", {
          ref: json.restoredRef || checkpointRef,
          count: typeof json.restoredFilesCount === "number" ? json.restoredFilesCount : 0,
        }),
      });
      void loadBoardDetail(board.id, true);
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setRollingBackCheckpoint(false);
    }
  }, [board, loadBoardDetail, rollingBackCheckpoint, t, upsertBoardSummary]);

  const handleRerunWorker = useCallback(async (
    worker: SwarmWorker,
    params: { instruction?: string; model?: string; cascadeDownstream: boolean },
  ) => {
    if (!board || rerunningWorker) return;
    setRerunningWorker(worker.name);
    setFeedback(null);
    try {
      const res = await fetch(`${SWARM_API_BASE}/${encodeURIComponent(board.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "rerun_worker",
          worker: worker.name,
          workerId: worker.id,
          ...(params.instruction?.trim() ? { instruction: params.instruction.trim() } : {}),
          ...(params.model !== undefined ? { model: params.model.trim() } : {}),
          cascadeDownstream: params.cascadeDownstream,
          requestedBy: "user",
        }),
      });
      if (!res.ok) {
        setFeedback({ tone: "error", text: await readErrorMessage(res, t("swarm.error.action")) });
        return;
      }
      const json = await res.json();
      const updated = normalizeSwarmBoard(json);
      if (updated) {
        boardRef.current = updated;
        setBoard(updated);
        upsertBoardSummary(updated);
      }
      setFeedback({ tone: "ok", text: t("swarm.rerun.startedOk", { name: worker.name }) });
      void loadBoards(true);
    } catch (err) {
      setFeedback({ tone: "error", text: err instanceof Error ? err.message : t("swarm.error.network") });
    } finally {
      setRerunningWorker(null);
    }
  }, [board, loadBoards, rerunningWorker, t, upsertBoardSummary]);

  if (!open) return null;

  return (
    <>
      {mode === "drawer" && (
        <div
          className="swarm-panel-backdrop"
          aria-hidden="true"
          onClick={() => onClose?.()}
        />
      )}
      <SwarmPanelView
        boards={boards}
        selectedBoardId={selectedBoardId}
        board={board}
        loadingList={loadingList}
        loadingBoard={loadingBoard}
        refreshing={refreshing}
        syncIndicator={syncIndicator}
        mode={mode}
        panelRef={panelRef}
        createOpen={createOpen}
        createDraft={createDraft}
        createError={createError}
        creating={creating}
        stopping={stopping}
        steerWorkerName={steerWorkerName}
        steerText={steerText}
        steering={steering}
        messageTarget={messageTarget}
        messageText={messageText}
        sendingMessage={sendingMessage}
        expandedDiffWorkers={expandedDiffWorkers}
        diffViewMode={diffViewMode}
        onChangeDiffViewMode={setDiffViewMode}
        expandedPatchKeys={expandedPatchKeys}
        patchCache={patchCache}
        onTogglePatch={(workerId, filePath) => void handleTogglePatch(workerId, filePath)}
        mergeTargetWorkerId={mergeTargetWorkerId}
        onRequestMergeWorker={handleRequestMergeWorker}
        usageSummary={usageSummary}
        confirmAction={confirmAction}
        mergeBusy={mergeBusy}
        cleanupBusy={cleanupBusy}
        feedback={feedback}
        nowMs={nowMs}
        t={t}
        onSelectBoard={(id) => {
          setSelectedBoardId(id);
          setSteerWorkerName(null);
          setConfirmAction(null);
          setMessagesExpanded(false);
        }}
        onRefresh={() => void handleRefresh()}
        onToggleCreate={handleToggleCreate}
        createAdvancedOpen={createAdvancedOpen}
        onToggleCreateAdvanced={() => setCreateAdvancedOpen((v) => !v)}
        messagesExpanded={messagesExpanded}
        onToggleMessagesExpanded={() => setMessagesExpanded((v) => !v)}
        onBackToTasks={onBackToTasks}
        onOpenGitDiffReview={onOpenGitDiffReview}
        onUpdateCreateDraft={setCreateDraft}
        onSubmitCreate={handleSubmitCreate}
        onStopSwarm={() => void handleStopSwarm()}
        onClose={onClose}
        onOpenSteer={(name) => {
          setSteerWorkerName((prev) => (prev === name ? null : name));
          setSteerText("");
        }}
        onCancelSteer={() => {
          setSteerWorkerName(null);
          setSteerText("");
        }}
        onSteerTextChange={setSteerText}
        onSubmitSteer={(worker) => void handleSubmitSteer(worker)}
        onPickMessageTarget={(target) => {
          setMessageTarget(target);
          setMessagesExpanded(true);
        }}
        onMessageTextChange={setMessageText}
        onSubmitMessage={handleSubmitMessage}
        onToggleDiffWorker={handleToggleDiffWorker}
        onRequestConfirm={(nextAction) => { if (nextAction !== "merge") setMergeTargetWorkerId(null); setConfirmAction(nextAction); }}
        onConfirmMerge={() => void handleConfirmMerge()}
        onConfirmCleanup={() => void handleConfirmCleanup()}
        onDismissFeedback={() => setFeedback(null)}
        rolePresets={rolePresets}
        chainTemplates={chainTemplates}
        decisionInputs={decisionInputs}
        resolvingDecisionWorker={resolvingDecisionWorker}
        onDecisionInputChange={(workerName, text) =>
          setDecisionInputs((prev) => ({ ...prev, [workerName]: text }))
        }
        onResolveDecision={(worker, answer) => void handleResolveDecision(worker, answer)}
        planningDraft={planningDraft}
        planFeedback={planFeedback}
        resuming={resuming}
        onAutoPlan={() => void handleAutoPlan()}
        onResumeSwarm={() => void handleResumeSwarm()}
        conflictFile={conflictFile}
        conflictDetail={conflictDetail}
        conflictLoading={conflictLoading}
        conflictError={conflictError}
        conflictManualContent={conflictManualContent}
        conflictResolving={conflictResolving}
        onOpenConflictResolver={(fp) => void handleOpenConflictResolver(fp)}
        onCloseConflictResolver={() => { setConflictFile(null); setConflictDetail(null); setConflictError(null); }}
        onConflictManualContentChange={setConflictManualContent}
        onResolveConflict={(strategy, workerId) => void handleResolveConflict(strategy, workerId)}
        rerunningWorker={rerunningWorker}
        onRerunWorker={(w, p) => void handleRerunWorker(w, p)}
        rollingBackCheckpoint={rollingBackCheckpoint}
        confirmRollbackRef={confirmRollbackRef}
        onRequestRollbackConfirm={setConfirmRollbackRef}
        onConfirmRollbackCheckpoint={(ref) => void handleConfirmRollbackCheckpoint(ref)}
        onInspectWorkerSession={
          onOpenWorkerSession || board?.workers.some((w) => Boolean(w.durableSessionId))
            ? handleInspectWorkerSession
            : undefined
        }
      />
      {durablePreviewWorker && (
        <div
          className="swarm-confirm-box"
          role="dialog"
          aria-label={t("swarm.durablePreview.title", { name: durablePreviewWorker.name })}
          data-swarm-durable-preview={durablePreviewWorker.name}
          style={{
            position: "fixed",
            right: 20,
            bottom: 20,
            width: "min(520px, calc(100vw - 32px))",
            maxHeight: "60vh",
            zIndex: 1200,
            display: "flex",
            flexDirection: "column",
            gap: 8,
            boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <strong style={{ fontSize: 12 }}>
              {t("swarm.durablePreview.title", { name: durablePreviewWorker.name })}
            </strong>
            <div className="swarm-btn-group">
              <button
                type="button"
                className="swarm-btn is-sm"
                disabled={durablePreviewLoading}
                onClick={() => void loadDurablePreview(durablePreviewWorker)}
              >
                {t("swarm.durablePreview.refresh")}
              </button>
              <button
                type="button"
                className="swarm-btn is-sm"
                onClick={() => setDurablePreviewWorker(null)}
              >
                {t("swarm.close")}
              </button>
            </div>
          </div>
          <div style={{ overflowY: "auto", maxHeight: "42vh", fontSize: 12, display: "flex", flexDirection: "column", gap: 6 }}>
            {durablePreviewLoading ? (
              <div className="swarm-section-meta">{t("swarm.durablePreview.loading")}</div>
            ) : durablePreviewError ? (
              <div className="swarm-section-meta" style={{ color: "#ef4444" }}>{durablePreviewError}</div>
            ) : durablePreviewEntries.length === 0 ? (
              <div className="swarm-section-meta">{t("swarm.durablePreview.empty")}</div>
            ) : (
              durablePreviewEntries.map((entry) => (
                <div key={entry.id} style={{ padding: "6px 8px", borderRadius: 6, background: "rgba(128,128,128,0.08)" }}>
                  <div className="swarm-section-meta" style={{ marginBottom: 2 }}>
                    {"#" + entry.id + " · " + (entry.role || entry.kind)}
                  </div>
                  <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    {entry.text || "—"}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Pure presentational view of the Swarm collaboration board for deterministic tests and rendering. */
export function SwarmPanelView(props: SwarmPanelViewProps) {
  const {
    boards,
    selectedBoardId,
    board,
    loadingList,
    loadingBoard,
    refreshing,
    syncIndicator,
    mode,
    createOpen,
    createDraft,
    createError,
    creating,
    stopping,
    steerWorkerName,
    steerText,
    steering,
    messageTarget,
    messageText,
    sendingMessage,
    expandedDiffWorkers,
    confirmAction,
    mergeBusy,
    cleanupBusy,
    feedback,
    nowMs,
    t,
    rolePresets = SWARM_BUILTIN_ROLE_PRESETS,
    chainTemplates = SWARM_BUILTIN_CHAINS,
    decisionInputs = {},
    resolvingDecisionWorker = null,
    planningDraft = false,
    planFeedback = null,
    resuming = false,
    usageSummary = null,
    diffViewMode = "by_worker",
    expandedPatchKeys = new Set<string>(),
    patchCache = {},
    mergeTargetWorkerId = null,
    conflictFile = null,
    conflictDetail = null,
    conflictLoading = false,
    conflictError = null,
    conflictManualContent = "",
    conflictResolving = false,
    rerunningWorker = null,
    createAdvancedOpen = false,
    onToggleCreateAdvanced,
    messagesExpanded = false,
    onToggleMessagesExpanded,
    onBackToTasks,
    onOpenGitDiffReview,
  } = props;
  const uiLocale = detectSwarmUiLocale(t);
  const selectedChain = chainTemplates.find((c) => c.id === createDraft.chain || c.name === createDraft.chain) ?? null;
  const activeStrategyId = inferDraftStrategyId(createDraft);
  const strategyCardOptions: ReadonlyArray<{
    id: SwarmStrategyPresetId;
    badge: string;
    title: string;
    desc: string;
  }> = useMemo(() => {
    if (uiLocale === "en") {
      return [
        { id: "research", badge: "Read-only", title: "Parallel Research", desc: "Analyze and inspect in parallel without editing files" },
        { id: "pipeline", badge: "Worktree", title: "Dev & Verify", desc: "Code in isolated branch, gate-check, then deliver" },
        { id: "parallel", badge: "Branches", title: "Compare Approaches", desc: "Run parallel Worktree attempts and review diffs" },
      ];
    }
    if (uiLocale === "zh-TW") {
      return [
        { id: "research", badge: "唯讀", title: "並行調研分析", desc: "多角度唯讀分析與巡檢，不改寫工作區" },
        { id: "pipeline", badge: "流水線", title: "開發並驗收", desc: "獨立分支編碼與門禁驗證串聯，安全合併交付" },
        { id: "parallel", badge: "多分支", title: "多方案對比", desc: "多 Worktree 獨立試探對比，擇優合併" },
      ];
    }
    return [
      { id: "research", badge: "只读", title: "并行调研分析", desc: "多角度只读分析与巡检，不改写工作区" },
      { id: "pipeline", badge: "推荐", title: "开发并验收流水线", desc: "隔离编码与门禁验证串联，安全合并交付" },
      { id: "parallel", badge: "多分支", title: "多方案对比隔离", desc: "多 Worktree 独立试探对比，择优合并" },
    ];
  }, [uiLocale]);

  const sortedWorkers = useMemo(
    () => (board ? sortSwarmWorkers(board.workers) : []),
    [board],
  );
  const stats = useMemo(
    () => (board ? computeSwarmStats(board) : null),
    [board],
  );
  const workerNames = useMemo(
    () => (board ? board.workers.map((w) => w.name) : []),
    [board],
  );
  const aggregatedFiles = useMemo(
    () => (board ? aggregateSwarmWorktreeDiffs(board.diffSummaries) : []),
    [board],
  );
  const computedUsageSummary = useMemo(() => {
    if (usageSummary && usageSummary.totalTokens > 0) return usageSummary;
    if (board?.usageSummary && board.usageSummary.totalTokens > 0) return board.usageSummary;
    if (!board) return null;
    let totalInput = 0, totalOutput = 0, totalCacheRead = 0, totalCacheWrite = 0, totalTokens = 0, totalCost = 0;
    let hasCost = false, count = 0;
    for (const w of board.workers) {
      if (!w.usage || w.usage.totalTokens <= 0) continue;
      count += 1;
      totalInput += w.usage.input;
      totalOutput += w.usage.output;
      totalCacheRead += w.usage.cacheRead;
      totalCacheWrite += w.usage.cacheWrite;
      totalTokens += w.usage.totalTokens;
      if (typeof w.usage.cost === "number" && Number.isFinite(w.usage.cost)) { totalCost += w.usage.cost; hasCost = true; }
    }
    if (count === 0) return null;
    return { totalInput, totalOutput, totalCacheRead, totalCacheWrite, totalTokens, totalCost: hasCost ? totalCost : null, workerCountWithUsage: count, byWorker: {} };
  }, [board, usageSummary]);
  const mergeTargetDiff = useMemo(
    () => (mergeTargetWorkerId && board ? board.diffSummaries.find((d) => d.workerId === mergeTargetWorkerId || d.workerName === mergeTargetWorkerId) ?? null : null),
    [board, mergeTargetWorkerId],
  );

  const syncLabelKey =
    syncIndicator === "idle"
      ? "swarm.sync.idle"
      : syncIndicator === "live"
        ? "swarm.sync.live"
        : syncIndicator === "connecting"
          ? "swarm.sync.connecting"
          : syncIndicator === "polling"
            ? "swarm.sync.polling"
            : "swarm.sync.offline";

  const addDraftWorker = () => {
    const nextIdx = createDraft.workers.length + 1;
    const nextWorker: SwarmCreateWorkerDraft = {
      name: `worker-${nextIdx}`,
      role: t("swarm.create.defaultRoleImpl"),
      task: "",
      needsText: "",
      isolation: createDraft.isolation,
      onUpstreamFailure: "skip",
      gateCommand: "",
    };
    props.onUpdateCreateDraft({
      ...createDraft,
      workers: [...createDraft.workers, nextWorker],
    });
  };

  const updateDraftWorker = (index: number, patch: Partial<SwarmCreateWorkerDraft>) => {
    const nextWorkers = createDraft.workers.map((item, idx) =>
      idx === index ? { ...item, ...patch } : item,
    );
    props.onUpdateCreateDraft({ ...createDraft, workers: nextWorkers });
  };

  const removeDraftWorker = (index: number) => {
    if (createDraft.workers.length <= 1) return;
    props.onUpdateCreateDraft({
      ...createDraft,
      workers: createDraft.workers.filter((_, idx) => idx !== index),
    });
  };

  const handleMessageKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing && !sendingMessage && messageText.trim()) {
      event.preventDefault();
      props.onSubmitMessage(event as unknown as FormEvent);
    }
  };

  return (
    <aside
      ref={props.panelRef}
      tabIndex={mode === "inline" ? undefined : -1}
      role={mode === "inline" ? "region" : "dialog"}
      aria-modal={mode === "drawer" ? true : undefined}
      aria-label={t("swarm.panelLabel")}
      className={`swarm-panel${mode === "inline" ? " is-inline" : mode === "topbar" ? " is-topbar" : ""}`}
      data-swarm-panel="true"
      style={{ outline: "none" }}
    >
      {/* 1. Top Control Bar */}
      <header className="swarm-header">
        <div className="swarm-header-row">
          <div className="swarm-header-brand">
            {onBackToTasks && (
              <button
                type="button"
                className="swarm-btn is-sm swarm-back-btn"
                onClick={onBackToTasks}
                data-swarm-action="back-to-tasks"
              >
                {uiLocale === "en" ? "← All Tasks" : uiLocale === "zh-TW" ? "← 任務列表" : "← 任务列表"}
              </button>
            )}
            <span className="swarm-title-icon">
              <SwarmIcon size={14} />
            </span>
            <h2 className="swarm-title">{t("swarm.title")}</h2>
            {boards.length > 0 && (
              <select
                className="swarm-board-select"
                aria-label={t("swarm.board.selectLabel")}
                value={selectedBoardId ?? ""}
                onChange={(event) => props.onSelectBoard(event.target.value)}
              >
                {boards.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="swarm-worker-badges">
            {board && (
              <span className={`swarm-badge is-${boardStatusTone(board.status)}`} data-swarm-board-status={board.status}>
                {t(`swarm.boardStatus.${board.status}`)}
              </span>
            )}
            <span className={`swarm-sync-pill is-${syncIndicator}`} data-swarm-sync={syncIndicator}>
              <span className="swarm-sync-dot" aria-hidden="true" />
              <span>{t(syncLabelKey)}</span>
            </span>
          </div>
        </div>

        <div className="swarm-btn-group" data-swarm-toolbar="true">
          <button
            type="button"
            className={`swarm-btn${createOpen ? " is-active" : " is-primary"}`}
            onClick={props.onToggleCreate}
            aria-expanded={createOpen}
            data-swarm-action="toggle-create"
          >
            <PlusIcon />
            <span>{createOpen ? t("swarm.hideCreate") : t("swarm.newSwarm")}</span>
          </button>
          <button
            type="button"
            className="swarm-btn"
            onClick={props.onRefresh}
            disabled={refreshing}
            data-swarm-action="refresh"
          >
            <RefreshIcon spinning={refreshing} />
            <span>{refreshing ? t("swarm.refreshing") : t("swarm.refresh")}</span>
          </button>
          <button
            type="button"
            className="swarm-btn is-danger"
            onClick={props.onStopSwarm}
            disabled={!board || !stats?.isActive || stopping}
            data-swarm-action="stop"
          >
            <StopIcon />
            <span>{stopping ? t("swarm.stopping") : t("swarm.stopSwarm")}</span>
          </button>
          {props.onClose && (
            <button
              type="button"
              className="swarm-btn"
              onClick={props.onClose}
              aria-label={t("swarm.close")}
              data-swarm-action="close"
            >
              <CloseIcon />
              <span>{t("swarm.close")}</span>
            </button>
          )}
        </div>
      </header>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          className={`swarm-banner is-${feedback.tone}`}
        >
          <span className="swarm-banner-text">{feedback.text}</span>
          <button
            type="button"
            className="swarm-btn is-sm"
            onClick={props.onDismissFeedback}
          >
            {t("swarm.common.dismiss")}
          </button>
        </div>
      )}

      {/* Main Scrollable Body */}
      <div className="swarm-body">
        {/* Collapsible New Swarm Creation Form */}
        {createOpen && (
          <form className="swarm-create-card" onSubmit={props.onSubmitCreate} data-swarm-create-form="true">
            <div className="swarm-create-heading">
              <span>{t("swarm.create.title")}</span>
            </div>

            {createError && (
              <div role="alert" className="swarm-banner is-error" style={{ margin: 0 }}>
                <span className="swarm-banner-text">{createError}</span>
              </div>
            )}

            <div className="swarm-form-grid">
              <label className="swarm-field is-full">
                <span className="swarm-field-label">
                  {uiLocale === "en" ? "1. What should the agents do?" : uiLocale === "zh-TW" ? "1. 想讓多代理共同完成什麼目標？" : "1. 想让多代理协同完成什么目标？"}
                </span>
                <textarea
                  className="swarm-textarea"
                  data-swarm-goal-input="true"
                  value={createDraft.goal}
                  placeholder={t("swarm.create.goalPlaceholder")}
                  onChange={(event) =>
                    props.onUpdateCreateDraft({ ...createDraft, goal: event.target.value })
                  }
                />
              </label>

              <div className="swarm-field is-full">
                <span className="swarm-field-label">
                  {uiLocale === "en" ? "2. Collaboration Strategy" : uiLocale === "zh-TW" ? "2. 選擇協作策略" : "2. 选择协作策略"}
                </span>
                <div className="swarm-strategy-grid" role="radiogroup" aria-label={uiLocale === "en" ? "Collaboration Strategy" : "协作策略"}>
                  {strategyCardOptions.map((option) => {
                    const selected = activeStrategyId === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-swarm-strategy={option.id}
                        className={`swarm-strategy-card${selected ? " is-selected" : ""}`}
                        onClick={() =>
                          props.onUpdateCreateDraft(
                            applyStrategyPresetToDraft(createDraft, option.id, chainTemplates, rolePresets),
                          )
                        }
                      >
                        <div className="swarm-strategy-card-top">
                          <span className="swarm-strategy-card-title">{option.title}</span>
                          <span className="swarm-strategy-card-badge">{option.badge}</span>
                        </div>
                        <span className="swarm-strategy-card-desc">{option.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="swarm-field is-full">
                <label className="swarm-worktree-toggle-card">
                  <input
                    type="checkbox"
                    data-swarm-worktree-toggle="true"
                    checked={createDraft.isolation === "worktree"}
                    onChange={(event) =>
                      props.onUpdateCreateDraft(
                        applyDraftIsolationToggle(createDraft, event.target.checked, rolePresets),
                      )
                    }
                  />
                  <span className="swarm-worktree-toggle-copy">
                    <strong>
                      {uiLocale === "en"
                        ? "Git Worktree Isolation (recommended for code edits)"
                        : uiLocale === "zh-TW"
                          ? "Git Worktree 獨立分支隔離（寫碼推薦）"
                          : "Git Worktree 独立分支隔离（写代码推荐）"}
                    </strong>
                    <span className="swarm-chain-hint">
                      {uiLocale === "en"
                        ? "Each write worker edits in its own branch; inspect diff before merging into workspace."
                        : uiLocale === "zh-TW"
                          ? "每位寫碼成員於獨立 Worktree 工作，產出 Diff 審閱後再合入主工作區。"
                          : "每位写码成员在独立 Worktree 工作，产出 Diff 审阅后再安全合入主工作区。"}
                    </span>
                  </span>
                </label>
              </div>
            </div>

            <button
              type="button"
              className="swarm-collapsible-trigger"
              data-swarm-action="toggle-create-advanced"
              aria-expanded={createAdvancedOpen}
              onClick={() => onToggleCreateAdvanced?.()}
            >
              <span>{createAdvancedOpen ? "▾" : "▸"}</span>
              <span>
                {uiLocale === "en"
                  ? "Advanced parameters & custom DAG"
                  : uiLocale === "zh-TW"
                    ? "高級參數與自訂編排（引擎 / 範本 / 並行數 / DAG）"
                    : "高级参数与自定义编排（引擎 / 编排链 / 并发 / DAG）"}
              </span>
            </button>

            {createAdvancedOpen && (
              <div className="swarm-advanced-collapse" data-swarm-create-advanced="true">
                <div className="swarm-form-grid">
                  <label className="swarm-field is-full">
                    <span className="swarm-field-label">{t("swarm.create.chainLabel")}</span>
                    <select
                      className="swarm-select"
                      data-swarm-chain-select="true"
                      value={createDraft.chain ?? ""}
                      onChange={(event) =>
                        props.onUpdateCreateDraft(
                          applyChainTemplateToDraft(createDraft, event.target.value, chainTemplates, rolePresets),
                        )
                      }
                    >
                      <option value="">{t("swarm.create.chainCustom")}</option>
                      {chainTemplates.map((chain) => (
                        <option key={chain.id} value={chain.id}>
                          {chain.label}
                        </option>
                      ))}
                    </select>
                    {selectedChain?.description && (
                      <span className="swarm-chain-hint">{selectedChain.description}</span>
                    )}
                  </label>

                  <label className="swarm-field is-full">
                    <span className="swarm-field-label">{t("swarm.create.titleLabel")}</span>
                    <input
                      type="text"
                      className="swarm-input"
                      value={createDraft.title}
                      placeholder={t("swarm.create.titlePlaceholder")}
                      onChange={(event) =>
                        props.onUpdateCreateDraft({ ...createDraft, title: event.target.value })
                      }
                    />
                  </label>

                  <div className="swarm-field is-full">
                    <div className="swarm-auto-plan-row">
                      <label className="swarm-auto-plan-check">
                        <input
                          type="checkbox"
                          data-swarm-auto-plan-toggle="true"
                          checked={createDraft.autoPlan}
                          onChange={(event) =>
                            props.onUpdateCreateDraft({ ...createDraft, autoPlan: event.target.checked })
                          }
                        />
                        <span>{t("swarm.create.autoPlanToggle")}</span>
                      </label>
                      <button
                        type="button"
                        className="swarm-btn is-sm"
                        onClick={props.onAutoPlan}
                        disabled={creating || planningDraft || !createDraft.goal.trim()}
                        data-swarm-action="auto-plan"
                      >
                        {planningDraft ? t("swarm.create.autoPlanning") : t("swarm.create.autoPlanButton")}
                      </button>
                    </div>
                    <span className="swarm-chain-hint">{t("swarm.create.autoPlanHint")}</span>
                    {planFeedback && (
                      <div
                        role={planFeedback.tone === "error" ? "alert" : "status"}
                        className={`swarm-banner is-${planFeedback.tone}`}
                        style={{ margin: "4px 0 0" }}
                        data-swarm-plan-feedback={planFeedback.tone}
                      >
                        <span className="swarm-banner-text">{planFeedback.text}</span>
                      </div>
                    )}
                  </div>

                  <label className="swarm-field">
                    <span className="swarm-field-label">{t("swarm.create.concurrency")}</span>
                    <div className="swarm-range-row">
                      <input
                        type="range"
                        min={SWARM_MIN_CONCURRENCY}
                        max={SWARM_MAX_CONCURRENCY}
                        step={1}
                        value={createDraft.maxConcurrency}
                        onChange={(event) =>
                          props.onUpdateCreateDraft({
                            ...createDraft,
                            maxConcurrency: clampConcurrency(Number(event.target.value)),
                          })
                        }
                      />
                      <span className="swarm-range-value">{createDraft.maxConcurrency}</span>
                    </div>
                  </label>

                  <label className="swarm-field">
                    <span className="swarm-field-label">{t("swarm.create.isolation")}</span>
                    <select
                      className="swarm-select"
                      value={createDraft.isolation}
                      onChange={(event) =>
                        props.onUpdateCreateDraft({
                          ...createDraft,
                          isolation: event.target.value as SwarmIsolationMode,
                        })
                      }
                    >
                      <option value="worktree">{t("swarm.isolation.worktree")}</option>
                      <option value="shared">{t("swarm.isolation.shared")}</option>
                    </select>
                  </label>

                  <label className="swarm-field">
                    <span className="swarm-field-label">{t("swarm.create.engineLabel")}</span>
                    <select
                      className="swarm-select"
                      data-swarm-engine-select="true"
                      value={createDraft.executionEngine ?? "pi"}
                      onChange={(event) => {
                        const engine = event.target.value as SwarmWorkerExecutionEngine;
                        props.onUpdateCreateDraft({
                          ...createDraft,
                          executionEngine: engine,
                          ...(engine === "codex" || engine === "acp" ? { executionBackend: "subagent" } : {}),
                        });
                      }}
                    >
                      <option value="pi">{t("swarm.engine.pi")}</option>
                      <option value="codex">{t("swarm.engine.codex")}</option>
                      <option value="acp">{t("swarm.engine.acp")}</option>
                    </select>
                  </label>

                  <div className="swarm-field is-full">
                    <label className="swarm-auto-plan-check">
                      <input
                        type="checkbox"
                        data-swarm-durable-toggle="true"
                        disabled={createDraft.executionEngine === "codex" || createDraft.executionEngine === "acp"}
                        checked={createDraft.executionBackend === "durable" && createDraft.executionEngine !== "codex" && createDraft.executionEngine !== "acp"}
                        onChange={(event) =>
                          props.onUpdateCreateDraft({
                            ...createDraft,
                            executionBackend: event.target.checked ? "durable" : "subagent",
                          })
                        }
                      />
                      <span>{t("swarm.create.durableToggle")}</span>
                    </label>
                    <span className="swarm-chain-hint">{t("swarm.create.durableHint")}</span>
                  </div>

                  <div className="swarm-field is-full">
                    <label className="swarm-auto-plan-check">
                      <input
                        type="checkbox"
                        data-swarm-auto-resume-toggle="true"
                        checked={createDraft.autoResume !== false}
                        onChange={(event) =>
                          props.onUpdateCreateDraft({
                            ...createDraft,
                            autoResume: event.target.checked,
                          })
                        }
                      />
                      <span>{t("swarm.create.autoResumeToggle")}</span>
                    </label>
                    <span className="swarm-chain-hint">{t("swarm.create.autoResumeHint")}</span>
                  </div>
                </div>

                <div className="swarm-draft-workers" data-swarm-role-models-section="true">
                  <div className="swarm-draft-workers-head">
                    <span className="swarm-field-label">{t("swarm.create.roleModelsTitle")}</span>
                  </div>
                  <div className="swarm-form-grid">
                    {SWARM_ROLE_MODEL_KEYS.map((roleKey) => (
                      <label key={roleKey} className="swarm-field">
                        <span className="swarm-field-label">{t(`swarm.create.roleModel.${roleKey}`)}</span>
                        <input
                          type="text"
                          className="swarm-input"
                          data-swarm-role-model={roleKey}
                          value={createDraft.roleModels?.[roleKey] ?? ""}
                          placeholder={t("swarm.create.roleModelsPlaceholder")}
                          onChange={(event) => {
                            const nextRoleModels: SwarmRoleModels = {
                              ...(createDraft.roleModels ?? {}),
                              [roleKey]: event.target.value,
                            };
                            props.onUpdateCreateDraft({
                              ...createDraft,
                              roleModels: nextRoleModels,
                            });
                          }}
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="swarm-draft-workers">
              <div className="swarm-draft-workers-head">
                <span className="swarm-field-label">{t("swarm.create.workersHeading")}</span>
                <button
                  type="button"
                  className="swarm-btn is-sm"
                  onClick={addDraftWorker}
                >
                  <PlusIcon size={12} />
                  <span>{t("swarm.create.addWorker")}</span>
                </button>
              </div>

              {createDraft.workers.map((workerDraft, index) => (
                <div key={index} className="swarm-draft-worker-item">
                  <div className="swarm-draft-worker-top">
                    <label className="swarm-field">
                      <span className="swarm-field-label">{t("swarm.create.workerName")}</span>
                      <input
                        type="text"
                        className="swarm-input"
                        value={workerDraft.name}
                        placeholder={t("swarm.create.workerNamePlaceholder")}
                        onChange={(event) => updateDraftWorker(index, { name: event.target.value })}
                      />
                    </label>
                    <label className="swarm-field">
                      <span className="swarm-field-label">{t("swarm.create.workerRole")}</span>
                      <input
                        type="text"
                        className="swarm-input"
                        value={workerDraft.role}
                        placeholder={t("swarm.create.workerRolePlaceholder")}
                        onChange={(event) => updateDraftWorker(index, { role: event.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="swarm-btn"
                      onClick={() => removeDraftWorker(index)}
                      disabled={createDraft.workers.length <= 1}
                    >
                      {t("swarm.create.removeWorker")}
                    </button>
                  </div>

                  <label className="swarm-field">
                    <span className="swarm-field-label">{t("swarm.create.workerRolePreset")}</span>
                    <select
                      className="swarm-select"
                      data-swarm-role-select={index}
                      value={workerDraft.rolePreset ?? ""}
                      onChange={(event) => {
                        const nextWorker = applyRolePresetToWorkerDraft(workerDraft, event.target.value, rolePresets);
                        updateDraftWorker(index, nextWorker);
                      }}
                    >
                      <option value="">{t("swarm.create.rolePresetCustom")}</option>
                      {rolePresets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="swarm-field">
                    <span className="swarm-field-label">{t("swarm.create.workerPrompt")}</span>
                    <input
                      type="text"
                      className="swarm-input"
                      value={workerDraft.task}
                      placeholder={t("swarm.create.workerPromptPlaceholder")}
                      onChange={(event) => updateDraftWorker(index, { task: event.target.value })}
                    />
                  </label>

                  <div className="swarm-draft-worker-meta">
                    <label className="swarm-field">
                      <span className="swarm-field-label">{t("swarm.create.workerNeeds")}</span>
                      <input
                        type="text"
                        className="swarm-input"
                        value={workerDraft.needsText}
                        placeholder={t("swarm.create.workerNeedsPlaceholder")}
                        onChange={(event) => updateDraftWorker(index, { needsText: event.target.value })}
                      />
                    </label>
                    <label className="swarm-field">
                      <span className="swarm-field-label">{t("swarm.create.workerGate")}</span>
                      <input
                        type="text"
                        className="swarm-input"
                        value={workerDraft.gateCommand}
                        placeholder={t("swarm.create.workerGatePlaceholder")}
                        onChange={(event) => updateDraftWorker(index, { gateCommand: event.target.value })}
                      />
                    </label>
                    <label className="swarm-field">
                      <span className="swarm-field-label">{t("swarm.create.workerEngine")}</span>
                      <select
                        className="swarm-select"
                        data-swarm-worker-engine={index}
                        value={workerDraft.executionEngine ?? ""}
                        onChange={(event) =>
                          updateDraftWorker(index, {
                            executionEngine: (event.target.value || undefined) as SwarmWorkerExecutionEngine | undefined,
                          })
                        }
                      >
                        <option value="">{t("swarm.engine.inherit")}</option>
                        <option value="pi">{t("swarm.engine.pi")}</option>
                        <option value="codex">{t("swarm.engine.codex")}</option>
                        <option value="acp">{t("swarm.engine.acp")}</option>
                      </select>
                    </label>
                    <label className="swarm-field">
                      <span className="swarm-field-label">{t("swarm.create.workerIsolation")}</span>
                      <select
                        className="swarm-select"
                        value={workerDraft.isolation}
                        onChange={(event) =>
                          updateDraftWorker(index, { isolation: event.target.value as SwarmIsolationMode })
                        }
                      >
                        <option value="worktree">{t("swarm.isolation.worktree")}</option>
                        <option value="shared">{t("swarm.isolation.shared")}</option>
                      </select>
                    </label>
                    <label className="swarm-field">
                      <span className="swarm-field-label">{t("swarm.create.workerUpstream")}</span>
                      <select
                        className="swarm-select"
                        value={workerDraft.onUpstreamFailure}
                        onChange={(event) =>
                          updateDraftWorker(index, {
                            onUpstreamFailure: event.target.value as "skip" | "continue",
                          })
                        }
                      >
                        <option value="skip">{t("swarm.upstream.skip")}</option>
                        <option value="continue">{t("swarm.upstream.continue")}</option>
                      </select>
                    </label>
                  </div>
                </div>
              ))}
                </div>
              </div>
            )}

            <div className="swarm-btn-group" style={{ justifyContent: "flex-end" }}>
              <button
                type="button"
                className="swarm-btn"
                onClick={props.onToggleCreate}
                disabled={creating}
              >
                {t("swarm.create.cancel")}
              </button>
              <button
                type="submit"
                className="swarm-btn is-primary"
                disabled={creating}
                data-swarm-action="submit-create"
              >
                {creating ? t("swarm.create.submitting") : t("swarm.create.submit")}
              </button>
            </div>
          </form>
        )}

        {/* Loading or Empty State */}
        {(loadingList || loadingBoard) && !board ? (
          <div className="swarm-empty" role="status">
            <span className="swarm-empty-title">{t("swarm.loading")}</span>
          </div>
        ) : !board ? (
          <div className="swarm-empty">
            <span className="swarm-empty-title">{t("swarm.board.emptyTitle")}</span>
            <span className="swarm-empty-hint">{t("swarm.board.emptyHint")}</span>
          </div>
        ) : (
          <>
            {/* Resumable / Interrupted Recovery Banner */}
            {canResumeSwarmBoard(board) && !stats?.isActive && (
              <div
                className="swarm-resume-banner"
                role="status"
                data-swarm-resume-banner="true"
              >
                <div className="swarm-resume-banner-copy">
                  <span className="swarm-resume-banner-text">
                    {board.status === "interrupted"
                      ? (board.interruptedReason || t("swarm.resume.bannerInterrupted"))
                      : t("swarm.resume.bannerResumable")}
                  </span>
                </div>
                <button
                  type="button"
                  className="swarm-btn is-sm is-primary"
                  onClick={props.onResumeSwarm}
                  disabled={resuming}
                  data-swarm-action="resume"
                >
                  {resuming ? t("swarm.resume.resuming") : t("swarm.resume.button")}
                </button>
              </div>
            )}

            {/* Board Goal Overview */}
            <section className="swarm-overview" aria-label={t("swarm.board.goalLabel")}>
              {board.goal && <div className="swarm-overview-goal">{board.goal}</div>}
              <div className="swarm-overview-meta">
                <span>{t("swarm.board.concurrencyLabel", { count: board.maxConcurrency })}</span>
                <span>·</span>
                <span>{t(`swarm.isolation.${board.defaultIsolation}`)}</span>
                {(board.executionEngine === "codex" || board.executionEngine === "acp") && (
                  <>
                    <span>·</span>
                    <span className="swarm-badge is-accent" data-swarm-board-engine={board.executionEngine}>
                      {t(board.executionEngine === "acp" ? "swarm.engine.acp" : "swarm.engine.codex")}
                    </span>
                  </>
                )}
                {board.executionBackend === "durable" && (
                  <>
                    <span>·</span>
                    <span className="swarm-badge is-accent" data-swarm-board-backend="durable">
                      {t("swarm.backend.durable")}
                    </span>
                  </>
                )}
                {board.autoResume !== false && (
                  <>
                    <span>·</span>
                    <span className="swarm-badge is-muted" data-swarm-board-auto-resume="true">
                      {t("swarm.resume.autoBadge")}
                    </span>
                  </>
                )}
                {board.planMode && (
                  <>
                    <span>·</span>
                    <span className="swarm-badge is-muted">
                      {board.planMode === "auto"
                        ? t("swarm.plan.modeAuto")
                        : board.planMode === "chain"
                          ? t("swarm.plan.modeChain")
                          : t("swarm.plan.modeManual")}
                    </span>
                  </>
                )}
                {typeof board.resumeCount === "number" && board.resumeCount > 0 && (
                  <span className="swarm-badge is-warning">
                    {t("swarm.resume.countLabel", { count: board.resumeCount })}
                  </span>
                )}
                {stats && (
                  <>
                    <span>·</span>
                    <span>
                      {t("swarm.board.workersSummary", {
                        total: stats.total,
                        working: stats.working,
                        passed: stats.outcomePassed,
                      })}
                      {stats.outcomeUnverified > 0
                        ? (uiLocale === "en"
                            ? ` · ${stats.outcomeUnverified} unverified`
                            : uiLocale === "zh-TW"
                              ? ` · ${stats.outcomeUnverified} 項待驗證`
                              : ` · ${stats.outcomeUnverified} 项待验证`)
                        : ""}
                      {stats.verificationStale > 0
                        ? (uiLocale === "en"
                            ? ` · ${stats.verificationStale} stale`
                            : uiLocale === "zh-TW"
                              ? ` · ${stats.verificationStale} 項驗證已過期`
                              : ` · ${stats.verificationStale} 项验证已过期`)
                        : ""}
                    </span>
                  </>
                )}
                {board.baseBranch && (
                  <span className="swarm-mono-chip">
                    <BranchIcon />
                    <span>{board.baseBranch}</span>
                  </span>
                )}
              </div>
              {board.planSummary && (
                <div className="swarm-overview-plan">
                  {`${t("swarm.plan.summaryLabel")}：${board.planSummary}`}
                </div>
              )}
              {!board.isGitRepo && (
                <div className="swarm-section-meta">{t("swarm.diff.nonGitNote")}</div>
              )}
              {computedUsageSummary && computedUsageSummary.totalTokens > 0 && (
                <div className="swarm-usage-bar" data-swarm-usage-summary="true">
                  <span>
                    {t("swarm.usage.summary", {
                      tokens: formatCompactTokens(computedUsageSummary.totalTokens),
                      input: formatCompactTokens(computedUsageSummary.totalInput),
                      output: formatCompactTokens(computedUsageSummary.totalOutput),
                      cacheRead: formatCompactTokens(computedUsageSummary.totalCacheRead),
                    })}
                    {computedUsageSummary.totalCost !== null
                      ? t("swarm.usage.cost", { cost: `$${computedUsageSummary.totalCost.toFixed(4)}` })
                      : ""}
                  </span>
                </div>
              )}
            </section>

            {/* 2. Fleet View (Worker Cards) */}
            <section className="swarm-section" aria-label={t("swarm.fleet.title")} data-swarm-section="fleet">
              <div className="swarm-section-head">
                <h3 className="swarm-section-title">{t("swarm.fleet.title")}</h3>
                <span className="swarm-section-meta">{sortedWorkers.length}</span>
              </div>

              {sortedWorkers.length === 0 ? (
                <div className="swarm-empty">
                  <span className="swarm-empty-hint">{t("swarm.fleet.empty")}</span>
                </div>
              ) : (
                <div className="swarm-fleet-grid">
                  {sortedWorkers.map((worker) => (
                    <WorkerCard
                      key={worker.id}
                      worker={worker}
                      boardExecutionEngine={board.executionEngine}
                      boardExecutionBackend={board.executionBackend}
                      steerOpen={steerWorkerName === worker.name}
                      steerText={steerWorkerName === worker.name ? steerText : ""}
                      steering={steering}
                      decisionInput={decisionInputs[worker.name] ?? ""}
                      resolvingDecision={resolvingDecisionWorker === worker.name}
                      rerunning={rerunningWorker === worker.name}
                      t={t}
                      onOpenSteer={() => props.onOpenSteer(worker.name)}
                      onCancelSteer={props.onCancelSteer}
                      onSteerTextChange={props.onSteerTextChange}
                      onSubmitSteer={() => props.onSubmitSteer(worker)}
                      onMentionWorker={() => props.onPickMessageTarget(worker.name)}
                      onDecisionInputChange={(text) => props.onDecisionInputChange?.(worker.name, text)}
                      onResolveDecision={(answer) => props.onResolveDecision?.(worker, answer)}
                      onRerunWorker={props.onRerunWorker ? (params) => props.onRerunWorker?.(worker, params) : undefined}
                      onInspectSession={
                        (worker.subagentSessionId || worker.durableSessionId) && props.onInspectWorkerSession
                          ? () => props.onInspectWorkerSession?.(worker)
                          : undefined
                      }
                    />
                  ))}
                </div>
              )}
            </section>

            {/* 3. Shared Message Board Timeline (Collapsible, lazy rendered by default) */}
            <section className="swarm-section" aria-label={t("swarm.messages.title")} data-swarm-section="messages">
              <button
                type="button"
                className="swarm-collapsible-trigger is-section"
                data-swarm-action="toggle-messages"
                aria-expanded={messagesExpanded}
                onClick={() => onToggleMessagesExpanded?.()}
              >
                <span>{messagesExpanded ? "▾" : "▸"}</span>
                <span>
                  {uiLocale === "en"
                    ? `Internal Collaboration Log (${board.messages.length})`
                    : uiLocale === "zh-TW"
                      ? `內部協同日誌 (${board.messages.length})`
                      : `内部协同日志 (${board.messages.length})`}
                </span>
                <span className="swarm-section-meta" style={{ marginLeft: "auto" }}>
                  {messagesExpanded
                    ? (uiLocale === "en" ? "Hide" : "收起")
                    : (uiLocale === "en" ? "Expand" : "展开查看")}
                </span>
              </button>

              {messagesExpanded && (
              <div className="swarm-messages-card">
                <div className="swarm-messages-list">
                  {board.messages.length === 0 ? (
                    <div className="swarm-section-meta" style={{ padding: "8px 2px" }}>
                      {t("swarm.messages.empty")}
                    </div>
                  ) : (
                    board.messages.map((msg) => (
                      <article
                        key={`${msg.seq}:${msg.from}:${msg.createdAt}`}
                        className={`swarm-message-item is-${msg.kind}`}
                        data-swarm-message-seq={msg.seq}
                      >
                        <div className="swarm-message-head">
                          <span className="swarm-message-seq">{`#${msg.seq}`}</span>
                          <span className="swarm-message-from">{msg.from}</span>
                          <span className="swarm-badge is-muted">
                            {t(`swarm.messages.kind.${msg.kind}`)}
                          </span>
                          <span className="swarm-message-time">
                            {formatSwarmRelativeTime(msg.createdAt, nowMs, t)}
                          </span>
                        </div>
                        <div className="swarm-message-body">
                          {parseMessageMentionSegments(msg.text, workerNames).map((seg, idx) =>
                            seg.type === "mention" ? (
                              <span
                                key={idx}
                                className={`swarm-mention${seg.isAll ? " is-all" : ""}`}
                              >
                                {seg.text}
                              </span>
                            ) : (
                              <Fragment key={idx}>{seg.text}</Fragment>
                            ),
                          )}
                        </div>
                      </article>
                    ))
                  )}
                </div>

                <form className="swarm-message-composer" onSubmit={props.onSubmitMessage}>
                  <select
                    className="swarm-select swarm-target-select"
                    aria-label={t("swarm.messages.targetLabel")}
                    value={messageTarget}
                    onChange={(event) => props.onPickMessageTarget(event.target.value)}
                  >
                    <option value="all">{t("swarm.messages.targetAll")}</option>
                    {workerNames.map((name) => (
                      <option key={name} value={name}>
                        {`@${name}`}
                      </option>
                    ))}
                  </select>
                  <div className="swarm-message-composer-row" style={{ display: "flex", alignItems: "center", gap: 6, flex: "1 1 200px", minWidth: 0 }}>
                    <input
                      type="text"
                      className="swarm-input swarm-message-input"
                      value={messageText}
                      placeholder={t("swarm.messages.placeholder")}
                      onChange={(event) => props.onMessageTextChange(event.target.value)}
                      onKeyDown={handleMessageKeyDown}
                    />
                    <button
                      type="submit"
                      className="swarm-btn is-primary"
                      disabled={sendingMessage || !messageText.trim()}
                      data-swarm-action="send-message"
                    >
                      {sendingMessage ? t("swarm.messages.sending") : t("swarm.messages.send")}
                    </button>
                  </div>
                </form>
              </div>
              )}
            </section>

            {/* 4. Worktree Diff Summary & Controlled Merge Area */}
            <section className="swarm-section" aria-label={t("swarm.diff.title")} data-swarm-section="diffs">
              <div className="swarm-section-head">
                <h3 className="swarm-section-title">{t("swarm.diff.title")}</h3>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  {onOpenGitDiffReview && (stats?.hasWorktrees || board.diffSummaries.length > 0) && (
                    <button
                      type="button"
                      className="swarm-btn is-sm"
                      data-swarm-action="open-git-diff"
                      onClick={onOpenGitDiffReview}
                    >
                      {uiLocale === "en" ? "Git Delivery / Diff Review" : uiLocale === "zh-TW" ? "Git 交付 / Diff 審閱" : "Git 交付 / Diff 审阅"}
                    </button>
                  )}
                  {stats && stats.totalFiles > 0 && (
                    <span className="swarm-section-meta">
                      {t("swarm.diff.summaryStats", {
                        files: stats.totalFiles,
                        insertions: stats.totalInsertions,
                        deletions: stats.totalDeletions,
                      })}
                    </span>
                  )}
                  {board.diffSummaries.length > 0 && props.onChangeDiffViewMode && (
                    <div className="swarm-diff-tabs" role="tablist" aria-label={t("swarm.diff.title")}>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={diffViewMode === "by_worker"}
                        className={`swarm-btn is-sm${diffViewMode === "by_worker" ? " is-active" : ""}`}
                        data-swarm-diff-view="by_worker"
                        onClick={() => props.onChangeDiffViewMode?.("by_worker")}
                      >
                        {t("swarm.diff.viewByWorker")}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={diffViewMode === "aggregated"}
                        className={`swarm-btn is-sm${diffViewMode === "aggregated" ? " is-active" : ""}`}
                        data-swarm-diff-view="aggregated"
                        onClick={() => props.onChangeDiffViewMode?.("aggregated")}
                      >
                        {t("swarm.diff.viewAggregated")}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="swarm-diff-card">
                {board.lastCheckpointRef && (
                  <div className="swarm-diff-row" style={{ alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span className="swarm-section-meta">
                      {t("swarm.diff.checkpointCreated", { ref: board.lastCheckpointRef })}
                    </span>
                    {props.onConfirmRollbackCheckpoint && (
                      props.confirmRollbackRef === board.lastCheckpointRef ? (
                        <div className="swarm-btn-group">
                          <button
                            type="button"
                            className="swarm-btn is-sm is-danger"
                            disabled={props.rollingBackCheckpoint || (board.status === "running" || board.status === "planning")}
                            data-swarm-action="confirm-rollback-checkpoint"
                            onClick={() => props.onConfirmRollbackCheckpoint?.(board.lastCheckpointRef!)}
                          >
                            {props.rollingBackCheckpoint ? t("swarm.diff.rollingBack") : t("swarm.diff.rollbackConfirm")}
                          </button>
                          <button
                            type="button"
                            className="swarm-btn is-sm"
                            disabled={props.rollingBackCheckpoint}
                            onClick={() => props.onRequestRollbackConfirm?.(null)}
                          >
                            {t("swarm.common.cancel")}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="swarm-btn is-sm"
                          disabled={props.rollingBackCheckpoint || (board.status === "running" || board.status === "planning")}
                          data-swarm-action="rollback-checkpoint"
                          onClick={() => props.onRequestRollbackConfirm?.(board.lastCheckpointRef!)}
                        >
                          {t("swarm.diff.rollbackCheckpoint")}
                        </button>
                      )
                    )}
                  </div>
                )}

                {board.diffSummaries.length === 0 ? (
                  <div className="swarm-section-meta">{t("swarm.diff.empty")}</div>
                ) : diffViewMode === "aggregated" ? (
                  <div className="swarm-diff-list" data-swarm-diff-aggregated-list="true">
                    {aggregatedFiles.length === 0 ? (
                      <div className="swarm-section-meta">{t("swarm.diff.empty")}</div>
                    ) : (
                      aggregatedFiles.map((file) => (
                        <div key={file.path} className="swarm-diff-item" data-swarm-aggregated-file={file.path}>
                          <div className="swarm-diff-row">
                            <div className="swarm-diff-meta">
                              <span className="swarm-diff-file-path" title={file.path}>{file.path}</span>
                              <span className="swarm-diff-stat-add">{`+${file.totalAdditions}`}</span>
                              <span className="swarm-diff-stat-del">{`-${file.totalDeletions}`}</span>
                              {file.potentialConflict && (
                                <span className="swarm-diff-conflict-badge" data-swarm-diff-conflict="true">
                                  {t("swarm.diff.potentialConflict", { count: file.workers.length })}
                                </span>
                              )}
                              {board.resolvedConflicts?.[file.path] && (
                                <span className="swarm-badge is-ok" data-swarm-conflict-resolved={file.path}>
                                  {t("swarm.conflict.resolvedBadge")}
                                </span>
                              )}
                            </div>
                            {file.potentialConflict && props.onOpenConflictResolver && (
                              <button
                                type="button"
                                className={`swarm-btn is-sm${conflictFile === file.path ? " is-active" : ""}`}
                                data-swarm-action="open-conflict-resolver"
                                onClick={() => props.onOpenConflictResolver?.(file.path)}
                              >
                                {conflictFile === file.path
                                  ? t("swarm.conflict.closeResolver")
                                  : t("swarm.conflict.openResolver")}
                              </button>
                            )}
                          </div>
                          {conflictFile === file.path && (
                            <div
                              className="swarm-steer-box"
                              style={{ marginTop: 8 }}
                              data-swarm-conflict-resolver="true"
                            >
                              {conflictLoading ? (
                                <div className="swarm-section-meta">{t("swarm.conflict.loading")}</div>
                              ) : conflictError ? (
                                <div className="swarm-section-meta" style={{ color: "#ef4444" }}>{conflictError}</div>
                              ) : conflictDetail ? (
                                <>
                                  <div className="swarm-form-grid" style={{ gap: 8 }}>
                                    <div className="swarm-field">
                                      <span className="swarm-field-label">
                                        {`${t("swarm.conflict.baseLabel")}${conflictDetail.baseRef ? ` (${conflictDetail.baseRef.slice(0, 7)})` : ""}`}
                                      </span>
                                      <pre className="swarm-patch-code" style={{ maxHeight: 140, overflow: "auto" }}>
                                        {conflictDetail.base.exists ? conflictDetail.base.content : "(not present)"}
                                      </pre>
                                    </div>
                                    <div className="swarm-field">
                                      <span className="swarm-field-label">{t("swarm.conflict.currentLabel")}</span>
                                      <pre className="swarm-patch-code" style={{ maxHeight: 140, overflow: "auto" }}>
                                        {conflictDetail.current.exists ? conflictDetail.current.content : "(not present)"}
                                      </pre>
                                      <button
                                        type="button"
                                        className="swarm-btn is-sm"
                                        disabled={conflictResolving}
                                        data-swarm-action="keep-conflict-current"
                                        onClick={() => props.onResolveConflict?.("keep_current")}
                                      >
                                        {t("swarm.conflict.keepCurrent")}
                                      </button>
                                    </div>
                                    {conflictDetail.workers.map((wv) => (
                                      <div key={wv.workerId} className="swarm-field" data-swarm-conflict-worker={wv.workerName}>
                                        <span className="swarm-field-label">{`@${wv.workerName} (${wv.role})`}</span>
                                        <pre className="swarm-patch-code" style={{ maxHeight: 140, overflow: "auto" }}>
                                          {wv.exists ? wv.content : "(deleted / absent)"}
                                        </pre>
                                        <button
                                          type="button"
                                          className="swarm-btn is-sm"
                                          disabled={conflictResolving}
                                          data-swarm-action="pick-conflict-worker"
                                          onClick={() => props.onResolveConflict?.("pick_worker", wv.workerId)}
                                        >
                                          {t("swarm.conflict.pickWorker", { name: wv.workerName })}
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                  <label className="swarm-field is-full" style={{ marginTop: 8 }}>
                                    <span className="swarm-field-label">{t("swarm.conflict.manualLabel")}</span>
                                    <textarea
                                      className="swarm-textarea"
                                      rows={5}
                                      data-swarm-conflict-manual-input="true"
                                      value={conflictManualContent}
                                      onChange={(event) => props.onConflictManualContentChange?.(event.target.value)}
                                    />
                                  </label>
                                  <div className="swarm-btn-group" style={{ marginTop: 6 }}>
                                    <button
                                      type="button"
                                      className="swarm-btn is-sm is-primary"
                                      disabled={conflictResolving}
                                      data-swarm-action="apply-manual-conflict"
                                      onClick={() => props.onResolveConflict?.("manual")}
                                    >
                                      {t("swarm.conflict.applyManual")}
                                    </button>
                                    {props.onCloseConflictResolver && (
                                      <button
                                        type="button"
                                        className="swarm-btn is-sm"
                                        disabled={conflictResolving}
                                        onClick={props.onCloseConflictResolver}
                                      >
                                        {t("swarm.common.cancel")}
                                      </button>
                                    )}
                                  </div>
                                </>
                              ) : null}
                            </div>
                          )}
                          <div className="swarm-diff-files">
                            {file.workers.map((ref) => {
                              const patchKey = `${ref.workerId}\0${file.path}`;
                              const patchOpen = expandedPatchKeys.has(patchKey);
                              const patchEntry = patchCache[patchKey];
                              return (
                                <Fragment key={ref.workerId}>
                                  <div className="swarm-diff-file-row">
                                    <span className="swarm-worker-name">{`@${ref.workerName}`}</span>
                                    <span className="swarm-diff-file-nums">
                                      <span className="swarm-diff-stat-add">{`+${ref.additions}`}</span>
                                      <span className="swarm-diff-stat-del">{`-${ref.deletions}`}</span>
                                      {props.onTogglePatch && (
                                        <button
                                          type="button"
                                          className="swarm-btn is-sm"
                                          data-swarm-action="toggle-patch"
                                          onClick={() => props.onTogglePatch?.(ref.workerId, file.path)}
                                        >
                                          {patchOpen ? t("swarm.diff.hidePatch") : t("swarm.diff.previewPatch")}
                                        </button>
                                      )}
                                    </span>
                                  </div>
                                  {patchOpen && <PatchDiffPreview entry={patchEntry} t={t} />}
                                </Fragment>
                              );
                            })}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="swarm-diff-list">
                    {board.diffSummaries.map((diff) => (
                      <DiffSummaryRow
                        key={diff.workerId}
                        diff={diff}
                        expanded={expandedDiffWorkers.has(diff.workerId)}
                        expandedPatchKeys={expandedPatchKeys}
                        patchCache={patchCache}
                        t={t}
                        onToggle={() => props.onToggleDiffWorker(diff.workerId)}
                        onTogglePatch={props.onTogglePatch}
                        onMergeWorker={props.onRequestMergeWorker ? () => props.onRequestMergeWorker?.(diff.workerId) : undefined}
                      />
                    ))}
                  </div>
                )}

                {/* Secondary Confirmation for Merge (Automatic Checkpoint Notice) or Cleanup */}
                {confirmAction === "merge" && (
                  <div className="swarm-confirm-box" role="alertdialog" aria-label={t("swarm.diff.mergeConfirmTitle")} data-swarm-confirm="merge">
                    <div className="swarm-confirm-title">{t("swarm.diff.mergeConfirmTitle")}</div>
                    <div className="swarm-confirm-desc">{t("swarm.diff.mergeConfirmDesc")}</div>
                    {mergeTargetDiff ? (
                      <div className="swarm-confirm-scope" data-swarm-merge-scope="single">
                        {t("swarm.diff.mergeWorkerConfirmScope", {
                          name: mergeTargetDiff.workerName,
                          files: mergeTargetDiff.filesChanged,
                          insertions: mergeTargetDiff.insertions,
                          deletions: mergeTargetDiff.deletions,
                        })}
                      </div>
                    ) : stats && (
                      <div className="swarm-confirm-scope">
                        {t("swarm.diff.mergeConfirmScope", {
                          workers: stats.mergeableCount,
                          files: stats.totalFiles,
                          insertions: stats.totalInsertions,
                          deletions: stats.totalDeletions,
                        })}
                      </div>
                    )}
                    <div className="swarm-btn-group">
                      <button
                        type="button"
                        className="swarm-btn is-primary"
                        onClick={props.onConfirmMerge}
                        disabled={mergeBusy}
                        data-swarm-action="confirm-merge"
                      >
                        {mergeBusy ? t("swarm.diff.merging") : t("swarm.diff.mergeConfirmAction")}
                      </button>
                      <button
                        type="button"
                        className="swarm-btn"
                        onClick={() => props.onRequestConfirm(null)}
                        disabled={mergeBusy}
                      >
                        {t("swarm.common.cancel")}
                      </button>
                    </div>
                  </div>
                )}

                {confirmAction === "cleanup" && (
                  <div className="swarm-confirm-box is-danger" role="alertdialog" aria-label={t("swarm.diff.cleanupConfirmTitle")} data-swarm-confirm="cleanup">
                    <div className="swarm-confirm-title">{t("swarm.diff.cleanupConfirmTitle")}</div>
                    <div className="swarm-confirm-desc">{t("swarm.diff.cleanupConfirmDesc")}</div>
                    <div className="swarm-btn-group">
                      <button
                        type="button"
                        className="swarm-btn is-danger"
                        onClick={props.onConfirmCleanup}
                        disabled={cleanupBusy}
                        data-swarm-action="confirm-cleanup"
                      >
                        {cleanupBusy ? t("swarm.diff.cleaning") : t("swarm.diff.cleanupConfirmAction")}
                      </button>
                      <button
                        type="button"
                        className="swarm-btn"
                        onClick={() => props.onRequestConfirm(null)}
                        disabled={cleanupBusy}
                      >
                        {t("swarm.common.cancel")}
                      </button>
                    </div>
                  </div>
                )}

                <div className="swarm-diff-actions swarm-btn-group" data-swarm-diff-actions="true">
                  <button
                    type="button"
                    className="swarm-btn is-primary"
                    disabled={!stats || stats.mergeableCount === 0 || mergeBusy || cleanupBusy}
                    onClick={() => props.onRequestConfirm("merge")}
                    data-swarm-action="merge"
                  >
                    {t("swarm.diff.mergeButton")}
                  </button>
                  <button
                    type="button"
                    className="swarm-btn"
                    disabled={!stats || !stats.hasWorktrees || mergeBusy || cleanupBusy}
                    onClick={() => props.onRequestConfirm("cleanup")}
                    data-swarm-action="cleanup"
                  >
                    {t("swarm.diff.cleanupButton")}
                  </button>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}

