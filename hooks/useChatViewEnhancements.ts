"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  isEnhancementPluginEnabled,
  PROCESS_COLLAPSE_CHANGE_EVENT,
  type EnhancementWindowLike,
} from "@/lib/enhancement-chat-bridge";
import { installNativeHistorySpeedFlag } from "@/lib/native-model-speed";

export interface ChatViewEnhancementsSnapshot {
  nativeMessageFontEnabled: boolean;
  scrollbarEnabled: boolean;
  streamingThinkingGuardEnabled: boolean;
  taskToolAutoCollapseEnabled: boolean;
  toolCardLayoutStabilityEnabled: boolean;
  compactionAutoCollapseEnabled: boolean;
  modelSpeedEnabled: boolean;
  virtualScrollEnabled: boolean;
}

export interface ChatViewEnhancementsOptions {
  isRunning?: boolean;
}

export const CHAT_VIEW_ENHANCEMENT_EVENTS = [
  "pi-enh-settings-changed",
  "pi-enh-state-change",
  PROCESS_COLLAPSE_CHANGE_EVENT,
  "pi:compaction-preferences-change",
  "pi:native-model-speed-change",
] as const;

export const SERVER_CHAT_VIEW_ENHANCEMENTS_SNAPSHOT: ChatViewEnhancementsSnapshot = Object.freeze({
  nativeMessageFontEnabled: true,
  scrollbarEnabled: true,
  streamingThinkingGuardEnabled: true,
  taskToolAutoCollapseEnabled: true,
  toolCardLayoutStabilityEnabled: true,
  compactionAutoCollapseEnabled: true,
  modelSpeedEnabled: true,
  virtualScrollEnabled: true,
});

interface StyleLike {
  setProperty(name: string, value: string): void;
}

interface ClassListLike {
  toggle(token: string, force?: boolean): boolean | void;
}

export interface ChatViewDomRootLike {
  classList: ClassListLike;
  style: StyleLike;
}

const snapshotCache = new WeakMap<object, { key: string; value: ChatViewEnhancementsSnapshot }>();

function buildSnapshotKey(s: ChatViewEnhancementsSnapshot): string {
  return [
    s.nativeMessageFontEnabled ? "1" : "0",
    s.scrollbarEnabled ? "1" : "0",
    s.streamingThinkingGuardEnabled ? "1" : "0",
    s.taskToolAutoCollapseEnabled ? "1" : "0",
    s.toolCardLayoutStabilityEnabled ? "1" : "0",
    s.compactionAutoCollapseEnabled ? "1" : "0",
    s.modelSpeedEnabled ? "1" : "0",
    s.virtualScrollEnabled ? "1" : "0",
  ].join(":");
}

export function readChatViewEnhancementsSnapshot(
  win: (EnhancementWindowLike & { localStorage?: Storage }) | null | undefined = typeof window !== "undefined"
    ? (window as unknown as EnhancementWindowLike & { localStorage?: Storage })
    : null,
): ChatViewEnhancementsSnapshot {
  if (!win) return SERVER_CHAT_VIEW_ENHANCEMENTS_SNAPSHOT;

  const next: ChatViewEnhancementsSnapshot = {
    nativeMessageFontEnabled: isEnhancementPluginEnabled("native-message-font", win),
    scrollbarEnabled: isEnhancementPluginEnabled("chat-scrollbar", win),
    streamingThinkingGuardEnabled: isEnhancementPluginEnabled("streaming-thinking-guard", win),
    taskToolAutoCollapseEnabled: isEnhancementPluginEnabled("task-tool-auto-collapse", win),
    toolCardLayoutStabilityEnabled: isEnhancementPluginEnabled("tool-card-layout-stability", win),
    compactionAutoCollapseEnabled: isEnhancementPluginEnabled("compaction-auto-collapse", win),
    modelSpeedEnabled: isEnhancementPluginEnabled("model-generation-speed", win),
    virtualScrollEnabled: isEnhancementPluginEnabled("session-virtual-scroll", win),
  };

  const key = buildSnapshotKey(next);
  const cached = snapshotCache.get(win);
  if (cached && cached.key === key) return cached.value;

  const frozen = Object.freeze(next);
  snapshotCache.set(win, { key, value: frozen });
  return frozen;
}

