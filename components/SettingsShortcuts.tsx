"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";
import { settingsExtensionRegistry } from "@/lib/settings-extensions";
import { getLastSettingsSection, settingsSectionRequiresProject, type SettingsSection } from "@/lib/settings-navigation";
import {
  preloadCheckpointRollbackModal,
  preloadGitMultiDiffModal,
  preloadUnifiedTasksPopover,
} from "./app-shell/AppShellDynamicPanels";
import { SettingsSectionIcon, preloadSettingsSection } from "./SettingsSectionMeta";

const serverShortcuts = () => null;

/** React keeps button identity across late preferences, relabels and reorders. */
function SettingsGearIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function SettingsShortcuts({ cwd, onOpen, gearOnly = false }: { cwd: string | null; onOpen: (section: SettingsSection) => void; gearOnly?: boolean }) {
  const { t, locale } = useI18n();
  const isEn = locale === "en";
  const webUserCaps = useWebUserCapabilities();
  const canManage = webUserCaps.loaded && webUserCaps.canManage;
  const isMember = webUserCaps.loaded && !webUserCaps.canManage;
  const preloadWithAccess = (target: SettingsSection) => {
    const allowDataPrefetch = canManage || target === "general" || target === "usage" || target === "archived";
    preloadSettingsSection(target, cwd, allowDataPrefetch, isMember);
  };
  const shortcuts = useSyncExternalStore(
    settingsExtensionRegistry.subscribeSidebarShortcuts,
    settingsExtensionRegistry.getSidebarShortcuts,
    serverShortcuts,
  );
  useEffect(() => {
    if (!gearOnly || typeof window === "undefined") return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const warmModals = () => {
      const target = getLastSettingsSection(cwd);
      const allowPrefetch = canManage || target === "general" || target === "usage" || target === "archived";
      preloadSettingsSection(target, cwd, allowPrefetch, isMember);
      void preloadGitMultiDiffModal().catch(() => {});
      void preloadCheckpointRollbackModal().catch(() => {});
      void preloadUnifiedTasksPopover().catch(() => {});
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(warmModals, { timeout: 1800 });
      return () => { win.cancelIdleCallback?.(id); };
    }
    const timer = window.setTimeout(warmModals, 1800);
    return () => { window.clearTimeout(timer); };
  }, [gearOnly, cwd, canManage, isMember]);
  if (gearOnly) {
    const preloadTarget = () => preloadWithAccess(getLastSettingsSection(cwd));
    return (
      <button
        type="button"
        className="sidebar-footer-settings-btn"
        data-shortcut-id="general"
        aria-label={t("common.settings")}
        title={t("common.settings")}
        onPointerEnter={preloadTarget}
        onFocus={preloadTarget}
        onClick={() => onOpen(getLastSettingsSection(cwd))}
      >
        <SettingsGearIcon />
      </button>
    );
  }
  const rows = shortcuts?.length ? shortcuts : [
    { id: "models" as const, label: t("common.models") },
    { id: "skills" as const, label: t("common.skills") },
    { id: "general" as const, label: t("common.settings") },
  ];
  return rows.map(({ id, label: rawLabel }) => {
    const label = isEn
      ? (id === "enhancements" ? "Enhancements" : id === "archived" ? "Archived" : id === "usage" ? "Usage" : rawLabel)
      : rawLabel;
    const disabled = settingsSectionRequiresProject(id) && !cwd;
    return <button key={id} type="button" className="pi-enh-shortcut-btn" data-shortcut-id={id}
      disabled={disabled} aria-label={label}
      title={disabled ? t("settings.projectRequired") : shortcuts ? (isEn ? `${label} (click to open, double-click to remove)` : `${label}（点击直达，双击可移除）`) : label}
      onPointerEnter={() => preloadWithAccess(id)} onFocus={() => preloadWithAccess(id)}
      onClick={() => onOpen(shortcuts || id !== "general" ? id : getLastSettingsSection(cwd))}
      onDoubleClick={() => { if (shortcuts) settingsExtensionRegistry.invokeTabAction(id); }}>
      <SettingsSectionIcon section={id} size={14} strokeWidth={2} /><span>{label}</span>
    </button>;
  });
}

/** A preference can remove the opener; return to a surviving toolbar control. */
export function resolveSettingsShortcutFocus(host: HTMLElement | null, opener: Element): Element | null {
  const id = opener.getAttribute("data-shortcut-id");
  if (!id) return opener;
  const buttons = Array.from(host?.querySelectorAll<HTMLButtonElement>("button[data-shortcut-id]:not(:disabled)") ?? []);
  return buttons.find(button => button.dataset.shortcutId === id) ?? buttons[0] ?? null;
}
