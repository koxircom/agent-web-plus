"use client";

import { useModelQuotaLocks } from "@/hooks/useModelQuotaLocks";
import { findModelQuotaLock, formatQuotaLockHint, isModelQuotaExhausted } from "@/lib/model-quota-locks";
import { ModelLogo, type ModelLogoProps } from "./ModelLogo";

/**
 * ModelLogo that automatically reflects live quota locks: exhausted (locked)
 * models gray out with a recovery-time title; partial cooling keeps color and
 * exposes the compact hint via title.
 */
export function QuotaAwareModelLogo(props: ModelLogoProps) {
  const { locks } = useModelQuotaLocks();
  const lock = findModelQuotaLock(locks, props.provider, props.modelId);
  const exhausted = props.exhausted === true || isModelQuotaExhausted(lock);
  const hint = lock ? formatQuotaLockHint(lock) : null;
  return <ModelLogo {...props} exhausted={exhausted} title={hint ?? props.title} />;
}
