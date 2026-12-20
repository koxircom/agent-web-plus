"use client";

import { useSyncExternalStore } from "react";
import {
  getEnhancementPluginSetting,
  isEnhancementPluginEnabled,
  subscribeEnhancementPreferences,
} from "@/lib/enhancement-preferences-store";

/** Share one native store subscription while each component reads its preference. */
export function useEnhancementPreference(id: string): boolean {
  return useSyncExternalStore(
    subscribeEnhancementPreferences,
    () => isEnhancementPluginEnabled(id),
    () => isEnhancementPluginEnabled(id, () => null),
  );
}

export function useEnhancementSetting<T = unknown>(featureId: string, key: string, serverFallback?: T): T {
  return useSyncExternalStore(
    subscribeEnhancementPreferences,
    () => getEnhancementPluginSetting(featureId, key) as T,
    () => (serverFallback !== undefined ? serverFallback : getEnhancementPluginSetting(featureId, key) as T),
  );
}
