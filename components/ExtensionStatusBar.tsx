"use client";

import { stripAnsi } from "@/lib/ansi";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/types";
import type {
  ComposerRuntimeActionId,
  ComposerRuntimeStatus,
  ComposerStatusNotice,
} from "@/lib/composer-status-bar";
import { AnsiText } from "./AnsiText";
import { ExtensionWidgets } from "./ExtensionWidgets";
import { formatComposerStatusText } from "@/lib/composer-status-text";
import { useComposerLayoutPreferences } from "@/hooks/useComposerLayoutPreferences";
import { useI18n } from "@/hooks/useI18n";

export function sanitizeExtensionStatusText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\t/g, " ").replace(/ +/g, " ").trim())
    .join("\n")
    .trim();
}

export function formatExtensionStatusLine(statuses: ExtensionStatusItem[]): string {
  return [...statuses]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ text }) => sanitizeExtensionStatusText(text))
    .join(" ");
}

export function getSafeSessionTitle(session: { name?: string; id?: string } | null | undefined): string {
  if (!session) return "会话";
  const raw = typeof session.name === "string" ? session.name.trim() : "";
  if (!raw) return "会话";
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw);
  if (isUuid || raw === session.id) return "会话";
  return raw;
}

export interface ExtensionStatusBarProps {
  statuses: ExtensionStatusItem[];
  widgets?: ExtensionWidgetItem[];
  session?: { name?: string; id?: string } | null;
  sidebarCollapsed?: boolean;
  collapsedTitle?: string | null;
  onExpandSidebar?: () => void;
  enabled?: boolean;
  renderSlot?: boolean;
  isSessionRunning?: boolean;
  runtimeStatus?: ComposerRuntimeStatus | null;
  inlineNotice?: ComposerStatusNotice | null;
  columnEndInset?: number;
  onRuntimeAction?: (actionId: ComposerRuntimeActionId) => void;
  onPauseNotice?: (id: string | null) => void;
  onDismissNotice?: (id: string) => void;
}

