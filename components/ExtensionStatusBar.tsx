"use client";

import { useEffect, useState } from "react";
import { stripAnsi } from "@/lib/ansi";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/types";
import { isSettingsPluginEnabled, settingsExtensionRegistry } from "@/lib/settings-extensions";
import { AnsiText } from "./AnsiText";
import { ExtensionWidgets } from "./ExtensionWidgets";
import { formatComposerStatusText } from "@/lib/composer-status-text";
import { useComposerLayoutPreferences } from "@/hooks/useComposerLayoutPreferences";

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
}: ExtensionStatusBarProps) {
  const { modesEnabled } = useComposerLayoutPreferences();
  const [pluginEnabled, setPluginEnabled] = useState(() => {
    if (controlledEnabled !== undefined) return controlledEnabled;
    return isSettingsPluginEnabled("collapsed-sidebar-session-title");
  });

  useEffect(() => {
    if (controlledEnabled !== undefined) {
      setPluginEnabled(controlledEnabled);
      return;
    }
    const sync = () => {
      setPluginEnabled(isSettingsPluginEnabled("collapsed-sidebar-session-title"));
    };
    sync();
    if (typeof window !== "undefined") {
      window.addEventListener("storage", sync);
      window.addEventListener("pi-collapsed-title-toggle", sync);
      const unsubscribePreferences = settingsExtensionRegistry.subscribePreferences(sync);
      return () => {
        window.removeEventListener("storage", sync);
        window.removeEventListener("pi-collapsed-title-toggle", sync);
        unsubscribePreferences();
      };
    }
  }, [controlledEnabled]);

  const isFeatureEnabled = controlledEnabled !== undefined ? controlledEnabled : pluginEnabled;

  // Composer protocol state belongs to the shared mode controls, not a JSON footer.
  // Keep it in the session hook for GET/SSE synchronization; other extensions render normally.
  const visibleStatuses = statuses.filter(status => status.key !== "composer-modes");

  const criticalLiveStatus = visibleStatuses.find(status => status.key === "codex-live-status" && status.text.trim());

  const effectiveTitle = collapsedTitle ?? (session ? getSafeSessionTitle(session) : null);
  const showCollapsedTitle = Boolean(isFeatureEnabled && sidebarCollapsed && effectiveTitle);

  const hasShelfContent = visibleStatuses.length > 0 || widgets.length > 0 || showCollapsedTitle;

  if (!hasShelfContent) {
    if (renderSlot) {
      return <div className="chat-composer-status-slot" aria-hidden="true" />;
    }
    return null;
  }

  const rawStatusLine = formatExtensionStatusLine(visibleStatuses);
  const statusLine = modesEnabled ? formatComposerStatusText(rawStatusLine, true) : rawStatusLine;
  const plainStatusLine = stripAnsi(modesEnabled ? formatComposerStatusText(rawStatusLine, false) : rawStatusLine);
  const criticalText = criticalLiveStatus?.text ?? "";
  const visibleCriticalText = modesEnabled ? formatComposerStatusText(criticalText, true) : criticalText;
  const accessibleCriticalText = stripAnsi(modesEnabled ? formatComposerStatusText(criticalText, false) : criticalText);
  const shelfClassName = `extension-status-shelf${widgets.length > 0 ? " has-widgets" : ""}${visibleStatuses.length > 0 ? " has-status" : ""}${showCollapsedTitle ? " has-collapsed-title" : ""}`;

  return (
    <div className={shelfClassName}>
      {widgets.length > 0 && <ExtensionWidgets widgets={widgets} />}
      {showCollapsedTitle && criticalLiveStatus && (
        <div role="status" data-native-live-warning="true" data-pi-native-composer-status-owner="true" className="extension-status-line" style={{ flex: "0 0 100%", boxSizing: "border-box" }} aria-label={accessibleCriticalText} title={accessibleCriticalText}>
          <span className="extension-status-text" style={{ whiteSpace: "normal" }}><AnsiText text={visibleCriticalText} /></span>
        </div>
      )}
      {showCollapsedTitle ? (
        <div
          role="button"
          tabIndex={0}
          aria-label={`当前会话：${effectiveTitle}（点击展开会话列表）`}
          title={`当前会话：${effectiveTitle}（点击展开会话列表）`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onExpandSidebar?.();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              onExpandSidebar?.();
            }
          }}
          className="pi-enh-collapsed-session-title-badge"
        >
          <span
            className="pi-enh-collapsed-session-title-badge-icon"
            aria-hidden="true"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </span>
          <span
            className="pi-enh-collapsed-session-title-badge-text"
          >
            {effectiveTitle}
          </span>
        </div>
      ) : (
        visibleStatuses.length > 0 && (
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
