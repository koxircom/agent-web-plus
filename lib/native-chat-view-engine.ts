/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Facade for chat view metrics, model speed badges, local markdown/path links,
 * agent update probe, exclusive media playback, lifecycle handlers, and DOM classifier.
 */

import {
  clearTurnUsageBadge,
  createChatMetricsRuntime,
  formatModelDisplayName,
  formatTurnUsageText,
  insertDurationBadge,
  renderTurnUsageHTML,
  syncAllDurationBadges,
  syncAllUsageBadges,
} from "./native-chat-view/chat-metrics-runtime.ts";
import {
  buildLocalFileApiUrl,
  extractLocalPath,
  fetchSessionMarkdownImages,
  normalizeToLocalFsPath,
  onLocalPathClick,
  openFileInRightViewer,
  removeLocalPathLauncher,
  syncLocalMarkdownImages,
  syncLocalPathLauncher,
} from "./native-chat-view/local-file-links.ts";
import {
  checkPiAgentUpdate,
  createLiveStopwatchController,
  getPiAgentUpdateState,
  initSidebarObserverController,
  setupExclusiveMediaPlayback,
} from "./native-chat-view/agent-update-and-media.ts";
import {
  createDomSchedulerController,
  createSessionMetricsFetcher,
  deduplicateHistoryPageImpl,
  handleUniversalCrossPlatformFileFetchImpl,
  installSessionViewLifecycleHandlers,
  manageCodeScanGuard,
  recordSyncStepErrorImpl,
  syncSessionScrollTrackingImpl,
} from "./native-chat-view/session-lifecycle-and-fetch.ts";
import {
  createDomMutationClassifier,
  runLifecycleReconcile,
  syncCompactionCards,
} from "./native-chat-view/dom-mutation-classifier.ts";

export * from "./native-chat-view/chat-metrics-runtime.ts";
export * from "./native-chat-view/local-file-links.ts";
export * from "./native-chat-view/agent-update-and-media.ts";
export * from "./native-chat-view/session-lifecycle-and-fetch.ts";
export * from "./native-chat-view/dom-mutation-classifier.ts";

export function modelSpeedColor(tps: number): string {
  return tps >= 50 ? "#0369a1" : tps >= 30 ? "#3f6212" : tps >= 15 ? "#92400e" : "#be123c";
}

export function upsertModelSpeedBadge(msg: any, metrics: any, docArg?: any): void {
  if (!msg || typeof msg.querySelectorAll !== "function") return;
  const doc = docArg ?? (typeof document !== "undefined" ? document : null);
  const hosts = msg.querySelectorAll('[data-pi-model-speed-host]');
  if (!hosts || hosts.length === 0) return;
  for (let h = 0; h < hosts.length; h++) {
    const host = hosts[h];
    if (host.getAttribute("data-pi-native-model-speed-host") === "true") continue;
    const badges = host.querySelectorAll(".pi-enh-model-speed");
    let badge = badges[0] || null;
    for (let i = 1; i < badges.length; i++) {
      badges[i].remove();
    }
    if (!metrics || !(metrics.tps > 0)) {
      if (badge) badge.remove();
      continue;
    }
    const tps = Math.max(0, metrics.tps);
    const text = `${tps.toFixed(1)} t/s`;
    const isLive = Boolean(metrics.live);
    const title = isLive
      ? `运行中实时平均速度：${tps.toFixed(1)} t/s（当前供应商输出 Tokens ÷ 本次模型请求已用时间）`
      : `已完成单步端到端平均速度：${tps.toFixed(1)} t/s（供应商输出 Tokens ÷ 请求总耗时）`;
    const bg = modelSpeedColor(tps);
    if (!badge) {
      if (!doc) continue;
      badge = doc.createElement("span");
      badge.className = "pi-enh-model-speed";
      badge.style.padding = "1px 6px";
      badge.style.borderRadius = "4px";
      badge.style.color = "#fff";
      badge.style.fontSize = "11px";
      badge.style.fontWeight = "400";
      badge.style.display = "inline-flex";
      badge.style.alignItems = "center";
      badge.style.cursor = "default";
      host.appendChild(badge);
    }
    if (badge.textContent !== text) badge.textContent = text;
    if (badge.style.background !== bg) badge.style.background = bg;
    if (badge.getAttribute("title") !== title) badge.setAttribute("title", title);
    badge.setAttribute("data-live", isLive ? "true" : "false");
    badge.setAttribute("data-output-tokens", String(Math.round(metrics.output || 0)));
  }
}

