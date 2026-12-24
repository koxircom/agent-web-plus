export type AnnotationSubmissionKind = "send" | "steer" | "followup";

export interface NativeAnnotationSubmission {
  text: string;
  commit: () => void;
}

export interface NativeQuoteAnnotationBridge {
  list: () => unknown[];
  sessionId?: () => string;
  prepareSubmission: (kind: AnnotationSubmissionKind, body: string) => NativeAnnotationSubmission | null;
}

let activeBridge: NativeQuoteAnnotationBridge | null = null;

/**
 * One authoritative annotation list per session for the whole page.
 *
 * The sidebar and the chat window may each mount NativeQuoteAnnotations for the
 * same session. A send-enabled state must come from one source, otherwise a
 * second host that hydrates empty reports "0 条注释" and the composer disables
 * Send even though the other host holds annotations. Hosts therefore read and
 * publish through this shared registry instead of hook-local state.
 */
type AnnotationOwner = { list: () => unknown[] };
type SessionAnnotationsListener = (sessionId: string, items: readonly unknown[]) => void;
const annotationOwners = new Map<string, AnnotationOwner>();
const annotationListeners = new Set<() => void>();
const sessionAnnotationListeners = new Set<SessionAnnotationsListener>();

function notifyAnnotations(): void {
  for (const listener of [...annotationListeners]) {
    try {
      listener();
    } catch {
      // Isolate subscriber errors.
    }
  }
}

export function publishSessionAnnotations(sessionId: string, items: readonly unknown[]): void {
  if (!sessionId) return;
  for (const listener of [...sessionAnnotationListeners]) {
    try {
      listener(sessionId, items);
    } catch {
      // Isolate subscriber errors.
    }
  }
}

export function subscribeSessionAnnotations(listener: SessionAnnotationsListener): () => void {
  sessionAnnotationListeners.add(listener);
  return () => {
    sessionAnnotationListeners.delete(listener);
  };
}

/** Register this host's live list; registerAll=false for secondary hosts. */
export function registerAnnotationOwner(sessionId: string, owner: AnnotationOwner): () => void {
  if (sessionId) annotationOwners.set(sessionId, owner);
  return () => {
    if (sessionId && annotationOwners.get(sessionId) === owner) annotationOwners.delete(sessionId);
  };
}

export function notifyAnnotationChange(): void {
  notifyAnnotations();
}

export function subscribeAnnotationChange(listener: () => void): () => void {
  annotationListeners.add(listener);
  return () => annotationListeners.delete(listener);
}

/** Count from the authoritative host for this session, not a local copy. */
export function getAnnotationCountFor(sessionId: string | null | undefined): number {
  if (!sessionId) return 0;
  const owner = annotationOwners.get(sessionId);
  if (owner) {
    try {
      const live = owner.list()?.length ?? 0;
      if (live > 0) return live;
    } catch {
      // A broken owner must not hide a persisted list below.
    }
  }
  // Owner absent or still empty: a persisted list for this session is still
  // the user's annotation and must keep "只有注释" sendable.
  try {
    const raw = typeof window === "undefined" ? null : window.localStorage.getItem("pi-enh-annotations-v1:" + sessionId);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item) => item && typeof (item as Record<string, unknown>).quote === "string").length
      : 0;
  } catch {
    return 0;
  }
}

export function registerNativeAnnotationBridge(bridge: NativeQuoteAnnotationBridge): () => void {
  activeBridge = bridge;
  return () => {
    if (activeBridge === bridge) {
      activeBridge = null;
    }
  };
}

export function getNativeAnnotationCount(sessionId?: string | null): number {
  if (sessionId) {
    const owned = getAnnotationCountFor(sessionId);
    // No registered host for this session yet: fall back to the active bridge
    // only when it matches this session (or does not report a sessionId).
    if (owned > 0) return owned;
    const bridgeCount = (() => {
      try {
        const bridgeSid = activeBridge?.sessionId?.();
        if (bridgeSid && bridgeSid !== sessionId) return 0;
        return activeBridge?.list?.()?.length ?? 0;
      } catch {
        return 0;
      }
    })();
    return Math.max(owned, bridgeCount);
  }
  try {
    return activeBridge?.list?.()?.length ?? 0;
  } catch {
    return 0;
  }
}

export function prepareNativeAnnotationSubmission(
  kind: AnnotationSubmissionKind,
  body: string,
): NativeAnnotationSubmission | null {
  try {
    return activeBridge?.prepareSubmission?.(kind, body) ?? null;
  } catch {
    return null;
  }
}
