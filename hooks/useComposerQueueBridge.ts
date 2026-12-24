"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isSettingsPluginEnabled, settingsExtensionRegistry } from "@/lib/settings-extensions";
import {
  applyQueueEditReinsert,
  deleteQueuedMessage,
  fetchQueueActions,
  fetchQueuedMessageDetail,
  getFromDetailCache,
  matchQueueEntries,
  promoteQueuedMessage,
  putIntoDetailCache,
  recallAllQueuedMessages,
  recallSingleQueuedMessage,
  rememberQueueEditSlot,
  reorderQueuedMessages,
  type QueuedImage,
  type QueueRowData,
} from "@/lib/composer-queue-client";
import {
  isQueueIdentityRecalled,
  markQueueIdentityRecalled,
  type RecalledPromptRestoration,
} from "@/lib/queue-recall-client";

export interface UseComposerQueueBridgeOptions {
  sessionId: string;
  entries: readonly QueueRowData[];
  entryRequestIds?: readonly (string | null | undefined)[];
  knownImagesByRequestId?: ReadonlyMap<string, readonly QueuedImage[]>;
  signature: string;
  actionsEnabled: boolean;
  onRestoreRecall?: (payload: RecalledPromptRestoration) => Promise<boolean>;
  onRecallQueue?: () => void;
}

export interface UseComposerQueueBridgeResult {
  pluginEnabled: boolean;
  enabled: boolean;
  busy: boolean;
  reorder: boolean;
  images: QueuedImage[][];
  tokens: string[];
  promotedTokens: ReadonlySet<string>;
  statuses?: Array<{ status: string; error?: string }>;
  errorMessage: string | null;
  action: (name: string, index?: number, targetIndex?: number) => Promise<boolean>;
}

function resolveStableRowImages(params: {
  sessionId: string;
  entries: readonly QueueRowData[];
  entryRequestIds: readonly (string | null | undefined)[];
  knownImagesByRequestId?: ReadonlyMap<string, readonly QueuedImage[]>;
  prevState: {
    sessionId: string;
    tokens: readonly string[];
    requestIds: readonly (string | null | undefined)[];
    images: readonly QueuedImage[][];
  };
}): QueuedImage[][] {
  const { sessionId, entries, entryRequestIds, knownImagesByRequestId, prevState } = params;
  const sameSession = prevState.sessionId === sessionId;

  const prevByToken = new Map<string, QueuedImage[]>();
  const prevByRequestId = new Map<string, QueuedImage[]>();
  if (sameSession) {
    const tokenCounts = new Map<string, number>();
    const reqCounts = new Map<string, number>();
    for (let i = 0; i < prevState.tokens.length; i++) {
      const tok = prevState.tokens[i];
      if (tok) tokenCounts.set(tok, (tokenCounts.get(tok) ?? 0) + 1);
      const req = prevState.requestIds[i];
      if (req) reqCounts.set(req, (reqCounts.get(req) ?? 0) + 1);
    }
    for (let i = 0; i < prevState.images.length; i++) {
      const imgs = prevState.images[i];
      if (!imgs || imgs.length === 0) continue;
      const tok = prevState.tokens[i];
      if (tok && tokenCounts.get(tok) === 1) prevByToken.set(tok, imgs);
      const req = prevState.requestIds[i];
      if (req && reqCounts.get(req) === 1) prevByRequestId.set(req, imgs);
    }
  }

  return entries.map((entry, idx) => {
    const token = entry.token ?? null;
    const reqId = entryRequestIds[idx] ?? null;
    if (isQueueIdentityRecalled(sessionId, token, reqId)) return [];
    if (token) {
      const cached = getFromDetailCache(sessionId, token);
      if (cached && cached.images.length > 0) return cached.images;
      const prev = prevByToken.get(token);
      if (prev && prev.length > 0) return prev;
    }
    if (reqId) {
      const prev = prevByRequestId.get(reqId);
      if (prev && prev.length > 0) return prev;
      const localKnown = knownImagesByRequestId?.get(reqId);
      if (localKnown && localKnown.length > 0) return localKnown as QueuedImage[];
    }
    return [];
  });
}

