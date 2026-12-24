"use client";

import { useEffect } from "react";
import { isChunkLoadError, shouldAutoReloadForChunkError } from "@/lib/chunk-load-recovery";

/**
 * Catch stale lazy-chunk failures outside React error boundaries (e.g. dynamic
 * imports triggered from event handlers right after a deployment) and reload
 * once with sessionStorage cooldown protection.
 */
export function ChunkLoadRecoveryListener() {
  useEffect(() => {
    const recover = (candidate: unknown) => {
      if (!isChunkLoadError(candidate)) return;
      if (shouldAutoReloadForChunkError(window.sessionStorage)) {
        window.location.reload();
      }
    };
    const onError = (event: ErrorEvent) => {
      recover(event.error ?? (event.message ? { message: event.message } : null));
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      recover(event.reason);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, []);

  return null;
}
