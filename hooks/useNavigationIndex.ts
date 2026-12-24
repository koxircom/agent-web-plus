"use client";
import { useEffect, useRef, useState } from "react";

export interface NavigationIndex { totalTurns: number; turns: { number: number; preview: string }[] }

export function supportsServerNavigationIndex(sessionId: string | null | undefined): boolean {
  return typeof sessionId === "string" && (sessionId.startsWith("codex:") || sessionId.startsWith("acp:"));
}

export function parseNavigationIndex(value: unknown): NavigationIndex | null {
  const data = value as { available?: boolean; totalTurns?: number; turns?: NavigationIndex["turns"] };
  if (data?.available === false) return null;
  if (!Number.isSafeInteger(data?.totalTurns) || data.totalTurns! < 0 || !Array.isArray(data.turns)
    || data.turns.length > 1000) throw new Error("轮次索引格式无效");
  let previous = 0;
  for (const turn of data.turns) {
    if (!Number.isSafeInteger(turn.number) || turn.number <= previous || turn.number > data.totalTurns!
      || typeof turn.preview !== "string" || Array.from(turn.preview).length > 512) throw new Error("轮次索引格式无效");
    previous = turn.number;
  }
  return { totalTurns: data.totalTurns!, turns: data.turns };
}

/** Titles are a navigation view only. They never become transcript messages. */
export function useNavigationIndex(sessionId: string | null, visible: boolean, totalTurns: number) {
  const supportsIndex = supportsServerNavigationIndex(sessionId);
  const [snapshot, setSnapshot] = useState<{ id: string; value: NavigationIndex | null } | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const currentId = useRef(sessionId); currentId.current = sessionId;
  const value = !supportsIndex
    ? (sessionId ? null : undefined)
    : snapshot?.id === sessionId
      ? snapshot.value
      : undefined;

  useEffect(() => {
    if (!visible || !sessionId || !supportsIndex || value === null) {
      if (!supportsIndex) setError(false);
      return;
    }
    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    setError(false);

    const load = async (remainingRetries: number) => {
      try {
        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/navigation`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) {
          if (remainingRetries > 0 && response.status >= 500) {
            retryTimer = setTimeout(() => { void load(remainingRetries - 1); }, 400);
            return;
          }
          throw new Error("轮次索引读取失败");
        }
        const data = response.status === 204 ? null : parseNavigationIndex(await response.json());
        if (!controller.signal.aborted && currentId.current === sessionId) setSnapshot({ id: sessionId, value: data });
      } catch {
        if (controller.signal.aborted || currentId.current !== sessionId) return;
        if (remainingRetries > 0) {
          retryTimer = setTimeout(() => { void load(remainingRetries - 1); }, 400);
          return;
        }
        setError(true);
      }
    };

    void load(1);
    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      controller.abort();
    };
    // A new total refreshes titles; ordinary assistant/tool deltas do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, supportsIndex, visible, totalTurns, attempt]);

  return {
    value,
    error: supportsIndex ? error : false,
    retry: () => {
      if (supportsIndex) setAttempt((n) => n + 1);
    },
  };
}
