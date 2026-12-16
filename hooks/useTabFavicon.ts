"use client";
import { useEffect, useRef, useState } from "react";
import { useBrowserTabTitle } from "./useBrowserTabTitle";
import { mountTabThemeColor } from "@/lib/browser-tab-appearance";
import { mountTabFavicon, type TabFaviconController } from "@/lib/tab-favicon";
import { deriveNativeTabStatus, type NativeTabStatusEnvelope } from "@/lib/tab-status";
import { isSettingsPluginEnabled, settingsExtensionRegistry } from "@/lib/settings-extensions";

type PublishedStatus = NativeTabStatusEnvelope & { observedAt: number };
type TabWindow = Window & { __PI_WEB_TAB_STATUS_CONTEXT__?: PublishedStatus };
const STATUS_TTL_MS = 12000;

/** SessionSidebar owns the status transport; this hook only renders its latest
 * engine-scoped snapshot and stops its icon when the snapshot becomes stale. */
export function useTabFavicon(engine: "pi" | "codex" | "acp", activeCwd: string | null, selectedSessionId: string | null) {
  const { appearance } = useBrowserTabTitle();
  const logoColor = appearance?.logoColor ?? "", themeColor = appearance?.themeColor ?? "";
  const [enabled, setEnabled] = useState(() => isSettingsPluginEnabled("project-status-indicator"));
  const iconRef = useRef<TabFaviconController | null>(null);

  useEffect(() => {
    const sync = () => setEnabled(isSettingsPluginEnabled("project-status-indicator"));
    const unsubscribe = settingsExtensionRegistry.subscribePreferences(sync);
    window.addEventListener("storage", sync);
    window.addEventListener("pi-enh-settings-changed", sync);
    window.addEventListener("pi-enh-state-hydrated", sync);
    sync();
    return () => {
      unsubscribe();
      window.removeEventListener("storage", sync);
      window.removeEventListener("pi-enh-settings-changed", sync);
      window.removeEventListener("pi-enh-state-hydrated", sync);
    };
  }, []);

  useEffect(() => {
    const icon = mountTabFavicon(engine, document, window, logoColor);
    iconRef.current = icon;
    return () => {
      iconRef.current = null;
      icon.dispose();
    };
  }, [engine, logoColor]);

  useEffect(() => {
    const icon = iconRef.current;
    if (!icon) return;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const update = (event?: Event) => {
      clearTimeout(expiryTimer);
      if (!enabled) { icon.update({ disabled: true }); return; }
      const envelope = (event as CustomEvent<PublishedStatus> | undefined)?.detail ??
        (window as TabWindow).__PI_WEB_TAB_STATUS_CONTEXT__;
      const age = envelope && Number.isFinite(envelope.observedAt) ? performance.now() - envelope.observedAt : Infinity;
      if (!envelope || age < 0 || age >= STATUS_TTL_MS) { icon.update({ healthy: false }); return; }
      const status = deriveNativeTabStatus(envelope, engine, activeCwd, selectedSessionId);
      icon.update(status);
      expiryTimer = setTimeout(() => icon.update({ healthy: false }), STATUS_TTL_MS - age);
    };
    window.addEventListener("pi-web-project-status", update);
    update();
    return () => {
      clearTimeout(expiryTimer);
      window.removeEventListener("pi-web-project-status", update);
    };
  }, [engine, logoColor, enabled, activeCwd, selectedSessionId]);

  useEffect(() => mountTabThemeColor(themeColor, document), [themeColor]);
}
