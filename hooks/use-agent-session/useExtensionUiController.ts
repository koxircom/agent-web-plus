import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type MutableRefObject, type RefObject } from "react";
import {
  checkExtensionUiState,
  deliverExtensionUiInput,
  sendAgentCommand,
} from "@/lib/agent-client";
import { isBlockingExtensionUiRequest } from "@/lib/browser-notifications";
import {
  enqueueExtensionUiRequest,
  isExtensionUiDeliveryCurrent,
  refreshPendingExtensionUiRequest,
  removeExtensionUiRequest,
  retainExtensionUiRequests,
  upsertExtensionUiRequest,
} from "@/lib/extension-ui-queue";
import { updateExtensionWidgets } from "@/lib/extension-widgets";
import { initializeNativeComposerModeStore, parseComposerModeStatus } from "@/lib/native-composer-mode-store";
import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { mergeServerPromptSubmissions, type PendingPromptSubmission } from "@/lib/prompt-submissions";
import type { NoticeRecovery } from "@/lib/notice-recovery";
import type {
  BlockingExtensionUiRequest,
  ExtensionStatusItem,
  ExtensionUiDeliveryResult,
  ExtensionUiRequest,
  ExtensionWidgetItem,
} from "@/lib/types";
import type {
  ChatInputHandle,
  ExtensionUiCustomRequest,
  ExtensionUiDialogRequest,
  NoticeType,
} from "./session-types-and-utils";

export interface ExtensionUiControllerOptions {
  sessionId: string | null;
  sessionIdRef: MutableRefObject<string | null>;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType; recovery?: NoticeRecovery; error?: unknown }) => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  chatInputRef?: RefObject<ChatInputHandle | null>;
}

