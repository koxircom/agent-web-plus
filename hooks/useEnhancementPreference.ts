"use client";

import { useSyncExternalStore } from "react";
import { isSettingsPluginEnabled, settingsExtensionRegistry } from "@/lib/settings-extensions";

const listeners = new Set<() => void>();
let detach: (() => void) | undefined;
const notify = () => { for (const listener of [...listeners]) listener(); };

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    const unsubscribe = settingsExtensionRegistry.subscribePreferences(notify);
    if (typeof window !== "undefined") window.addEventListener("storage", notify);
    detach = () => {
      unsubscribe();
      if (typeof window !== "undefined") window.removeEventListener("storage", notify);
    };
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { detach?.(); detach = undefined; }
  };
}

/** Share one subscription while each component reads its own existing preference. */
export function useEnhancementPreference(id: string): boolean {
  return useSyncExternalStore(subscribe,
    () => isSettingsPluginEnabled(id),
    () => isSettingsPluginEnabled(id, () => null));
}
