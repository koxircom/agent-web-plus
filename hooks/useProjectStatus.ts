"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useEnhancementPreference } from "./useEnhancementPreference";
import {
  acknowledgeSessionError,
  getCurrentEffectiveStatus,
  getCurrentProjectStatusKey,
  getProjectActivity,
  getProjectStatusRevision,
  getSessionStatus,
  requestProjectStatusRefresh,
  setProjectStatusMonitoring,
  subscribeProjectStatus,
  syncProjectStatusIndicators,
  type EnhancementProjectActivity,
  type ProjectStatusEntry,
} from "@/lib/project-status-store";

export {
  acknowledgeSessionError,
  getCurrentEffectiveStatus,
  getCurrentProjectStatusKey,
  getProjectActivity,
  getSessionStatus,
  requestProjectStatusRefresh,
  syncProjectStatusIndicators,
  type EnhancementProjectActivity,
  type ProjectStatusEntry,
};

/**
 * Subscribe to the native project status controller and keep monitoring state
 * aligned with the `project-status-indicator` plugin preference.
 */
export function useProjectStatus() {
  const indicatorEnabled = useEnhancementPreference("project-status-indicator");
  const revision = useSyncExternalStore(
    subscribeProjectStatus,
    getProjectStatusRevision,
    () => 0,
  );

  useEffect(() => {
    setProjectStatusMonitoring(indicatorEnabled);
    if (indicatorEnabled) {
      syncProjectStatusIndicators();
    }
  }, [indicatorEnabled]);

  return {
    enabled: indicatorEnabled,
    revision,
    getProjectActivity,
    getSessionStatus,
    acknowledgeSessionError,
    requestProjectStatusRefresh,
  };
}