export interface NativeChatViewEngineApi {
  recordSyncStepError: typeof recordSyncStepErrorImpl;
  syncSessionScrollTracking: typeof syncSessionScrollTrackingImpl;
  createSessionMetricsFetcher: typeof createSessionMetricsFetcher;
  manageCodeScanGuard: typeof manageCodeScanGuard;
  handleUniversalCrossPlatformFileFetch: typeof handleUniversalCrossPlatformFileFetchImpl;
  deduplicateHistoryPage: typeof deduplicateHistoryPageImpl;
  createDomSchedulerController: typeof createDomSchedulerController;
  initSidebarObserverController: typeof initSidebarObserverController;
  createLiveStopwatchController: typeof createLiveStopwatchController;
  modelSpeedColor: typeof modelSpeedColor;
  upsertModelSpeedBadge: typeof upsertModelSpeedBadge;
  insertDurationBadge: typeof insertDurationBadge;
  syncAllDurationBadges: typeof syncAllDurationBadges;
  formatModelDisplayName: typeof formatModelDisplayName;
  formatTurnUsageText: typeof formatTurnUsageText;
  renderTurnUsageHTML: typeof renderTurnUsageHTML;
  clearTurnUsageBadge: typeof clearTurnUsageBadge;
  syncAllUsageBadges: typeof syncAllUsageBadges;
  createChatMetricsRuntime: typeof createChatMetricsRuntime;
  extractLocalPath: typeof extractLocalPath;
  normalizeToLocalFsPath: typeof normalizeToLocalFsPath;
  buildLocalFileApiUrl: typeof buildLocalFileApiUrl;
  fetchSessionMarkdownImages: typeof fetchSessionMarkdownImages;
  syncLocalMarkdownImages: typeof syncLocalMarkdownImages;
  syncLocalPathLauncher: typeof syncLocalPathLauncher;
  removeLocalPathLauncher: typeof removeLocalPathLauncher;
  onLocalPathClick: typeof onLocalPathClick;
  openFileInRightViewer: typeof openFileInRightViewer;
  getPiAgentUpdateState: typeof getPiAgentUpdateState;
  checkPiAgentUpdate: typeof checkPiAgentUpdate;
  setupExclusiveMediaPlayback: typeof setupExclusiveMediaPlayback;
  installSessionViewLifecycleHandlers: typeof installSessionViewLifecycleHandlers;
  createDomMutationClassifier: typeof createDomMutationClassifier;
  syncCompactionCards: typeof syncCompactionCards;
  runLifecycleReconcile: typeof runLifecycleReconcile;
}

export function createNativeChatViewEngine(): NativeChatViewEngineApi {
  return {
    recordSyncStepError: recordSyncStepErrorImpl,
    syncSessionScrollTracking: syncSessionScrollTrackingImpl,
    createSessionMetricsFetcher,
    manageCodeScanGuard,
    handleUniversalCrossPlatformFileFetch: handleUniversalCrossPlatformFileFetchImpl,
    deduplicateHistoryPage: deduplicateHistoryPageImpl,
    createDomSchedulerController,
    initSidebarObserverController,
    createLiveStopwatchController,
    modelSpeedColor,
    upsertModelSpeedBadge,
    insertDurationBadge,
    syncAllDurationBadges,
    formatModelDisplayName,
    formatTurnUsageText,
    renderTurnUsageHTML,
    clearTurnUsageBadge,
    syncAllUsageBadges,
    createChatMetricsRuntime,
    extractLocalPath,
    normalizeToLocalFsPath,
    buildLocalFileApiUrl,
    fetchSessionMarkdownImages,
    syncLocalMarkdownImages,
    syncLocalPathLauncher,
    removeLocalPathLauncher,
    onLocalPathClick,
    openFileInRightViewer,
    getPiAgentUpdateState,
    checkPiAgentUpdate,
    setupExclusiveMediaPlayback,
    installSessionViewLifecycleHandlers,
    createDomMutationClassifier,
    syncCompactionCards,
    runLifecycleReconcile,
  };
}

export function installNativeChatViewEngine(): NativeChatViewEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as any;
  const api = win.__PI_ENH_CHAT_VIEW_ENGINE__ || createNativeChatViewEngine();
  win.__PI_ENH_CHAT_VIEW_ENGINE__ = api;
  try {
    win.dispatchEvent(new CustomEvent("pi-enh-chat-view-ready", { detail: api }));
  } catch {}
  return api;
}
