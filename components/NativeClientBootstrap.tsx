"use client";

import { useEffect } from "react";
import type { EnhancementStateReadResult } from "@/lib/enhancement-state-store.cjs";
import { scheduleImagePreload } from "@/lib/image-capabilities";
import { initializeNativeComposerModeStore } from "@/lib/native-composer-mode-store";
import {
  initializeNativeNotificationPolicy,
  type NativeNotificationWindow,
} from "@/lib/native-notifications";
import { hydrateInitialEnhancementState } from "@/lib/sidebar-decorations-store";
import { performUuidRouteSelfHeal } from "@/lib/uuid-route-self-heal";

const STANDALONE_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";
const OFFICIAL_PI_VERSION =
  process.env.NEXT_PUBLIC_PI_VERSION && process.env.NEXT_PUBLIC_PI_VERSION !== "unknown"
    ? process.env.NEXT_PUBLIC_PI_VERSION
    : "0.87.1";

export function NativeClientBootstrap({
  initialState,
}: {
  initialState?: EnhancementStateReadResult | null;
  durableStatePresent?: boolean;
}) {
  useEffect(() => {
    const win = window as Window & {
      __PI_WEB_STANDALONE_VERSION__?: string;
      __PI_OFFICIAL_AGENT_VERSION__?: string;
    };
    if (performUuidRouteSelfHeal(win)) return;
    win.__PI_WEB_STANDALONE_VERSION__ = STANDALONE_VERSION;
    win.__PI_OFFICIAL_AGENT_VERSION__ = OFFICIAL_PI_VERSION;
    try {
      if (win.localStorage && !win.localStorage.getItem("pi-locale")) {
        win.localStorage.setItem("pi-locale", "zh-CN");
      }
    } catch {
      // Ignore restricted storage errors.
    }
    initializeNativeNotificationPolicy(win as unknown as NativeNotificationWindow);
    initializeNativeComposerModeStore(win);
    hydrateInitialEnhancementState(initialState ?? null);
    return scheduleImagePreload();
  }, [initialState]);

  return null;
}