export function ExtensionStatusBar({
  statuses,
  widgets = [],
  session,
  sidebarCollapsed = false,
  collapsedTitle = null,
  onExpandSidebar,
  enabled: controlledEnabled,
  renderSlot = false,
  isSessionRunning = true,
  runtimeStatus = null,
  inlineNotice = null,
  columnEndInset = 0,
  onRuntimeAction,
  onPauseNotice,
  onDismissNotice,
}: ExtensionStatusBarProps) {
  const { modesEnabled } = useComposerLayoutPreferences();
  const { t } = useI18n();
  // Composer protocol state belongs to the shared mode controls, not a JSON footer.
  // Keep it in the session hook for GET/SSE synchronization; other extensions render normally.
  // When the session is idle, filter out stale Elapsed timers emitted under key "tps".
  const visibleStatuses = statuses.filter((status) => {
    if (status.key === "composer-modes") return false;
    if (!isSessionRunning && status.key === "tps" && /^\s*Elapsed\b/i.test(stripAnsi(status.text))) {
      return false;
    }
    return true;
  });

  // Retired in v1.42.7: session title now renders directly in the top bar; no longer hijack the bottom status line when collapsed.
  void sidebarCollapsed;
  void collapsedTitle;
  void session;
  void onExpandSidebar;
  void controlledEnabled;

  const hasWidgets = widgets.length > 0;
  const hasExtensionContent = visibleStatuses.length > 0 || hasWidgets;
  const hasRuntimeContent = Boolean(runtimeStatus || inlineNotice);
  const hasShelfContent = hasExtensionContent || hasRuntimeContent;

  if (!hasShelfContent) {
    if (renderSlot) {
      return <div className="chat-composer-status-slot" aria-hidden="true" />;
    }
    return null;
  }

  const runtimeTitle = runtimeStatus
    ? (runtimeStatus.detail ? `${runtimeStatus.label} · ${runtimeStatus.detail}` : runtimeStatus.label)
    : undefined;

  const runtimeStatusEl = runtimeStatus ? (
    <div
      role={runtimeStatus.kind === "offline-error" ? "alert" : "status"}
      aria-live="polite"
      className={`composer-runtime-status is-${runtimeStatus.tone}${runtimeStatus.pulse ? " is-pulsing" : ""}`}
      data-composer-runtime-kind={runtimeStatus.kind}
      data-composer-runtime-tone={runtimeStatus.tone}
      data-session-sync-status={runtimeStatus.syncAttr}
      title={runtimeTitle}
    >
      {runtimeStatus.spin ? (
        <span className="composer-status-spinner" aria-hidden="true" />
      ) : (
        <span className="composer-status-dot" aria-hidden="true" />
      )}
      <span className="composer-status-label">{runtimeStatus.label}</span>
      {runtimeStatus.detail && (
        <span className="composer-status-detail">{runtimeStatus.detail}</span>
      )}
      {runtimeStatus.actionLabel && runtimeStatus.actionId && onRuntimeAction && (
        <button
          type="button"
          className="composer-status-action"
          data-composer-status-action={runtimeStatus.actionId}
          onClick={() => onRuntimeAction(runtimeStatus.actionId!)}
        >
          {runtimeStatus.actionLabel}
        </button>
      )}
    </div>
  ) : null;

  const inlineNoticeEl = inlineNotice ? (
    <div
      role="status"
      aria-live="polite"
      className={`composer-status-notice is-${inlineNotice.tone}${inlineNotice.exiting ? " is-exiting" : ""}${runtimeStatusEl ? " has-leading-status" : ""}`}
      data-composer-status-notice="true"
      data-composer-status-notice-tone={inlineNotice.tone}
      title={inlineNotice.message}
      onMouseEnter={() => onPauseNotice?.(inlineNotice.id)}
      onMouseLeave={(event) => {
        if (!event.currentTarget.contains(document.activeElement)) onPauseNotice?.(null);
      }}
      onFocus={() => onPauseNotice?.(inlineNotice.id)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !event.currentTarget.matches(":hover")) {
          onPauseNotice?.(null);
        }
      }}
    >
      <span className="composer-status-dot" aria-hidden="true" />
      <span className="composer-status-notice-text">{inlineNotice.message}</span>
      {(inlineNotice.count ?? 1) > 1 && (
        <span className="composer-status-notice-count" data-composer-notice-count={String(inlineNotice.count)}>
          ×{inlineNotice.count}
        </span>
      )}
      {(inlineNotice.extraCount ?? 0) > 0 && (
        <span className="composer-status-notice-count" data-composer-notice-extra={String(inlineNotice.extraCount)}>
          +{inlineNotice.extraCount}
        </span>
      )}
      {onDismissNotice && (
        <button
          type="button"
          className="composer-status-notice-dismiss"
          aria-label={t("chat.statusBar.dismissNotice")}
          title={t("chat.statusBar.dismissNotice")}
          onClick={() => onDismissNotice(inlineNotice.id)}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      )}
    </div>
  ) : null;

  // Slot switching: when a transient sync/system status or lightweight inline notice
  // is active, temporarily replace the regular extension status line (e.g. LSP) instead
  // of crowding both side-by-side. Keep widgets intact if any are mounted.
  if (hasRuntimeContent && !hasWidgets) {
    return (
      <div
        className="chat-composer-status-slot has-runtime-status"
        data-composer-status-bar="true"
        style={columnEndInset > 0 ? { paddingRight: 16 + columnEndInset } : undefined}
      >
        <div className="composer-status-bar-inner">
          {runtimeStatusEl}
          {inlineNoticeEl}
        </div>
      </div>
    );
  }

  const showExtensionStatusLine = !hasRuntimeContent && visibleStatuses.length > 0;
  const rawStatusLine = showExtensionStatusLine ? formatExtensionStatusLine(visibleStatuses) : "";
  const statusLine = showExtensionStatusLine
    ? (modesEnabled ? formatComposerStatusText(rawStatusLine, true) : rawStatusLine)
    : "";
  const plainStatusLine = showExtensionStatusLine
    ? stripAnsi(modesEnabled ? formatComposerStatusText(rawStatusLine, false) : rawStatusLine)
    : "";
  const shelfClassName = `extension-status-shelf${hasWidgets ? " has-widgets" : ""}${showExtensionStatusLine ? " has-status" : ""}${hasRuntimeContent ? " has-runtime-status" : ""}`;

  return (
    <div
      className={shelfClassName}
      data-composer-status-bar={hasRuntimeContent ? "true" : undefined}
    >
      {hasWidgets && <ExtensionWidgets widgets={widgets} />}
      {hasRuntimeContent ? (
        <>
          {runtimeStatusEl}
          {inlineNoticeEl}
        </>
      ) : (
        showExtensionStatusLine && (
          <div
            role="status"
            className="extension-status-line"
            data-pi-native-composer-status-owner="true"
            aria-label={plainStatusLine}
            title={plainStatusLine}
          >
            <span className="extension-status-text">
              <AnsiText text={statusLine} />
            </span>
          </div>
        )
      )}
    </div>
  );
}
