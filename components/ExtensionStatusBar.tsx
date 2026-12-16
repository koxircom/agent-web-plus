"use client";

import { stripAnsi } from "@/lib/ansi";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/types";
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
  // Composer protocol state belongs to the shared mode controls, not a JSON footer.
  // Keep it in the session hook for GET/SSE synchronization; other extensions render normally.
  const visibleStatuses = statuses.filter(status => status.key !== "composer-modes");

  // Retired in v1.42.7: session title now renders directly in the top bar; no longer hijack the bottom status line when collapsed.
  void sidebarCollapsed;
  void collapsedTitle;
  void session;
  void onExpandSidebar;
  void controlledEnabled;
  const hasShelfContent = visibleStatuses.length > 0 || widgets.length > 0;

  if (!hasShelfContent) {
    if (renderSlot) {
      return <div className="chat-composer-status-slot" aria-hidden="true" />;
    }
    return null;
  }

  const rawStatusLine = formatExtensionStatusLine(visibleStatuses);
  const statusLine = modesEnabled ? formatComposerStatusText(rawStatusLine, true) : rawStatusLine;
  const plainStatusLine = stripAnsi(modesEnabled ? formatComposerStatusText(rawStatusLine, false) : rawStatusLine);
  const shelfClassName = `extension-status-shelf${widgets.length > 0 ? " has-widgets" : ""}${visibleStatuses.length > 0 ? " has-status" : ""}`;

  return (
    <div className={shelfClassName}>
      {widgets.length > 0 && <ExtensionWidgets widgets={widgets} />}
      {visibleStatuses.length > 0 && (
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
      )}
    </div>
  );
}