export function useExtensionUiController(options: ExtensionUiControllerOptions) {
  const { sessionId, sessionIdRef, addNotice, onAttentionNeeded, chatInputRef } = options;

  const [extensionDialogs, setExtensionDialogs] = useState<ExtensionUiDialogRequest[]>([]);
  const [hiddenExtensionRequests, setHiddenExtensionRequests] = useState<Set<string>>(() => new Set());
  const [extensionCustomUis, setExtensionCustomUis] = useState<ExtensionUiCustomRequest[]>([]);
  // Claimed custom requests whose web card gave up (ADR 0008): the extension's panel shows them.
  const [webCardFallbacks, setWebCardFallbacks] = useState<ReadonlySet<string>>(() => new Set());
  // Bumped when the event stream (re)connects: the session's runtime, and so its cards, may be new.
  const [webCardsRevision, setWebCardsRevision] = useState(0);
  const [extensionStatuses, setExtensionStatuses] = useState<ExtensionStatusItem[]>([]);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);

  const extensionUiCountRef = useRef(0);
  const extensionUiRevisionRef = useRef(0);
  const extensionUiViewRef = useRef({ sessionId, generation: 0 });
  if (extensionUiViewRef.current.sessionId !== sessionId) {
    extensionUiViewRef.current = { sessionId, generation: extensionUiViewRef.current.generation + 1 };
  }
  extensionUiCountRef.current = extensionDialogs.length + extensionCustomUis.length;

  const applyExtensionUiResult = useCallback((
    targetSessionId: string,
    generation: number,
    requestId: string,
    method: string,
    res: ExtensionUiDeliveryResult,
  ): ExtensionUiDeliveryResult => {
    if (!isExtensionUiDeliveryCurrent({ sessionId: targetSessionId, generation }, { sessionId: sessionIdRef.current, generation: extensionUiViewRef.current.generation })) {
      return { status: "uncertain", message: "会话已切换" };
    }
    if (res.status === "closed") {
      if (method === "custom") {
        setExtensionCustomUis((queue) => removeExtensionUiRequest(queue, requestId));
      } else {
        setExtensionDialogs((queue) => removeExtensionUiRequest(queue, requestId));
      }
    } else if (res.status === "pending" && res.request) {
      if (res.request.method === "custom") {
        setExtensionCustomUis((queue) => refreshPendingExtensionUiRequest(queue, res.request as ExtensionUiCustomRequest));
      } else {
        setExtensionDialogs((queue) => refreshPendingExtensionUiRequest(queue, res.request as ExtensionUiDialogRequest));
      }
    }
    return res;
  }, [sessionIdRef]);

  const respondToExtensionUi = useCallback(async (
    request: ExtensionUiDialogRequest,
    response: { value: string } | { confirmed: boolean } | { cancelled: true },
  ): Promise<ExtensionUiDeliveryResult> => {
    const sid = sessionIdRef.current;
    if (!sid) return { status: "uncertain", message: "会话已关闭" };
    const generation = extensionUiViewRef.current.generation;
    const res = await deliverExtensionUiInput(sid, {
      type: "extension_ui_response",
      id: request.id,
      method: request.method,
      ...response,
    });
    return applyExtensionUiResult(sid, generation, request.id, request.method, res);
  }, [applyExtensionUiResult, sessionIdRef]);

  const sendExtensionCustomInput = useCallback(async (
    request: ExtensionUiCustomRequest,
    data: string | string[],
  ): Promise<ExtensionUiDeliveryResult> => {
    const sid = sessionIdRef.current;
    if (!sid) return { status: "uncertain", message: "会话已关闭" };
    const generation = extensionUiViewRef.current.generation;
    const res = await deliverExtensionUiInput(sid, {
      type: "extension_ui_input",
      id: request.id,
      method: "custom",
      data,
    });
    return applyExtensionUiResult(sid, generation, request.id, "custom", res);
  }, [applyExtensionUiResult, sessionIdRef]);

  // A web card's `done(value)` or `cancel()` (ADR 0008): the server settles the claimed request.
  const answerWebCard = useCallback(async (requestId: string, value: unknown) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "custom_ui_result", id: requestId, value });
    } catch (e) {
      console.error("Failed to send web card answer:", e);
    }
  }, [sessionIdRef]);

  const fallBackWebCard = useCallback((requestId: string) => {
    setWebCardFallbacks((previous) => previous.has(requestId) ? previous : new Set(previous).add(requestId));
  }, []);

  const checkPendingExtensionUi = useCallback(async (requestId: string): Promise<ExtensionUiDeliveryResult> => {
    const sid = sessionIdRef.current;
    if (!sid) return { status: "uncertain", message: "会话已关闭" };
    const generation = extensionUiViewRef.current.generation;
    try {
      const pending = await checkExtensionUiState(sid);
      if (!isExtensionUiDeliveryCurrent({ sessionId: sid, generation }, { sessionId: sessionIdRef.current, generation: extensionUiViewRef.current.generation })) {
        return { status: "uncertain", message: "会话已切换" };
      }
      const stillPending = pending.find((r) => r.id === requestId);
      if (!stillPending) {
        setExtensionDialogs((queue) => removeExtensionUiRequest(queue, requestId));
        setExtensionCustomUis((queue) => removeExtensionUiRequest(queue, requestId));
        return { status: "closed" };
      }
      if (stillPending.method === "custom") {
        setExtensionCustomUis((queue) => refreshPendingExtensionUiRequest(queue, stillPending as ExtensionUiCustomRequest));
      } else {
        setExtensionDialogs((queue) => refreshPendingExtensionUiRequest(queue, stillPending as ExtensionUiDialogRequest));
      }
      return { status: "pending", request: stillPending };
    } catch {
      return { status: "uncertain", message: "结果待确认，未重复发送" };
    }
  }, [addNotice, sessionIdRef]);

  const hideExtensionUi = useCallback((requestId: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    setHiddenExtensionRequests((previous) => new Set(previous).add(JSON.stringify([sid, requestId])));
  }, [sessionIdRef]);

  const closeExtensionUi = useCallback(async (request: ExtensionUiDialogRequest | ExtensionUiCustomRequest) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const generation = extensionUiViewRef.current.generation;
    if (request.method === "input" && request.allowDefer && resolveExecutionEngine(undefined, "pi", sid) === "codex") {
      try {
        const receipt = await sendAgentCommand<{ id?: string; status?: string }>(sid, { type: "extension_ui_dismiss", id: request.id });
        if (receipt?.id === request.id && receipt.status === "closed") {
          applyExtensionUiResult(sid, generation, request.id, request.method, { status: "closed" });
          return;
        }
      } catch { /* Confirm state without sending an answer or retrying a write. */ }
      const checked = await checkPendingExtensionUi(request.id);
      if (checked.status === "closed") return;
      if (!isExtensionUiDeliveryCurrent({ sessionId: sid, generation }, { sessionId: sessionIdRef.current, generation: extensionUiViewRef.current.generation })) return;
      addNotice({ type: "warning", message: "暂时隐藏，关闭结果尚未确认；请求可能仍待处理", recovery: "session" });
    }
    hideExtensionUi(request.id);
  }, [addNotice, applyExtensionUiResult, checkPendingExtensionUi, hideExtensionUi, sessionIdRef]);

  const handleExtensionUiRequest = useCallback((request: ExtensionUiRequest) => {
    if (isBlockingExtensionUiRequest(request)) onAttentionNeeded?.(request);

    switch (request.method) {
      case "select":
      case "confirm":
      case "input":
      case "editor":
        setExtensionDialogs((queue) => enqueueExtensionUiRequest(queue, request));
        break;
      case "notify": {
        addNotice({
          id: request.id,
          message: request.message,
          type: request.notifyType ?? "info",
          recovery: request.recovery,
        });
        break;
      }
      case "setStatus":
        if (request.statusKey === "composer-modes" && request.statusText && sessionIdRef.current && typeof window !== "undefined") {
          initializeNativeComposerModeStore(window).commitEvent(
            sessionIdRef.current,
            parseComposerModeStatus([{ key: "composer-modes", text: request.statusText }]),
          );
        }
        setExtensionStatuses((prev) => {
          const rest = prev.filter((item) => item.key !== request.statusKey);
          return request.statusText !== undefined
            ? [...rest, { key: request.statusKey, text: request.statusText }]
            : rest;
        });
        break;
      case "setWidget":
        setExtensionWidgets((prev) => updateExtensionWidgets(
          prev,
          request.widgetKey,
          request.widgetLines,
          request.widgetPlacement,
        ));
        break;
      case "setTitle":
        if (request.title) {
          window.dispatchEvent(new CustomEvent("pi-enh-title-change", { detail: { title: request.title } }));
        }
        break;
      case "set_editor_text":
        chatInputRef?.current?.insertText(request.text);
        break;
      case "custom":
        setExtensionCustomUis((queue) => request.closed
          ? removeExtensionUiRequest(queue, request.id)
          : upsertExtensionUiRequest(queue, request));
        break;
    }
  }, [addNotice, onAttentionNeeded, chatInputRef, sessionIdRef]);

  const restorePendingInteraction = useEffectEvent((request: ExtensionUiRequest) => {
    handleExtensionUiRequest(request);
  });

  useEffect(() => {
    const sid = sessionId;
    if (!sid) return;
    const controller = new AbortController();
    const revision = extensionUiRevisionRef.current;
    // Pending questions must not wait for the event stream's connection/replay
    // or a large history. SSE remains authoritative once it has caught up.
    void (async () => {
      try {
        const response = await fetch(`/api/agent/${encodeURIComponent(sid)}?interactions=1`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
          cache: "no-store",
        });
        if (!response.ok) return;
        const snapshot = await response.json();
        if (controller.signal.aborted || sessionIdRef.current !== sid) return;
        if (Array.isArray(snapshot.uncommittedPrompts)) {
          mergeServerPromptSubmissions(snapshot.uncommittedPrompts.filter((row: PendingPromptSubmission) => row?.sessionId === sid));
        }
        if (extensionUiRevisionRef.current !== revision) return;
        if (!Array.isArray(snapshot.pendingExtensionUiRequests)) return;
        const pendingIds = new Set<string>(snapshot.pendingExtensionUiRequests.map((request: ExtensionUiRequest) => request.id));
        setExtensionDialogs((queue) => retainExtensionUiRequests(queue, pendingIds));
        setExtensionCustomUis((queue) => retainExtensionUiRequests(queue, pendingIds));
        for (const request of snapshot.pendingExtensionUiRequests as ExtensionUiRequest[]) {
          if (isBlockingExtensionUiRequest(request)) restorePendingInteraction(request);
        }
      } catch {
        // The normal event stream still restores requests if this read fails.
      }
    })();
    return () => controller.abort();
  }, [sessionId, sessionIdRef]);

  const panelCustomUis = useMemo(
    () => extensionCustomUis.filter((request) => !request.webCard || webCardFallbacks.has(request.id)),
    [extensionCustomUis, webCardFallbacks],
  );
  const webCardWaits = useMemo(() => {
    const waits = new Map<string, string>();
    for (const request of extensionCustomUis) {
      if (request.webCard && !webCardFallbacks.has(request.id)) waits.set(request.webCard.toolCallId, request.id);
    }
    return waits;
  }, [extensionCustomUis, webCardFallbacks]);

  const activeExtensionSid = sessionId ?? sessionIdRef.current ?? undefined;
  const visibleDialogRequests = extensionDialogs.filter((request) => !hiddenExtensionRequests.has(JSON.stringify([activeExtensionSid, request.id])));
  const visibleCustomRequests = panelCustomUis.filter((request) => !hiddenExtensionRequests.has(JSON.stringify([activeExtensionSid, request.id])));
  const extensionDialog = visibleDialogRequests[0] ?? null;
  const waitingExtensionDialogCount = Math.max(0, visibleDialogRequests.length - 1);
  const extensionCustomUi = visibleCustomRequests[0] ?? null;
  const waitingExtensionCustomUiCount = Math.max(0, visibleCustomRequests.length - 1);
  const hiddenExtensionCount = extensionDialogs.length + panelCustomUis.length - visibleDialogRequests.length - visibleCustomRequests.length;

  const restoreHiddenExtensionUi = useCallback(() => {
    const targetSid = sessionId ?? sessionIdRef.current ?? undefined;
    setHiddenExtensionRequests((previous) => {
      const next = new Set(previous);
      for (const request of [...extensionDialogs, ...extensionCustomUis]) next.delete(JSON.stringify([targetSid, request.id]));
      return next;
    });
  }, [extensionCustomUis, extensionDialogs, sessionId, sessionIdRef]);

  return {
    extensionDialogs,
    setExtensionDialogs,
    extensionCustomUis,
    setExtensionCustomUis,
    setWebCardFallbacks,
    webCardsRevision,
    setWebCardsRevision,
    extensionStatuses,
    setExtensionStatuses,
    extensionWidgets,
    setExtensionWidgets,
    extensionUiCountRef,
    extensionUiRevisionRef,
    extensionDialog,
    waitingExtensionDialogCount,
    extensionCustomUi,
    waitingExtensionCustomUiCount,
    hiddenExtensionCount,
    restoreHiddenExtensionUi,
    closeExtensionUi,
    respondToExtensionUi,
    sendExtensionCustomInput,
    checkPendingExtensionUi,
    handleExtensionUiRequest,
    webCardWaits,
    answerWebCard,
    fallBackWebCard,
  };
}