export function useComposerQueueBridge({
  sessionId,
  entries,
  entryRequestIds = [],
  knownImagesByRequestId,
  signature,
  actionsEnabled,
  onRestoreRecall,
  onRecallQueue,
}: UseComposerQueueBridgeOptions): UseComposerQueueBridgeResult {
  // 1. Plugin toggle subscription from settings registry, no ready-event wait
  const [pluginEnabled, setPluginEnabled] = useState(() => isSettingsPluginEnabled("composer-queue-panel"));

  useEffect(() => {
    const sync = () => {
      setPluginEnabled(isSettingsPluginEnabled("composer-queue-panel"));
    };
    sync();
    if (typeof window !== "undefined") {
      window.addEventListener("storage", sync);
      const unsubscribe = settingsExtensionRegistry.subscribePreferences(sync);
      return () => {
        window.removeEventListener("storage", sync);
        unsubscribe();
      };
    }
  }, []);

  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [, setRecalledRevision] = useState(0);
  const actionInFlightRef = useRef<{ sessionId: string } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [promotedTokens, setPromotedTokens] = useState<ReadonlySet<string>>(() => new Set());

  const currentSessionIdRef = useRef(sessionId);
  currentSessionIdRef.current = sessionId;
  const currentSignatureRef = useRef(signature);
  currentSignatureRef.current = signature;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const entryRequestIdsRef = useRef(entryRequestIds);
  entryRequestIdsRef.current = entryRequestIds;
  const knownImagesRef = useRef(knownImagesByRequestId);
  knownImagesRef.current = knownImagesByRequestId;

  const [state, setState] = useState<{
    sessionId: string;
    signature: string;
    tokens: string[];
    requestIds: (string | null | undefined)[];
    images: QueuedImage[][];
    reorder: boolean;
    statuses?: Array<{ status: string; error?: string }>;
    verified: boolean;
  }>({
    sessionId,
    signature,
    tokens: [],
    requestIds: [...entryRequestIds],
    images: entries.map(() => []),
    reorder: false,
    verified: false,
  });

  // 2. Generation counter and AbortController to prevent route / session A -> B races
  const generationRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const gen = ++generationRef.current;
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
      activeControllerRef.current = null;
    }

    // Reset busy lock and errors when switching session or idle queue signature.
    // Never unlock an in-flight recall/delete in the same session while its
    // queue_update signature arrives before draft restoration finishes.
    if (actionInFlightRef.current?.sessionId !== sessionId) {
      busyRef.current = false;
      setBusy(false);
    }
    setErrorMessage(null);
    setPromotedTokens((prev) => {
      if (prev.size === 0) return prev;
      if (state.sessionId !== sessionId) return new Set();
      // Keep optimistic promoted tokens only while the matching row is still listed as follow-up
      // awaiting the authoritative steering snapshot from the server.
      const followUpTokens = new Set<string>();
      for (let i = 0; i < entriesRef.current.length; i += 1) {
        if (entriesRef.current[i]?.kind !== "follow-up") continue;
        const tok = entriesRef.current[i]?.token || (state.signature === signature ? state.tokens[i] : null);
        if (tok) followUpTokens.add(tok);
      }
      if (followUpTokens.size === 0) return new Set();
      let changed = false;
      const next = new Set<string>();
      for (const tok of prev) {
        if (followUpTokens.has(tok)) next.add(tok);
        else changed = true;
      }
      return changed ? next : prev;
    });

    const currentEntries = entriesRef.current;
    const currentReqIds = [...entryRequestIdsRef.current];

    if (!pluginEnabled || !actionsEnabled || !currentEntries.length) {
      setState({
        sessionId,
        signature,
        tokens: [],
        requestIds: currentReqIds,
        images: currentEntries.map(() => []),
        reorder: false,
        statuses: undefined,
        verified: false,
      });
      return;
    }

    const controller = new AbortController();
    activeControllerRef.current = controller;

    void (async () => {
      try {
        const snapshot = await fetchQueueActions(sessionId, controller.signal);
        if (generationRef.current !== gen || controller.signal.aborted) return;

        const matched = matchQueueEntries(currentEntries, snapshot);
        if (!matched) {
          // Desynchronized or signature mismatch: empty authoritative fallback
          setState({
            sessionId,
            signature,
            tokens: [],
            requestIds: currentReqIds,
            images: currentEntries.map(() => []),
            reorder: false,
            statuses: undefined,
            verified: false,
          });
          return;
        }

        const tokens = matched.map((item) => item.token);
        const statuses = matched.some((m) => m.status)
          ? matched.map((m) => ({ status: m.status || "", error: m.error }))
          : undefined;
        const steeringCount = snapshot?.steering.length ?? 0;

        // Incremental detail hydration:
        // 1. Existing items hit LRU detailCache by `${sessionId}:${token}` (zero re-fetch).
        // 2. Freshly sent local items with matching imageCount seed detailCache directly (zero redundant roundtrip).
        // 3. Only uncached / remote items with imageCount > 0 hit fetchQueuedMessageDetail.
        const detailPromises = matched.map((item, idx) => {
          if (item.imageCount <= 0) return Promise.resolve(null);
          const cached = getFromDetailCache(sessionId, item.token);
          if (cached && cached.images.length === item.imageCount) {
            return Promise.resolve(cached);
          }
          const reqId = currentReqIds[idx];
          const localKnown = reqId ? knownImagesRef.current?.get(reqId) : undefined;
          if (localKnown && localKnown.length === item.imageCount) {
            const seeded = {
              token: item.token,
              text: item.text,
              kind: (idx < steeringCount ? "steering" : "followUp") as "steering" | "followUp",
              images: localKnown.map((img, imgIdx) => ({
                data: img.data,
                mimeType: img.mimeType,
                alt: img.alt || `图片附件 ${imgIdx + 1}`,
              })),
              ...(reqId ? { requestId: reqId } : {}),
            };
            putIntoDetailCache(sessionId, item.token, seeded);
            return Promise.resolve(seeded);
          }
          return fetchQueuedMessageDetail(sessionId, item.token, controller.signal);
        });

        const details = await Promise.all(detailPromises);
        if (generationRef.current !== gen || controller.signal.aborted) return;

        if (matched.some((item, i) => item.imageCount > 0 && (!details[i] || details[i]!.images.length !== item.imageCount))) {
          throw new Error("队列图片尚未完整读取，请重新同步；消息未被修改");
        }
        const images = details.map((d) => d?.images ?? []);
        setState({
          sessionId,
          signature,
          tokens,
          requestIds: currentReqIds,
          images,
          reorder: snapshot?.reorder === true,
          statuses,
          verified: true,
        });
      } catch (error) {
        if (generationRef.current !== gen || controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : "队列详情读取失败，消息未被修改");
        setState({
          sessionId,
          signature,
          tokens: [],
          requestIds: currentReqIds,
          images: currentEntries.map(() => []),
          reorder: false,
          statuses: undefined,
          verified: false,
        });
      }
    })();

    return () => {
      controller.abort();
    };
  }, [sessionId, signature, actionsEnabled, pluginEnabled]);

  const isCurrentSignature = state.signature === signature;
  const isActionReady = actionsEnabled && pluginEnabled && state.verified && isCurrentSignature;

  // 3. Command dispatcher for delete, promote, reorder, recall
  const action = useCallback(
    async (name: string, index = -1, targetIndex = -1): Promise<boolean> => {
      if (!actionsEnabled) return false;
      if (!pluginEnabled || !state.verified) {
        if (name === "recallAll") {
          onRecallQueue?.();
          return true;
        }
        return false;
      }
      // Strict signature and session identity verification
      if (state.signature !== signature || signature !== currentSignatureRef.current || sessionId !== currentSessionIdRef.current) {
        return false;
      }
      // Synchronous mutex lock to prevent same-tick duplicate POSTs
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      setErrorMessage(null);

      const actionSessionId = sessionId;
      const actionSignature = signature;
      const flightToken = { sessionId: actionSessionId };
      actionInFlightRef.current = flightToken;
      const isStillCurrent = () =>
        currentSessionIdRef.current === actionSessionId && currentSignatureRef.current === actionSignature;

      try {
        if (name === "delete") {
          const token = state.tokens[index];
          const reqId = state.requestIds[index] ?? entryRequestIdsRef.current[index] ?? null;
          if (!token || isQueueIdentityRecalled(sessionId, token, reqId)) throw new Error("排队消息未绑定或队列状态已变化");
          const ok = await deleteQueuedMessage(sessionId, token);
          if (!ok) throw new Error("删除排队消息失败");
          markQueueIdentityRecalled(sessionId, token, reqId);
          setRecalledRevision((rev) => rev + 1);
          return true;
        } else if (name === "promote") {
          const token = state.tokens[index];
          if (!token) throw new Error("排队消息未绑定或队列状态已变化");
          // Optimistically upgrade row in-place inside the queue tray (0ms feedback, no fake chat bubble).
          setPromotedTokens((prev) => {
            if (prev.has(token)) return prev;
            const next = new Set(prev);
            next.add(token);
            return next;
          });
          try {
            const ok = await promoteQueuedMessage(sessionId, token);
            if (!ok) throw new Error("转为立即引导失败");
            return true;
          } catch (promoteErr) {
            setPromotedTokens((prev) => {
              if (!prev.has(token)) return prev;
              const next = new Set(prev);
              next.delete(token);
              return next;
            });
            throw promoteErr;
          }
        } else if (name === "reorder") {
          const token = state.tokens[index];
          const targetToken = state.tokens[targetIndex];
          if (!state.reorder || !token || !targetToken || index === targetIndex || entriesRef.current[index]?.kind !== entriesRef.current[targetIndex]?.kind) return false;
          const ok = await reorderQueuedMessages(sessionId, state.tokens, token, targetToken);
          if (!ok) throw new Error("排序失败");
          return true;
        } else if (name === "recall") {
          const token = state.tokens[index];
          const reqId = state.requestIds[index] ?? entryRequestIdsRef.current[index] ?? null;
          if (!token || isQueueIdentityRecalled(sessionId, token, reqId)) throw new Error("排队消息未绑定或队列状态已变化");
          // Remember this row's exact slot before the recall removes it, so a
          // re-send can be moved back instead of appending to the tail.
          const recallKind = entriesRef.current[index]?.kind === "steer" ? "steer" as const : "follow-up" as const;
          const kindTokens = state.tokens.filter((_, i) => (entriesRef.current[i]?.kind === "steer" ? "steer" : "follow-up") === recallKind);
          const kindIndex = kindTokens.indexOf(token);
          if (kindIndex < 0) throw new Error("排队消息位置未知，未执行召回");
          rememberQueueEditSlot({
            sessionId,
            kind: recallKind,
            kindTokens,
            indexInKind: kindIndex,
            text: entriesRef.current[index]?.text ?? "",
          });
          const wrappedRestoreRecall = onRestoreRecall
            ? async (payload: RecalledPromptRestoration) => {
                const resolvedReqId = payload.entries[0]?.requestId ?? reqId ?? undefined;
                markQueueIdentityRecalled(sessionId, token, resolvedReqId);
                setRecalledRevision((rev) => rev + 1);
                const normalizedPayload: RecalledPromptRestoration = resolvedReqId && payload.entries[0] && !payload.entries[0].requestId
                  ? {
                      ...payload,
                      entries: payload.entries.map((entry, idx) => (idx === 0 ? { ...entry, requestId: resolvedReqId } : entry)),
                    }
                  : payload;
                return await onRestoreRecall(normalizedPayload);
              }
            : undefined;
          const exitingRow =
            typeof document !== "undefined"
              ? document.querySelector<HTMLElement>(`.pi-enh-queue-row[data-queue-original-index="${index}"]`)
              : null;
          exitingRow?.setAttribute("data-awp-queue-exit", "true");
          let recalled;
          try {
            recalled = await recallSingleQueuedMessage({
              sessionId,
              token,
              targetDraftKey: sessionId,
              onRestoreRecall: wrappedRestoreRecall,
            });
          } catch (error) {
            exitingRow?.removeAttribute("data-awp-queue-exit");
            throw error;
          }
          markQueueIdentityRecalled(sessionId, token, recalled.requestId ?? reqId);
          setRecalledRevision((rev) => rev + 1);
          return true;
        } else if (name === "recallAll") {
          if (!state.tokens.length) {
            onRecallQueue?.();
            return true;
          }
          const targetTokens = [...state.tokens];
          const targetReqIds = [...state.requestIds];
          const wrappedRestoreRecall = onRestoreRecall
            ? async (payload: RecalledPromptRestoration) => {
                for (let i = 0; i < targetTokens.length; i += 1) {
                  markQueueIdentityRecalled(sessionId, targetTokens[i], payload.entries[i]?.requestId ?? targetReqIds[i]);
                }
                for (const entry of payload.entries) {
                  if (entry.requestId) markQueueIdentityRecalled(sessionId, null, entry.requestId);
                }
                setRecalledRevision((rev) => rev + 1);
                return await onRestoreRecall(payload);
              }
            : undefined;
          const recalledEntries = await recallAllQueuedMessages({
            sessionId,
            tokens: targetTokens,
            targetDraftKey: sessionId,
            onRestoreRecall: wrappedRestoreRecall,
          });
          for (let i = 0; i < targetTokens.length; i += 1) {
            markQueueIdentityRecalled(sessionId, targetTokens[i], recalledEntries[i]?.requestId ?? targetReqIds[i]);
          }
          setRecalledRevision((rev) => rev + 1);
          return true;
        }
        return false;
      } catch (err) {
        if (isStillCurrent()) {
          const msg = (err as Error)?.message || "排队消息操作失败";
          setErrorMessage(msg);
        }
        return false;
      } finally {
        if (actionInFlightRef.current === flightToken) {
          actionInFlightRef.current = null;
        }
        if (currentSessionIdRef.current === actionSessionId) {
          busyRef.current = false;
          setBusy(false);
        }
      }
    },
    [actionsEnabled, pluginEnabled, state, signature, sessionId, onRecallQueue, onRestoreRecall],
  );

  const displayImages = isCurrentSignature && state.verified
    ? state.images
    : resolveStableRowImages({
        sessionId,
        entries,
        entryRequestIds,
        knownImagesByRequestId,
        prevState: state,
      });

  return {
    pluginEnabled,
    enabled: isActionReady,
    busy,
    reorder: isActionReady && state.reorder,
    images: displayImages,
    tokens: isCurrentSignature ? state.tokens : [],
    promotedTokens,
    statuses: isCurrentSignature ? state.statuses : undefined,
    errorMessage,
    action,
  };
}
