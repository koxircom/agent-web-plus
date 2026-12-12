"use client";

import { useRuntimeVersionSync } from "@/lib/runtime-version-sync";
import styles from "./VersionStaleBanner.module.css";

export interface VersionStaleBannerProps {
  currentVersion?: string;
  initialServerVersion?: string | null;
}

export function VersionStaleBanner({
  currentVersion = process.env.NEXT_PUBLIC_APP_VERSION,
  initialServerVersion = null,
}: VersionStaleBannerProps) {
  const {
    currentVersion: resolvedCurrent,
    serverVersion,
    stale,
    dismissed,
    dismiss,
    hardReload,
  } = useRuntimeVersionSync(currentVersion, initialServerVersion);

  if (!stale || dismissed || !serverVersion) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-version-stale-banner="true"
      data-server-version={serverVersion}
      data-current-version={resolvedCurrent}
      className={styles.banner}
    >
      <div className={styles.lead}>
        <span aria-hidden="true" className={styles.dot} />
        <span className={styles.message}>
          发现新版本 v{serverVersion}
          {resolvedCurrent ? (
            <span className={styles.currentVersion}>（当前页面 v{resolvedCurrent}）</span>
          ) : null}
        </span>
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          data-version-stale-refresh="true"
          className={styles.refreshBtn}
          onClick={hardReload}
        >
          立即刷新
        </button>
        <button
          type="button"
          aria-label="暂不提醒"
          title="暂不提醒"
          data-version-stale-dismiss="true"
          className={styles.dismissBtn}
          onClick={dismiss}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
