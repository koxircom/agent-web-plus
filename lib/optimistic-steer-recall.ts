import { recallSingleQueuedMessage } from "./composer-queue-client.ts";
import { markQueueIdentityRecalled, type RecalledPromptRestoration } from "./queue-recall-client.ts";
import { removeOptimisticSteer, type OptimisticSteerEntry } from "./optimistic-steer-store.ts";

export interface RecallOptimisticSteerOptions {
  entry: OptimisticSteerEntry;
  onRestoreRecall: (payload: RecalledPromptRestoration) => Promise<boolean>;
  recallFn?: typeof recallSingleQueuedMessage;
  markRecalledFn?: typeof markQueueIdentityRecalled;
  removeEntryFn?: typeof removeOptimisticSteer;
}

export interface RecallOptimisticSteerResult {
  ok: boolean;
  error?: string;
}

export async function recallOptimisticSteerEntry(
  options: RecallOptimisticSteerOptions,
): Promise<RecallOptimisticSteerResult> {
  const {
    entry,
    onRestoreRecall,
    recallFn = recallSingleQueuedMessage,
    markRecalledFn = markQueueIdentityRecalled,
    removeEntryFn = removeOptimisticSteer,
  } = options;

  const sessionId = entry.sessionId.trim();
  const token = entry.token.trim();
  if (!sessionId || !token) {
    return { ok: false, error: "缺少会话或排队标识，未执行撤回" };
  }

  try {
    await recallFn({
      sessionId,
      token,
      targetDraftKey: sessionId,
      onRestoreRecall: async (payload) => {
        const resolvedReqId = payload.entries[0]?.requestId ?? entry.requestId ?? undefined;
        const normalizedPayload: RecalledPromptRestoration =
          resolvedReqId && payload.entries[0] && !payload.entries[0].requestId
            ? {
                ...payload,
                entries: payload.entries.map((item, idx) =>
                  idx === 0 ? { ...item, requestId: resolvedReqId } : item,
                ),
              }
            : payload;
        const restored = await onRestoreRecall(normalizedPayload);
        if (restored) {
          markRecalledFn(sessionId, token, resolvedReqId);
        }
        return restored;
      },
    });
    removeEntryFn(sessionId, token);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.message.trim()
        ? err.message.trim()
        : "撤回失败，消息仍保留",
    };
  }
}