export function getServerChatViewEnhancementsSnapshot(): ChatViewEnhancementsSnapshot {
  return SERVER_CHAT_VIEW_ENHANCEMENTS_SNAPSHOT;
}

export function applyChatViewEnhancementDomState(
  root: ChatViewDomRootLike | null | undefined,
  snapshot: ChatViewEnhancementsSnapshot,
  options?: ChatViewEnhancementsOptions,
): void {
  if (!root) return;
  root.classList.toggle("pi-enh-native-message-font-active", snapshot.nativeMessageFontEnabled);
  root.classList.toggle("pi-enh-scrollbar-active", snapshot.scrollbarEnabled);
  root.classList.toggle("pi-enh-streaming-thinking-guard-active", snapshot.streamingThinkingGuardEnabled);
  root.classList.toggle("pi-enh-tool-collapse-active", snapshot.taskToolAutoCollapseEnabled);
  root.classList.toggle("pi-enh-tool-card-layout-stability-active", snapshot.toolCardLayoutStabilityEnabled);
  root.classList.toggle("pi-enh-compaction-collapse-active", snapshot.compactionAutoCollapseEnabled);
  root.classList.toggle("pi-enh-virtual-scroll-active", snapshot.virtualScrollEnabled);
  root.classList.toggle("pi-enh-chat-running", Boolean(options?.isRunning));

  root.style.setProperty(
    "--pi-enh-message-font-size",
    snapshot.nativeMessageFontEnabled ? "var(--chat-content-font-size, 14px)" : "inherit",
  );
  root.style.setProperty(
    "--pi-enh-message-line-height",
    snapshot.nativeMessageFontEnabled ? "1.7" : "inherit",
  );
  root.style.setProperty(
    "--pi-enh-scrollbar-width",
    snapshot.scrollbarEnabled ? "thin" : "auto",
  );
  root.style.setProperty(
    "--pi-enh-scrollbar-color",
    snapshot.scrollbarEnabled
      ? "color-mix(in srgb, var(--border, #3f3f46) 90%, transparent) transparent"
      : "auto",
  );
  root.style.setProperty(
    "--pi-enh-model-speed-visible",
    snapshot.modelSpeedEnabled ? "1" : "0",
  );
}

export function subscribeChatViewEnhancementPreferences(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};

  const handleStorage = (event: StorageEvent) => {
    if (
      event.key === null
      || event.key === "pi-enh-settings-v1"
      || event.key.startsWith("pi-enh-plugin-")
    ) {
      onChange();
    }
  };

  window.addEventListener("storage", handleStorage);
  for (const eventName of CHAT_VIEW_ENHANCEMENT_EVENTS) {
    window.addEventListener(eventName, onChange);
  }

  return () => {
    window.removeEventListener("storage", handleStorage);
    for (const eventName of CHAT_VIEW_ENHANCEMENT_EVENTS) {
      window.removeEventListener(eventName, onChange);
    }
  };
}

export function useChatViewEnhancements(options?: ChatViewEnhancementsOptions): ChatViewEnhancementsSnapshot {
  const snapshot = useSyncExternalStore(
    subscribeChatViewEnhancementPreferences,
    readChatViewEnhancementsSnapshot,
    getServerChatViewEnhancementsSnapshot,
  );
  const isRunning = Boolean(options?.isRunning);

  useEffect(() => {
    if (typeof window !== "undefined") {
      installNativeHistorySpeedFlag(window as unknown as { __PI_ENH_NATIVE_HISTORY_SPEED__?: number });
    }
    if (typeof document !== "undefined") {
      applyChatViewEnhancementDomState(document.documentElement, snapshot, { isRunning });
    }
  }, [snapshot, isRunning]);

  return snapshot;
}
