/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded native Settings UI renderers extracted from enhancement module 08.
 * Provides Usage Dashboard rendering, Archived panel body + fence controls wiring,
 * and Enhancement Modules panel rendering + filtering.
 */

export interface UsagePanelDeps {
  knownSessionsMap: Map<string, any>;
  isPluginEnabled: (id: string) => boolean;
  showToast: (message: string, icon?: unknown, durationMs?: number) => void;
}

export interface ArchivedUiDeps {
  knownSessionTitles: Map<string, string>;
  readStoredArchivedEntries: () => any[];
  escapeHtml: (text: unknown) => string;
  addManagedTimeout: (fn: () => void, ms: number) => void;
  syncArchivedTitles: () => void;
  getSettingsPanelsEngine: () => any;
  getArchivedPanelDeps?: () => any;
  getArchiveFenceCapabilities: () => WeakMap<object, any>;
  showToast: (message: string, icon?: unknown, durationMs?: number) => void;
  sessionArchiveIcon: unknown;
}

export interface ModulesPanelDeps {
  ENHANCEMENT_MODULES: any[];
  ENHANCEMENT_PLUGINS: any[];
  ENHANCEMENT_SUITE_VERSION: string;
  SUBAGENT_DISPATCH_MODULE_ID: string;
  enhancementPanelFilter: { query: string; category: string };
  getModuleState: (id: string) => any;
  isModuleEnabled: (id: string) => boolean;
  moduleStateLabel: (state: any, enabled?: boolean) => string;
  renderKernelHealthBadgeHtml: () => string;
  renderModuleSettingControl: (setting: any, disabled: boolean) => string;
  renderQuickActionsEditor: (disabled: boolean) => string;
  bindQuickActionsEditor: (panel: any) => void;
  loadQuickActionsConfig: () => Promise<void>;
  refreshQuickActionsEditorDom: (panel: any) => void;
  forceHardReloadApp: () => void;
  enqueueSubagentDispatchCommit: (enabled: boolean) => Promise<void>;
  getEnhancementModule: (id: string) => any;
  setModuleEnabled: (id: string, enabled: boolean) => void;
  setPluginEnabled: (id: string, enabled: boolean) => void;
  resetEnhancementSettings: () => void;
  copyText: (text: string, msg?: string) => void;
  showToast: (message: string, icon?: unknown, durationMs?: number) => void;
  toggleModuleFromPanel: (id: string) => void;
  isPluginSelected: (id: string) => boolean;
  isPluginEnabled: (id: string) => boolean;
  getPluginSetting: (featureId: string, key: string) => any;
  setPluginSetting: (featureId: string, key: string, value: any) => any;
  purgeExpiredArchives: () => Promise<void>;
  clearSessionCaches: () => Promise<void>;
  requestDesktopAttentionPermission: () => Promise<void>;
  syncManifestPinnedEntries: (force?: boolean) => Promise<void>;
  sessionPinIcon: unknown;
  bindSubagentModelControls: (panel: any) => void;
  syncEnhancementPanelControls: () => void;
  syncSubagentDispatchRemoteState: () => Promise<any>;
  initCrossDeviceSyncController: (card: any) => void;
  isPwaStandaloneMode: () => boolean;
}

export function formatTokenNumber(num: unknown): string {
  if (typeof num !== "number" || Number.isNaN(num) || num <= 0) return "0";
  if (num >= 1_000_000_000_000) return `${(num / 1_000_000_000_000).toFixed(2)}T`;
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return num.toLocaleString();
}

export function renderUsagePanel(panel: any, nav: any, deps: UsagePanelDeps): () => void {
  if (!panel) return () => {};

  let active = true;
  let disposed = false;
  let currentAttempt = 0;
  let running = false;
  let mountedModule: any = null;

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    active = false;
    currentAttempt += 1;
    try {
      if (mountedModule && typeof mountedModule.dispose === "function") {
        mountedModule.dispose(panel);
      }
    } catch (err) {
      console.error("[UsagePanel] 释放异常:", err);
    }
  }

  function showLoading(): void {
    panel.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "pi-enh-usage-panel-content";
    wrap.style.cssText = "padding:60px 0;text-align:center;color:var(--text-dim, #a1a1aa);";

    const spinner = document.createElement("div");
    spinner.className = "pi-enh-history-spinner";
    spinner.style.cssText = "width:24px;height:24px;border-width:2px;margin:0 auto 12px;";

    const text = document.createElement("div");
    text.textContent = "正在载入用量统计组件...";

    wrap.appendChild(spinner);
    wrap.appendChild(text);
    panel.appendChild(wrap);
  }

  function showError(errorMessage: string): void {
    panel.replaceChildren();
    const alertBox = document.createElement("div");
    alertBox.setAttribute("role", "alert");
    alertBox.className = "pi-enh-usage-panel-content pi-enh-usage-error-container";
    alertBox.style.cssText = "padding:24px 0;max-width:900px;margin:0 auto;color:var(--text);";

    const card = document.createElement("div");
    card.style.cssText = "background:var(--bg-panel);border:1px solid rgba(239,68,68,0.45);border-radius:8px;padding:20px;";

    const title = document.createElement("div");
    title.style.cssText = "color:#f87171;font-weight:600;margin-bottom:8px;";
    title.textContent = "⚠️ 用量统计组件加载或渲染失败";

    const msg = document.createElement("div");
    msg.style.cssText = "color:var(--text-muted);font-size:12px;font-family:monospace;margin-bottom:12px;white-space:pre-wrap;word-break:break-all;";
    msg.textContent = errorMessage || "发生未知错误";

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "pi-enh-btn-sm";
    retryBtn.style.cssText = "background:var(--bg-hover);color:var(--text);border:1px solid var(--border);border-radius:4px;padding:6px 16px;cursor:pointer;";
    retryBtn.textContent = "重试";
    retryBtn.addEventListener("click", () => {
      if (!active || disposed) return;
      runAttempt();
    }, { once: true });

    card.appendChild(title);
    card.appendChild(msg);
    card.appendChild(retryBtn);
    alertBox.appendChild(card);
    panel.appendChild(alertBox);
  }

  function runAttempt(): void {
    if (!active || disposed) return;
    if (running) return;
    running = true;

    const attemptId = ++currentAttempt;
    showLoading();

    Promise.resolve()
      .then(() => {
        const win = typeof window !== "undefined" ? (window as any) : null;
        if (win?.PiUsagePanel && typeof win.PiUsagePanel.render === "function") {
          return win.PiUsagePanel;
        }
        if (typeof win?.__PI_ENH_LOAD_OPTIONAL__ === "function") {
          return win.__PI_ENH_LOAD_OPTIONAL__("usage-panel");
        }
        throw new Error("用量统计加载器不可用 (__PI_ENH_LOAD_OPTIONAL__ 未定义)");
      })
      .then((loadedModule: any) => {
        if (!active || disposed || attemptId !== currentAttempt) return;

        const win = typeof window !== "undefined" ? (window as any) : null;
        const usagePanel = win?.PiUsagePanel || loadedModule?.PiUsagePanel || loadedModule;
        if (!usagePanel || typeof usagePanel.render !== "function") {
          throw new Error("用量统计组件未导出有效的 render 方法");
        }

        panel.replaceChildren();
        const options = {
          enabled: () => {
            if (typeof deps.isPluginEnabled === "function") return deps.isPluginEnabled("usage-cost-dashboard");
            if (typeof win?.isPluginEnabled === "function") return win.isPluginEnabled("usage-cost-dashboard");
            return true;
          },
          openSession: (sid: string) => {
            if (!deps.knownSessionsMap.has(sid)) {
              deps.showToast("该会话属于其他实例或已删除；用量仍保留", null, 3500);
              return;
            }
            if (sid) {
              const closeBtn = panel.closest(".settings-dialog-backdrop, [role='dialog']")?.querySelector(".settings-dialog-close, button.config-close-button");
              if (closeBtn) closeBtn.click();
              const targetItem = document.querySelector(`[data-pi-enh-session-id="${sid}"], [data-session-id="${sid}"], a[href*="session=${sid}"]`);
              if (targetItem) {
                targetItem.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
              } else {
                try {
                  window.location.href = `/?session=${encodeURIComponent(sid)}`;
                } catch {}
              }
            }
          },
        };

        mountedModule = usagePanel;
        usagePanel.render(panel, nav, options);
      })
      .catch((err: any) => {
        if (!active || disposed || attemptId !== currentAttempt) return;
        if (mountedModule) {
          try { mountedModule.dispose?.(panel); } catch {}
          mountedModule = null;
        }
        const errMsg = err && err.message ? String(err.message) : String(err || "用量组件加载或渲染失败");
        showError(errMsg);
      })
      .finally(() => {
        running = false;
      });
  }

  runAttempt();
  return cleanup;
}

export function openUsageDashboard(triggerShortcutNavigation: (id: string) => void): void {
  triggerShortcutNavigation("usage");
}

export function toggleUsageDashboard(triggerShortcutNavigation: (id: string) => void): void {
  const existingNav = document.querySelector(".settings-section-tabs");
  const usageTab = existingNav?.querySelector?.("[data-pi-enh-tab='usage']");
  if (usageTab && usageTab.getAttribute("aria-current") === "page") {
    const closeBtn = document.querySelector(".settings-dialog-close, button.config-close-button") as HTMLElement | null;
    if (closeBtn) closeBtn.click();
  } else {
    triggerShortcutNavigation("usage");
  }
}

export function renderArchivedPanel(panel: any, nav: any, deps: ArchivedUiDeps): void {
  if (!panel) return;
  if (!panel.classList.contains("pi-enh-archived-panel")) panel.classList.add("pi-enh-archived-panel");
  const win = (typeof window !== "undefined" ? window : {}) as any;
  const allEntries = deps.readStoredArchivedEntries();
  const archiveStore = typeof win.__PI_ENH_GET_ARCHIVE_STATE_STATUS__ === "function"
    ? win.__PI_ENH_GET_ARCHIVE_STATE_STATUS__()
    : { ready: false, available: false, blocked: true, reason: "归档状态存储不可用", operations: [] };
  const archiveSync = win.__PI_ENH_ARCHIVE_SYNC_STATUS__ || {};
  const pendingArchiveOps = Array.isArray(archiveStore.operations) ? archiveStore.operations : [];
  const archiveNeedsReview = !archiveStore.available || archiveStore.blocked || pendingArchiveOps.length > 0
    || ["conflict", "unverified", "pending", "pending-verified"].includes(archiveSync.status);
  const pendingSummary = pendingArchiveOps.slice(0, 5).map((operation: any) => {
    const action = operation.action === "archive" ? "归档" : "还原";
    const outcome = operation.outcome === "not-submitted" ? "尚未发送"
      : operation.outcome === "observed-match" ? "远端状态相同，归因未知"
      : operation.outcome === "verified" ? "已读回确认"
      : "结果未知";
    const title = operation.entry?.name || operation.sessionId || operation.id;
    return `${action}「${deps.escapeHtml(String(title || "").slice(0, 72))}」：${outcome}`;
  }).join("；");
  const remoteConflictEntries = Array.isArray(win.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__)
    ? win.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__
    : [];
  const statusHint = ({ conflict: "归档状态存在冲突", unverified: "服务端状态尚未核实", pending: "等待同步确认", "pending-verified": "已发往服务端，等待确认" } as Record<string, string>)[archiveSync.status] || "服务端状态尚未核实";
  const archiveReviewMarkup = archiveNeedsReview ? `
      <section role="status" aria-live="polite" data-archive-review-state
        style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:10px 12px; border:1px solid var(--border); border-radius:8px; background:color-mix(in srgb, var(--accent) 8%, transparent);">
        <div style="flex:1 1 280px; font-size:12px; color:var(--text); line-height:1.5;">
          <strong>${!archiveStore.available ? "归档状态存储不可用" : archiveStore.blocked ? "旧归档数据或旧标签状态待核对" : archiveSync.status === "conflict" ? "归档状态存在冲突" : "归档/还原尚未确认"}</strong>
          ${pendingArchiveOps.length
            ? `<div>${pendingArchiveOps.length} 条本地操作意图仍保留；${pendingSummary}${pendingArchiveOps.length > 5 ? "；…" : ""}</div>`
            : `<div>${deps.escapeHtml(String(archiveStore.reason || statusHint))}</div>`}
          ${remoteConflictEntries.length ? `<div>保留的服务端快照包含 ${remoteConflictEntries.length} 条；本地快照仍单独保留。</div>` : ""}
          <div>只读核对不会重新发送或清除待确认操作。</div>
        </div>
        ${pendingArchiveOps.length ? `<button type="button" class="pi-enh-btn-sm" data-action="check-pending-archive">只读核对服务端</button>` : ""}
        <span data-archive-fence-controls></span>
        ${!pendingArchiveOps.length && archiveStore.available && !archiveStore.blocked ? `<button type="button" class="pi-enh-btn-sm" data-action="check-archive-snapshots">只读比较快照</button>` : ""}
        ${!archiveStore.available ? `<button type="button" class="pi-enh-btn-sm" data-action="refresh-archive-store">重新读取本地状态</button>` : ""}
      </section>
    ` : "";
  const needsTitleSync = allEntries.some((e: any) => !e.name || e.name === e.id || !deps.knownSessionTitles.has(e.id));
  if (needsTitleSync) {
    deps.addManagedTimeout(deps.syncArchivedTitles, 0);
  }
  const engine = deps.getSettingsPanelsEngine();
  if (engine && typeof engine.renderArchivedPanelBody === "function") {
    const bodyDeps = typeof deps.getArchivedPanelDeps === "function" ? deps.getArchivedPanelDeps() : deps;
    engine.renderArchivedPanelBody(panel, nav, { allEntries, archiveReviewMarkup }, bodyDeps);
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    panel.innerHTML = `<div class="settings-general-container" style="display:flex;flex-direction:column;gap:10px;min-height:100%;">${archiveReviewMarkup}<div style="padding:24px;color:var(--text-muted);font-size:13px;">正在加载已归档面板…</div></div>`;
    window.addEventListener("pi-enh-settings-panels-ready", () => {
      if (panel.isConnected) renderArchivedPanel(panel, nav, deps);
    }, { once: true });
  }
  const archiveFenceCapabilities = deps.getArchiveFenceCapabilities();
  const fenceControls = panel.querySelector("[data-archive-fence-controls]");
  if (fenceControls && archiveStore.available && !archiveStore.blocked && typeof win.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__ === "function") {
    let cache = archiveFenceCapabilities.get(panel);
    if (!cache || cache.generation !== archiveStore.generation) {
      cache = { generation: archiveStore.generation, entries: new Map() };
      archiveFenceCapabilities.set(panel, cache);
    }
    for (const operation of pendingArchiveOps) {
      if (operation.legacy || operation.action !== "archive" || operation.outcome !== "unknown" || !(operation.entry?.archivedAt > 0)) continue;
      const key = JSON.stringify([operation.sessionId, operation.operationId, operation.entry.archivedAt]);
      if (!cache.entries.has(key)) {
        cache.entries.set(key, "pending");
        const currentCache = cache;
        void win.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__(operation.sessionId, operation.entry.archivedAt).then((available: unknown) => {
          if (archiveFenceCapabilities.get(panel) !== currentCache) return;
          currentCache.entries.set(key, available === true ? "available" : "unavailable");
          const current = win.__PI_ENH_GET_ARCHIVE_STATE_STATUS__?.();
          const item = current?.operations?.find((candidate: any) => candidate.sessionId === operation.sessionId && candidate.operationId === operation.operationId);
          if (available === true && panel.isConnected && panel.classList.contains("pi-enh-archived-panel") && panel.style.display !== "none"
            && current?.available && !current.blocked && current.generation === currentCache.generation
            && item && !item.legacy && item.action === "archive" && item.outcome === "unknown" && item.entry?.archivedAt === operation.entry.archivedAt) {
            renderArchivedPanel(panel, nav, deps);
          }
        }).catch(() => {
          if (archiveFenceCapabilities.get(panel) === currentCache) currentCache.entries.set(key, "unavailable");
        });
      }
      if (cache.entries.get(key) === "available") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pi-enh-btn-sm";
        button.dataset.action = "fence-pending-archive";
        button.textContent = `解除「${String(operation.entry?.name || operation.sessionId).slice(0, 48)}」的待确认归档`;
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            const result = await win.__PI_ENH_FENCE_PENDING_ARCHIVE_INTENT__?.(operation.sessionId, operation.operationId);
            if (!result?.ok) throw new Error(result?.error || "无法解除归档意图");
            deps.showToast("已解除本条意图；服务端当前未归档", deps.sessionArchiveIcon, 6500);
          } catch (error: any) {
            deps.showToast(error?.message || "归档意图仍保留", deps.sessionArchiveIcon, 6500);
          } finally {
            renderArchivedPanel(panel, nav, deps);
          }
        });
        fenceControls.appendChild(button);
      }
    }
  } else {
    archiveFenceCapabilities.delete(panel);
  }
  panel.querySelector('[data-action="check-archive-snapshots"]')?.addEventListener("click", async (event: any) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await win.__PI_ENH_SYNC_MANIFEST_ARCHIVED__?.(true);
    } catch (error: any) {
      deps.showToast(error?.message || "快照比较失败；本地状态仍保留", deps.sessionArchiveIcon, 6500);
    } finally {
      renderArchivedPanel(panel, nav, deps);
    }
  });
  panel.querySelector('[data-action="refresh-archive-store"]')?.addEventListener("click", async () => {
    try {
      const refreshed = await win.__PI_ENH_REFRESH_ARCHIVE_STATE__?.();
      if (!refreshed) throw new Error("仍无法读取归档状态；操作继续禁用");
    } catch (error: any) {
      deps.showToast(error?.message || "归档状态读取失败", deps.sessionArchiveIcon, 6500);
    } finally {
      renderArchivedPanel(panel, nav, deps);
    }
  });
}

export function renderFeatureToggle(plugin: any, disabled: boolean, isPluginSelected: (id: string) => boolean): string {
  const enabled = isPluginSelected(plugin.id);
  return `
      <div class="pi-enh-module-feature" data-plugin-row="${plugin.id}">
        <div class="pi-enh-module-feature-copy">
          <span class="pi-enh-module-feature-name">${plugin.name}</span>
          <span class="pi-enh-module-feature-desc">${plugin.desc}</span>
          ${plugin.id === "session-attention-sound" ? `<button type="button" class="pi-enh-btn-sm" data-attention-sound-preview ${disabled ? "disabled" : ""}>试听审批提示音</button>` : ""}
        </div>
        <button type="button" role="switch" aria-checked="${enabled ? "true" : "false"}" aria-label="${plugin.name}" title="${enabled ? "点击禁用" : "点击启用"}" class="config-switch" data-plugin-toggle="${plugin.id}" ${disabled ? "disabled" : ""}>
          <span class="config-switch-knob" aria-hidden="true"></span>
        </button>
      </div>`;
}

export function applyEnhancementPanelFilter(
  panel: any,
  deps: Pick<ModulesPanelDeps, "ENHANCEMENT_MODULES" | "ENHANCEMENT_PLUGINS" | "enhancementPanelFilter" | "getEnhancementModule">,
): void {
  const query = deps.enhancementPanelFilter.query.trim().toLocaleLowerCase();
  let visibleCount = 0;

  for (const row of panel.querySelectorAll("[data-module-row]")) {
    const mod = deps.getEnhancementModule(row.getAttribute("data-module-row"));
    const featureText = mod?.features.map((featureId: string) => {
      const plugin = deps.ENHANCEMENT_PLUGINS.find((item) => item.id === featureId);
      return plugin ? `${plugin.name} ${plugin.desc}` : "";
    }).join(" ") || "";
    const matchesCategory = deps.enhancementPanelFilter.category === "all" || mod?.category === deps.enhancementPanelFilter.category;
    const searchable = mod ? `${mod.name} ${mod.desc} ${mod.category} ${featureText}`.toLocaleLowerCase() : "";
    const visible = Boolean(matchesCategory && (!query || searchable.includes(query)));
    row.hidden = !visible;
    if (visible) visibleCount += 1;
  }

  for (const button of panel.querySelectorAll("[data-plugin-category]")) {
    const active = button.getAttribute("data-plugin-category") === deps.enhancementPanelFilter.category;
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }

  const resultCount = panel.querySelector("[data-plugin-count]");
  if (resultCount) {
    const filtering = Boolean(query || deps.enhancementPanelFilter.category !== "all");
    resultCount.textContent = filtering ? `显示 ${visibleCount} / ${deps.ENHANCEMENT_MODULES.length} 个模块` : `共 ${deps.ENHANCEMENT_MODULES.length} 个模块`;
  }
  const emptyState = panel.querySelector("[data-plugin-empty]");
  if (emptyState) emptyState.hidden = visibleCount !== 0;
}

export function renderEnhancementModulesPanel(panel: any, _nav: any, deps: ModulesPanelDeps): void {
  const {
    ENHANCEMENT_MODULES,
    ENHANCEMENT_PLUGINS,
    ENHANCEMENT_SUITE_VERSION,
    SUBAGENT_DISPATCH_MODULE_ID,
    enhancementPanelFilter,
    getModuleState,
    isModuleEnabled,
    moduleStateLabel,
    renderKernelHealthBadgeHtml,
    renderModuleSettingControl,
    renderQuickActionsEditor,
    bindQuickActionsEditor,
    loadQuickActionsConfig,
    refreshQuickActionsEditorDom,
    forceHardReloadApp,
    enqueueSubagentDispatchCommit,
    getEnhancementModule,
    setModuleEnabled,
    setPluginEnabled,
    resetEnhancementSettings,
    copyText,
    showToast,
    toggleModuleFromPanel,
    isPluginSelected,
    isPluginEnabled,
    getPluginSetting,
    setPluginSetting,
    purgeExpiredArchives,
    clearSessionCaches,
    requestDesktopAttentionPermission,
    syncManifestPinnedEntries,
    sessionPinIcon,
    bindSubagentModelControls,
    syncEnhancementPanelControls,
    syncSubagentDispatchRemoteState,
    initCrossDeviceSyncController,
    isPwaStandaloneMode,
  } = deps;
  const win = (typeof window !== "undefined" ? window : {}) as any;
  const enabledCount = ENHANCEMENT_MODULES.filter((module) => getModuleState(module.id).active > 0).length;
  const categories = [...new Set(ENHANCEMENT_MODULES.map((module) => module.category))];
  panel.innerHTML = `
      <div class="settings-general-container pi-enh-plugins-shell">
        <section class="pi-enh-plugins-toolbar" aria-label="增强模块管理工具栏">
          <div class="pi-enh-plugins-heading-row">
            <div class="pi-enh-plugins-title-wrap">
              <h2 class="settings-general-title pi-enh-plugins-title">
                <span>网页增强模块</span>
                <span class="pi-enh-module-version">独立版 v${ENHANCEMENT_SUITE_VERSION}</span>
                <span class="pi-enh-plugins-enabled-count" data-enabled-count>${enabledCount} / ${ENHANCEMENT_MODULES.length} 个模块已启用</span>
              </h2>
            </div>
            <div class="pi-enh-plugins-actions" aria-label="批量操作">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-action="hot-reload" title="无感重新加载最新前端补丁，无需刷新或重启后台">↻ 重新热载</button>
              <button type="button" class="pi-enh-btn-sm" data-action="force-hard-reload" title="穿透 HTTP 强缓存更新前端静态资源并强制刷新">⚡ 强制刷新</button>
              <button type="button" class="pi-enh-btn-sm" data-action="enable-all" title="恢复各模块，保留原有子功能选择">全部恢复</button>
              <button type="button" class="pi-enh-btn-sm" data-action="disable-all">全部关闭</button>
              <button type="button" class="pi-enh-btn-sm" data-action="reset-defaults">恢复默认</button>
            </div>
          </div>
          <p class="pi-enh-plugins-description">
            <span>总开关：开启 / 部分开启 / 关闭。关闭保留子项选择，再次开启恢复；参数即时生效。</span>
            ${renderKernelHealthBadgeHtml()}
          </p>
          <div class="pi-enh-plugins-filter-row" role="search">
            <label class="pi-enh-plugin-search-wrap">
              <svg class="pi-enh-plugin-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>
              <input class="pi-enh-plugin-search" type="search" data-plugin-search aria-label="搜索增强模块" placeholder="搜索模块或子功能…" autocomplete="off">
            </label>
            <div class="pi-enh-category-filters" role="group" aria-label="按类别筛选">
              <button type="button" class="pi-enh-category-btn" data-plugin-category="all" aria-pressed="${enhancementPanelFilter.category === "all" ? "true" : "false"}">全部</button>
              ${categories.map((category) => `<button type="button" class="pi-enh-category-btn" data-plugin-category="${category}" aria-pressed="${enhancementPanelFilter.category === category ? "true" : "false"}">${category}</button>`).join("")}
            </div>
            <span class="pi-enh-plugin-result-count" data-plugin-count aria-live="polite">共 ${ENHANCEMENT_MODULES.length} 个模块</span>
          </div>
        </section>

        <div class="pi-enh-quick-preferences-card">
          <div class="pi-enh-quick-prefs-header">
            <div class="pi-enh-quick-prefs-title-wrap">
              <span class="pi-enh-quick-prefs-title">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon pi-enh-quick-prefs-badge-icon" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>常用核心偏好设置
              </span>
            </div>
            <span class="pi-enh-quick-prefs-badge">即时调整 · 秒级生效</span>
          </div>

          <div class="pi-enh-quick-prefs-grid">
            <div class="pi-enh-quick-prefs-item">
              <span class="pi-enh-quick-prefs-item-title"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>输入框默认自适应行数</span>
              <div class="pi-enh-quick-prefs-control-row">
                <input type="range" class="pi-enh-quick-prefs-range" data-plugin-setting-range="codex-composer-layout:maxRows" min="2" max="16" step="1" value="${getPluginSetting("codex-composer-layout", "maxRows") || 4}" aria-label="输入框自适应最大行数滑块">
                <input type="number" inputmode="numeric" class="pi-enh-quick-prefs-number" data-plugin-setting="codex-composer-layout:maxRows" aria-label="输入框自适应最大行数" min="2" max="16" step="1" value="${getPluginSetting("codex-composer-layout", "maxRows") || 4}">
                <span class="pi-enh-quick-prefs-unit">行</span>
              </div>
              <span class="pi-enh-quick-prefs-desc">默认 4 行（之前为 8 行），超出此行数后自动出现内部滚动条。</span>
            </div>

            <div class="pi-enh-quick-prefs-item">
              <span class="pi-enh-quick-prefs-item-title"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>手机端滑动手势触发距离</span>
              <div class="pi-enh-quick-prefs-control-row">
                <input type="range" class="pi-enh-quick-prefs-range" data-plugin-setting-range="mobile-swipe-drawer:swipeDistance" min="10" max="120" step="5" value="${getPluginSetting("mobile-swipe-drawer", "swipeDistance") || 30}" aria-label="手机滑动手势灵敏度滑块">
                <input type="number" inputmode="numeric" class="pi-enh-quick-prefs-number" data-plugin-setting="mobile-swipe-drawer:swipeDistance" aria-label="手机滑动手势灵敏度" min="10" max="120" step="5" value="${getPluginSetting("mobile-swipe-drawer", "swipeDistance") || 30}">
                <span class="pi-enh-quick-prefs-unit">px</span>
              </div>
              <span class="pi-enh-quick-prefs-desc">独立排他手势，横滑达设定距离平滑关闭。</span>
            </div>
          </div>
        </div>

        <div class="pi-enh-sync-card" data-pi-enh-sync-card>
          <div class="pi-enh-sync-header">
            <div class="pi-enh-sync-title-wrap">
              <span class="pi-enh-sync-title"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>跨端自动同步 (群晖 30141 开发源 ➔ 30142 同事端 &amp; Windows &amp; Mac 本地)</span>
              <span class="pi-enh-sync-status-badge" data-sync-badge data-state="LOADING">正在检测各端对齐状态…</span>
            </div>
            <div class="pi-enh-sync-actions">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-sync-action="sync" title="立即将 30141 最新增强插件同步并热生效至各目标端">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>立即同步至各端
              </button>
              <button type="button" class="pi-enh-btn-sm" data-sync-action="rollback" title="一键回滚目标端至最近一次历史快照">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>回滚快照
              </button>
              <button type="button" class="pi-enh-btn-sm" data-sync-action="refresh" title="重新获取 30141、30142、Windows 与 Mac 的版本及对齐状态">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M23 4v6h-6M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>刷新
              </button>
            </div>
          </div>
          <div class="pi-enh-sync-body" data-sync-body>
            <div class="pi-enh-sync-node pi-enh-sync-node-source" data-sync-node="source">
              <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"></rect><rect x="2" y="14" width="20" height="8" rx="2" ry="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>群晖 30141 (日常开发源)</span>
              <span class="pi-enh-sync-node-detail" data-sync-source-detail>检测中…</span>
            </div>
            <div class="pi-enh-sync-arrow" data-sync-arrow>➔</div>
            <div class="pi-enh-sync-targets-col">
              <div class="pi-enh-sync-node" data-sync-node="target-colleague">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 30142 同事端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>群晖 30142 (同事使用端)</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="colleague" aria-label="开启/暂停 30142 同事端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-target-detail>检测中…</span>
              </div>
              <div class="pi-enh-sync-node" data-sync-node="target-windows">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 Windows 本地端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>Windows 本地端</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="windows" aria-label="开启/暂停 Windows 本地端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-windows-detail>检测中…</span>
              </div>
              <div class="pi-enh-sync-node" data-sync-node="target-mac">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 MacBook 本地端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>MacBook 本地端</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="mac" aria-label="开启/暂停 MacBook 本地端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-mac-detail>检测中…</span>
              </div>
            </div>
          </div>
        </div>

        <div class="pi-enh-pwa-card" data-pi-enh-pwa-card>
          <div class="pi-enh-pwa-header">
            <div class="pi-enh-pwa-title-wrap">
              <span class="pi-enh-pwa-title"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>移动端与 PWA 独立应用模式</span>
              <span class="pi-enh-pwa-badge" data-pwa-status-badge data-standalone="${isPwaStandaloneMode() ? "true" : "false"}">${isPwaStandaloneMode() ? "● 原生 PWA 独立运行中" : "○ 浏览器标签页模式"}</span>
            </div>
            <div class="pi-enh-pwa-actions">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-pwa-action="copy-flag-origin" title="一键复制局域网安全源地址用于 Chrome Flags 信任">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>复制局域网安全源地址
              </button>
            </div>
          </div>
          <div class="pi-enh-pwa-body">
            <p class="pi-enh-pwa-desc">
              ${isPwaStandaloneMode()
                ? "当前已处于原生 PWA 独立窗口运行状态，已自动激活全面屏防误触安全区域与系统返回键防误退保护。"
                : "在手机端 Chrome 打开时，如需像原生 App 一样全屏无地址栏运行：在手机 Chrome 访问 <code>chrome://flags/#unsafely-treat-insecure-origin-as-secure</code>，将当前地址填入并启用，即可在右上角菜单一键【安装应用】。"}
            </p>
          </div>
        </div>

        <div class="pi-enh-plugins-list pi-enh-modules-list">
          ${ENHANCEMENT_MODULES.map((module) => {
            const enabled = isModuleEnabled(module.id);
            const disabled = !enabled;
            const state = getModuleState(module.id);
            const features = module.features.map((featureId: string) => ENHANCEMENT_PLUGINS.find((plugin) => plugin.id === featureId)).filter((p: any) => p && !p.builtin);
            const isSubagent = module.id === SUBAGENT_DISPATCH_MODULE_ID;
            const ariaChecked = isSubagent ? String(enabled) : (state.state === "partial" ? "mixed" : String(state.state === "on"));
            const dataState = isSubagent ? (enabled ? "on" : "off") : state.state;
            const statusText = isSubagent ? moduleStateLabel(state, enabled) : moduleStateLabel(state);
            return `<article class="pi-enh-plugin-item pi-enh-module-item" data-module-row="${module.id}" data-plugin-category-name="${module.category}" data-enabled="${enabled ? "true" : "false"}">
              <div class="pi-enh-module-header">
                <div class="pi-enh-plugin-copy">
                  <div class="pi-enh-plugin-name-row">
                    <span class="pi-enh-plugin-name">${module.name}</span>
                    <span class="pi-enh-plugin-category">${module.category}</span>
                    <span class="pi-enh-module-version">v${module.version}</span>
                  </div>
                  <div class="pi-enh-plugin-desc">${module.desc}</div>
                </div>
                <div class="pi-enh-module-master">
                  <span class="pi-enh-module-status" id="pi-enh-status-${module.id}" data-module-status data-state="${dataState}" aria-live="polite">${statusText}</span>
                  <button type="button" role="checkbox" aria-checked="${ariaChecked}" aria-label="${module.name}总开关" aria-describedby="pi-enh-status-${module.id}" class="config-switch pi-enh-module-toggle" data-state="${dataState}" data-module-toggle="${module.id}">
                    <span class="config-switch-knob" aria-hidden="true"></span>
                  </button>
                </div>
              </div>
                <details class="pi-enh-module-settings" data-module-settings="${module.id}" ${disabled ? "data-module-disabled=true" : ""}>
                  <summary data-module-expand="${module.id}">配置 ${features.length} 项子功能${(module.settings || []).length ? ` · ${(module.settings || []).length} 项参数` : ""}</summary>
                  <div class="pi-enh-module-settings-body" ${disabled ? "aria-disabled=true" : ""}>
                    ${(module.settings || []).length ? `<div class="pi-enh-plugin-number-settings pi-enh-module-parameters">${(module.settings || []).map((setting: any) => renderModuleSettingControl(setting, disabled || (setting.featureId && !isPluginEnabled(setting.featureId)))).join("")}</div>` : ""}
                    <div class="pi-enh-module-features">${features.map((plugin: any) => renderFeatureToggle(plugin, disabled, isPluginSelected)).join("")}</div>
                    ${module.id === "composer-workflow" ? renderQuickActionsEditor(disabled || !isPluginEnabled("quick-action-buttons")) : ""}
                  </div>
                </details>
            </article>`;
          }).join("")}
        </div>
        <div class="pi-enh-plugin-empty" data-plugin-empty role="status" hidden>没有匹配的模块，请调整搜索词或分类。</div>
      </div>`;

  bindQuickActionsEditor(panel);
  if (!win.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void loadQuickActionsConfig().then(() => refreshQuickActionsEditorDom(panel));

  const searchInput = panel.querySelector("[data-plugin-search]");
  if (searchInput) {
    searchInput.value = enhancementPanelFilter.query;
    searchInput.addEventListener("input", () => {
      enhancementPanelFilter.query = searchInput.value || "";
      applyEnhancementPanelFilter(panel, deps);
    });
  }
  for (const categoryButton of panel.querySelectorAll("[data-plugin-category]")) {
    categoryButton.addEventListener("click", () => {
      enhancementPanelFilter.category = categoryButton.getAttribute("data-plugin-category") || "all";
      applyEnhancementPanelFilter(panel, deps);
    });
  }
  panel.querySelector('[data-action="hot-reload"]')?.addEventListener("click", () => {
    if (typeof win.__PI_ENH_RELOAD__ === "function") {
      if (typeof win.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
        try { win.__PI_WEB_ENHANCEMENTS_CLEANUP__(); } catch {}
      }
      win.__PI_ENH_PENDING_TOAST__ = { message: "已成功热载最新补丁，会话零中断" };
      win.__PI_ENH_RELOAD__();
    } else {
      showToast("已处于最新热载状态");
    }
  });
  panel.querySelector('[data-action="force-hard-reload"]')?.addEventListener("click", forceHardReloadApp);
  let isSubagentDispatchBusy = false;
  function setSubagentDispatchBusyState(busy: boolean): void {
    isSubagentDispatchBusy = busy;
    const masterToggle = panel.querySelector(`[data-module-toggle="${SUBAGENT_DISPATCH_MODULE_ID}"]`);
    if (masterToggle) {
      masterToggle.disabled = busy;
      if (busy) masterToggle.setAttribute("aria-busy", "true");
      else masterToggle.removeAttribute("aria-busy");
    }
    const batchBtns = panel.querySelectorAll('[data-action="enable-all"], [data-action="disable-all"], [data-action="reset-defaults"]');
    for (const btn of batchBtns) {
      btn.disabled = busy;
    }
  }

  panel.querySelector('[data-action="enable-all"]')?.addEventListener("click", async () => {
    if (isSubagentDispatchBusy) return;
    setSubagentDispatchBusyState(true);
    const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
    try {
      await enqueueSubagentDispatchCommit(true);
      for (const mod of ENHANCEMENT_MODULES) {
        if (mod.id !== SUBAGENT_DISPATCH_MODULE_ID) setModuleEnabled(mod.id, true);
      }
      const mod = getEnhancementModule(SUBAGENT_DISPATCH_MODULE_ID);
      const st = getModuleState(SUBAGENT_DISPATCH_MODULE_ID);
      if (st && st.selected === 0 && mod) {
        for (const fId of mod.features) {
          const plugin = ENHANCEMENT_PLUGINS.find((p) => p.id === fId);
          if (plugin?.defaultEnabled) setPluginEnabled(fId, true);
        }
      }
      showToast("已恢复全部模块；保留原有子功能选择");
    } catch (err: any) {
      setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
      showToast(`恢复全部模块时同步子 Agent 调度失败: ${err?.message || "请求异常"}`, null, 5000);
    } finally {
      setSubagentDispatchBusyState(false);
      syncEnhancementPanelControls();
    }
  });

  panel.querySelector('[data-action="disable-all"]')?.addEventListener("click", async () => {
    if (isSubagentDispatchBusy) return;
    setSubagentDispatchBusyState(true);
    const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
    try {
      await enqueueSubagentDispatchCommit(false);
      for (const mod of ENHANCEMENT_MODULES) {
        if (mod.id !== SUBAGENT_DISPATCH_MODULE_ID) setModuleEnabled(mod.id, false);
      }
      showToast("已关闭所有增强模块；子功能偏好已保留");
    } catch (err: any) {
      setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
      showToast(`关闭全部模块时同步子 Agent 调度失败: ${err?.message || "请求异常"}`, null, 5000);
    } finally {
      setSubagentDispatchBusyState(false);
      syncEnhancementPanelControls();
    }
  });

  panel.querySelector('[data-action="reset-defaults"]')?.addEventListener("click", async () => {
    if (isSubagentDispatchBusy) return;
    setSubagentDispatchBusyState(true);
    const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
    try {
      await enqueueSubagentDispatchCommit(true);
      resetEnhancementSettings();
      showToast("已恢复默认增强设置");
    } catch (err: any) {
      setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
      showToast(`恢复默认设置时同步子 Agent 调度失败: ${err?.message || "请求异常"}`, null, 5000);
    } finally {
      setSubagentDispatchBusyState(false);
      syncEnhancementPanelControls();
    }
  });

  panel.querySelector('[data-pwa-action="copy-flag-origin"]')?.addEventListener("click", () => {
    const origin = (typeof window !== "undefined" && window.location ? window.location.origin : "http://127.0.0.1:30141");
    copyText(origin, `已复制局域网安全源地址: ${origin}`);
    showToast("已复制地址！在手机 Chrome 访问 chrome://flags/#unsafely-treat-insecure-origin-as-secure 粘贴并启用即可一键安装 PWA", null, 6000);
  });

  for (const toggle of panel.querySelectorAll("[data-module-toggle]")) {
    toggle.addEventListener("click", async () => {
      const id = toggle.getAttribute("data-module-toggle");
      if (id === SUBAGENT_DISPATCH_MODULE_ID) {
        if (isSubagentDispatchBusy) return;
        const nextEnabled = !isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
        setSubagentDispatchBusyState(true);
        try {
          await enqueueSubagentDispatchCommit(nextEnabled);
          const mod = getEnhancementModule(SUBAGENT_DISPATCH_MODULE_ID);
          const st = getModuleState(SUBAGENT_DISPATCH_MODULE_ID);
          if (nextEnabled && st && st.selected === 0 && mod) {
            for (const fId of mod.features) {
              const plugin = ENHANCEMENT_PLUGINS.find((p) => p.id === fId);
              if (plugin?.defaultEnabled) setPluginEnabled(fId, true);
            }
          }
          showToast(`子 Agent 调度已${nextEnabled ? "开启" : "关闭"}`);
        } catch (err: any) {
          showToast(`保存子 Agent 调度服务端总开关失败: ${err?.message || "请求异常"}`, null, 5000);
        } finally {
          setSubagentDispatchBusyState(false);
          syncEnhancementPanelControls();
        }
        return;
      }
      toggleModuleFromPanel(id);
    });
  }
  for (const toggle of panel.querySelectorAll("[data-plugin-toggle]")) {
    toggle.addEventListener("click", () => {
      const id = toggle.getAttribute("data-plugin-toggle");
      if (!toggle.disabled) setPluginEnabled(id, !isPluginSelected(id));
    });
  }
  for (const range of panel.querySelectorAll("[data-plugin-setting-range]")) {
    const identity = range.getAttribute("data-plugin-setting-range");
    const [featureId, key] = identity.split(":");
    const counterpartInput = panel.querySelector(`input[data-plugin-setting="${identity}"]`);
    range.addEventListener("input", () => {
      if (counterpartInput) counterpartInput.value = range.value;
    });
    range.addEventListener("change", () => {
      const val = setPluginSetting(featureId, key, range.value);
      range.value = String(val);
      if (counterpartInput) counterpartInput.value = String(val);
      if (key === "maxRows") {
        try {
          localStorage.setItem("pi-enh-composer-max-rows", String(val));
          window.dispatchEvent(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: val } }));
        } catch {}
      }
      showToast(`已设置 ${range.getAttribute("aria-label")?.replace("滑块", "") || "参数"}: ${val}`);
    });
  }
  for (const input of panel.querySelectorAll("[data-plugin-setting]")) {
    input.addEventListener("change", () => {
      const identity = String(input.getAttribute("data-plugin-setting") || "");
      const [featureId, key] = identity.split(":");
      const value = setPluginSetting(featureId, key, input.value);
      input.value = String(value);
      const counterpartRange = panel.querySelector(`[data-plugin-setting-range="${identity}"]`);
      if (counterpartRange) counterpartRange.value = String(value);
      if (key === "maxRows") {
        try {
          localStorage.setItem("pi-enh-composer-max-rows", String(value));
          window.dispatchEvent(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: value } }));
        } catch {}
      }
      if (featureId === "session-pin-archive" && isPluginEnabled(featureId)) void purgeExpiredArchives();
      showToast(`已更新 ${input.getAttribute("aria-label") || "参数"}: ${value}`);
    });
  }
  for (const action of panel.querySelectorAll("[data-plugin-action]")) {
    action.addEventListener("click", async () => {
      const type = action.getAttribute("data-plugin-action");
      if (type === "clear-session-cache") {
        await clearSessionCaches();
        showToast("已清空会话缓存");
      } else if (type === "download-crash-diagnostics") {
        win.__PI_ENH_CRASH_DIAGNOSTICS__?.download();
      } else if (type === "request-desktop-notification") {
        await requestDesktopAttentionPermission();
      } else if (type === "sync-pinned-manifest") {
        showToast("正在读取统一置顶配置...", sessionPinIcon, 2000);
        await syncManifestPinnedEntries(true);
        showToast("已同步统一置顶配置，正在刷新页面...", sessionPinIcon, 1500);
        setTimeout(() => {
          if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
            window.location.reload();
          }
        }, 350);
      }
    });
  }
  bindSubagentModelControls(panel);
  syncEnhancementPanelControls();
  void syncSubagentDispatchRemoteState().then(() => {
    syncEnhancementPanelControls();
  });
  const syncCard = panel.querySelector("[data-pi-enh-sync-card]");
  if (syncCard) {
    initCrossDeviceSyncController(syncCard);
  }
  applyEnhancementPanelFilter(panel, deps);
}

export function renderEnhancementsPanel(panel: any, nav: any, deps: ModulesPanelDeps): void {
  if (!panel) return;
  if (!panel.classList.contains("pi-enh-plugins-panel")) panel.classList.add("pi-enh-plugins-panel");
  renderEnhancementModulesPanel(panel, nav, deps);
}


export function toggleSettingsTabShortcutAction(
  sectionId: string,
  deps: {
    isPluginEnabled: (id: string) => boolean;
    getSectionShortcutMetadata: (id: string) => { id: string; label: string; iconHtml: string };
    getStoredQuickShortcuts: () => any[];
    setStoredQuickShortcuts: (items: any[]) => void;
    showToast: (msg: string, icon?: string) => void;
    syncBottomShortcutsBar: (force?: boolean) => void;
  },
): void {
  if (!deps.isPluginEnabled("settings-tab-shortcuts")) return;
  const meta = deps.getSectionShortcutMetadata(sectionId);
  const currentShortcuts = deps.getStoredQuickShortcuts();
  const idx = currentShortcuts.findIndex(
    (s) => s.id === sectionId || (sectionId === "general" && s.id === "settings") || (sectionId === "settings" && s.id === "general"),
  );
  if (idx >= 0) {
    currentShortcuts.splice(idx, 1);
    deps.setStoredQuickShortcuts(currentShortcuts);
    deps.showToast(`已从快捷入口移除「${meta.label}」`, meta.iconHtml);
  } else {
    const newItem = { id: meta.id, label: meta.label, iconHtml: meta.iconHtml || "" };
    const settingsIdx = currentShortcuts.findIndex((s) => s.id === "settings" || s.id === "general");
    if (settingsIdx >= 0) currentShortcuts.splice(settingsIdx, 0, newItem);
    else currentShortcuts.push(newItem);
    deps.setStoredQuickShortcuts(currentShortcuts);
    deps.showToast(`已添加「${meta.label}」到左下角快捷入口`, meta.iconHtml);
  }
  deps.syncBottomShortcutsBar(true);
}

export function createSettingsNativeBridgeController(deps: {
  window?: any;
  archiveFenceCapabilities: WeakMap<any, any>;
  renderEnhancementsPanel: (host: any, context: any) => void;
  renderArchivedPanel: (host: any, context: any) => void;
  renderUsagePanel: (host: any, context: any) => any;
  toggleSettingsTabShortcut: (sectionId: string) => void;
}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  let nativeBridgeRegistered = false;
  let unregisterNativeRenderers: Array<() => void> = [];

  function initSettingsNativeBridge(): void {
    if (nativeBridgeRegistered) return;
    const abi = win?.__PI_WEB_SETTINGS_NATIVE__;
    if (!abi || typeof abi.registerRenderer !== "function") return;
    nativeBridgeRegistered = true;

    unregisterNativeRenderers = [
      abi.registerRenderer("enhancements", (host: any, context: any) => {
        if (!host.classList.contains("pi-enh-plugins-panel")) host.classList.add("pi-enh-plugins-panel");
        deps.renderEnhancementsPanel(host, context);
        return () => {
          host.classList.remove("pi-enh-plugins-panel");
          host.innerHTML = "";
        };
      }),
      abi.registerRenderer("archived", (host: any, context: any) => {
        deps.archiveFenceCapabilities.delete(host);
        if (!host.classList.contains("pi-enh-archived-panel")) host.classList.add("pi-enh-archived-panel");
        deps.renderArchivedPanel(host, context);
        return () => {
          deps.archiveFenceCapabilities.delete(host);
          host.classList.remove("pi-enh-archived-panel");
          host.innerHTML = "";
        };
      }),
      abi.registerRenderer("usage", (host: any, context: any) => {
        if (!host.classList.contains("pi-enh-usage-panel")) host.classList.add("pi-enh-usage-panel");
        const disposeUsagePanel = deps.renderUsagePanel(host, context);
        return () => {
          disposeUsagePanel?.();
          host.classList.remove("pi-enh-usage-panel");
          host.innerHTML = "";
        };
      }),
    ];

    const allSections = [
      "general", "browser-tab", "help", "notifications", "models", "skills", "agents", "plugins",
      "mcp", "execution-engine", "collaboration", "enhancements", "archived", "usage", "tags",
    ];
    for (const sec of allSections) {
      const unreg = abi.registerTabAction(sec, () => deps.toggleSettingsTabShortcut(sec));
      if (typeof unreg === "function") unregisterNativeRenderers.push(unreg);
    }
  }

  function cleanupSettingsNativeBridge(): void {
    win?.removeEventListener?.("pi-web:settings-native-ready", onSettingsNativeReady);
    for (const unreg of unregisterNativeRenderers) {
      try { if (typeof unreg === "function") unreg(); } catch {}
    }
    unregisterNativeRenderers = [];
    nativeBridgeRegistered = false;
  }

  function onSettingsNativeReady(): void {
    initSettingsNativeBridge();
  }

  return { initSettingsNativeBridge, cleanupSettingsNativeBridge, onSettingsNativeReady };
}

export function performEnhancementRuntimeTeardown(ctx: {
  window?: any;
  clearObserversAndTimers: () => void;
  clearResolvers: () => void;
  removeHooks: Array<(() => void) | undefined>;
  getSettingsPanelsEngine: () => any;
  clearTooltips: () => void;
}): void {
  const win = ctx.window ?? (typeof window !== "undefined" ? window : ({} as any));
  ctx.clearObserversAndTimers();
  ctx.clearResolvers();
  const eng = ctx.getSettingsPanelsEngine();
  if (eng?.cleanupEnhancementDomAndGlobals) {
    eng.cleanupEnhancementDomAndGlobals({ removeHooks: ctx.removeHooks });
  } else {
    for (const fn of ctx.removeHooks) {
      try { if (typeof fn === "function") fn(); } catch {}
    }
    if (typeof document !== "undefined") {
      document.documentElement?.classList?.remove("pi-enh-tool-collapse-active", "pi-enh-native-message-font-active");
    }
  }
  ctx.clearTooltips();
  for (const k of [
    "__PI_WEB_ENHANCEMENTS_LOADED__", "__PI_ENH_ACTIVE_CLEANUPS_COUNT__", "__PI_ENH_CLEAR_MANAGED_TIMEOUT__",
    "__PI_ENH_ADD_MANAGED_TIMEOUT__", "__PI_ENH_WITH_MUTATION_GUARD__", "__PI_ENH_SCHEDULE_DOM_SYNC__",
    "__PI_ENH_NOTIFY_STREAMING_ENDED__", "__PI_ENH_HAS_DEFERRED_SYNC__", "__PI_ENH_SCHEDULE_CURRENT_SESSION_METRICS__",
    "__PI_ENH_METRICS_ABORT_CONTROLLER__", "__PI_ENH_IS_PROJECT_STATUS_MONITORING__", "__PI_ENH_SYNC_COMPACTION__",
    "__PI_ENH_REMOVE_COMPACTION__", "__PI_ENH_FETCH_QUEUED_MESSAGE_DETAIL__", "__PI_ENH_GET_QUEUE_DETAIL_CACHE_STATS__",
    "__PI_ENH_RECONCILE_USER_MESSAGE__", "__PI_ENH_SESSION_HISTORY_ORDER_GUARD__", "__PI_ENH_SYNC_SUBAGENT_DISPATCH_REMOTE_STATE__",
    "__PI_ENH_COMMIT_SUBAGENT_DISPATCH_REMOTE_STATE__", "__PI_ENH_GET_DURABLE_STATE_BASE_URL__", "__PI_ENH_GET_DURABLE_STATE_INSTANCE_PARAM__", "__PI_ENH_CORE_BRIDGE__", "__PI_ENH_CHUNKS__",
  ]) {
    try { delete win[k]; } catch {}
  }
}


export function createSettingsHelpersController(deps: {
  window?: any;
  document?: any;
  fetchFn?: typeof fetch;
  ENHANCEMENT_MODULES: any[];
  ENHANCEMENT_PLUGINS: any[];
  ENHANCEMENT_SUITE_VERSION: string;
  SUBAGENT_DISPATCH_MODULE_ID: string;
  SUBAGENT_DISPATCH_CLIENT_ID: string;
  SUBAGENT_DISPATCH_PREF_KEY: string;
  SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY: string;
  SUBAGENT_DISPATCH_RESUME_TOKEN_KEY: string;
  enhancementPanelFilter: any;
  getQuickActionsSyncStatus: () => string;
  setQuickActionsSyncStatus: (s: string) => void;
  getQuickActionsDraftConfig: () => any;
  setQuickActionsDraftConfig: (c: any) => void;
  getQuickActionsMaxItems: () => number;
  getDefaultQuickActions: () => any[];
  cloneQuickAction: (a: any) => any;
  normalizeQuickActionsConfig: (v: any) => any;
  persistQuickActionsDraft: () => void;
  saveQuickActionsConfig: (c: any) => any;
  loadQuickActionsConfig: (f?: any) => any;
  getQuickActionSelection: () => any;
  getKnownSessionsMap: () => Map<string, any>;
  getKnownSessionTitles: () => Map<string, string>;
  showToast: any;
  sessionDeleteIcon: any;
  sessionArchiveIcon: any;
  escapeHtml: any;
  readStoredArchivedEntries: any;
  writeStoredArchivedEntries: any;
  persistArchivedSessionsToServer: any;
  deleteArchivedSession: any;
  restoreArchivedSession: any;
  restoreArchivedSessions: any;
  requestSessionListRefresh: any;
  getArchiveSearchQuery: () => string;
  setArchiveSearchQuery: (q: string) => void;
  getSelectedArchivedIds: () => Set<string>;
  getLastCheckedArchivedIndex: () => number | null;
  setLastCheckedArchivedIndex: (n: number | null) => void;
  getIsDateCleanPanelOpen: () => boolean;
  setIsDateCleanPanelOpen: (v: boolean) => void;
  getArchivedDateCutoffValue: () => string;
  setArchivedDateCutoffValue: (v: string) => void;
  isDisposed: () => boolean;
  isModuleEnabled: (id: string) => boolean;
  setModuleEnabled: (id: string, v: boolean) => void;
  isPluginSelected: (id: string) => boolean;
  isPluginEnabled: (id: string) => boolean;
  setPluginEnabled: (id: string, v: boolean) => void;
  getPluginSettingDefinition: (f: string, k: string) => any;
  getPluginSetting: (f: string, k: string) => any;
  setPluginSetting: (f: string, k: string, v: any) => void;
  getEnhancementModule: (id: string) => any;
  getModuleState: (id: string) => any;
  toggleModuleFromPanel: (id: string) => void;
  resetEnhancementSettings: () => void;
  copyText: any;
  purgeExpiredArchives: any;
  clearSessionCaches: any;
  requestDesktopAttentionPermission: any;
  syncManifestPinnedEntries: any;
  sessionPinIcon: any;
  forceHardReloadApp: any;
  getSessionMemoryCacheLimit: () => number;
  getSyncOperationErrorsSize: () => number;
  isMobileEnvironment: () => boolean;
  isPwaStandaloneMode: () => boolean;
  getCurrentSessionId: () => string;
  generateDecorationOpUuid: () => string;
  getDurableStateBaseUrl: () => string;
  getDurableStateInstanceParam: () => string;
  getSettingsPanelsEngine: () => any;
  getArchiveFenceCapabilities?: () => any;
  renderArchivedPanelFn: (panel: any, nav: any) => void;
  rerenderArchivedPanelNow: () => void;
}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const doc = deps.document ?? (typeof document !== "undefined" ? document : null);
  const fetchImpl = deps.fetchFn ?? fetch;

  const getPanelHelpersBridge = () => win?.__PI_ENH_PANEL_HELPERS__ ?? null;

  function quickActionsSyncLabel(): string {
    const bridge = getPanelHelpersBridge();
    if (bridge?.quickActionsSyncLabel) return bridge.quickActionsSyncLabel(deps.getQuickActionsSyncStatus());
    const st = deps.getQuickActionsSyncStatus();
    return st === "dirty" ? "本地有修改，尚未同步" : st === "error" ? "同步失败，AI 继续使用上一版" : st === "syncing" || st === "loading" ? "正在同步" : "已同步到 AI";
  }

  async function fetchSubagentJson(url: string, options: any = {}) {
    const bridge = getPanelHelpersBridge();
    if (bridge?.fetchSubagentJson) return bridge.fetchSubagentJson(url, options);
    const { timeoutMs = 20000, ...rest } = options || {};
    const signal = rest.signal || (Number(timeoutMs) > 0 && typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(Number(timeoutMs)) : undefined);
    const res = await fetchImpl(url, { ...rest, cache: "no-store", ...(signal ? { signal } : {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.error) throw new Error(typeof data?.error === "string" ? data.error : `HTTP ${res.status}`);
    return data && typeof data === "object" ? data : {};
  }

  function getQuickActionsEditorDeps() {
    return {
      actions: deps.getQuickActionsDraftConfig()?.actions ?? [],
      syncStatus: deps.getQuickActionsSyncStatus(),
      maxItems: deps.getQuickActionsMaxItems(),
      isModuleEnabled: deps.isModuleEnabled,
      isPluginEnabled: deps.isPluginEnabled,
    };
  }
  function renderQuickActionsEditor(disabled: boolean): string {
    const bridge = getPanelHelpersBridge();
    if (bridge?.renderQuickActionsEditor) return bridge.renderQuickActionsEditor(disabled, getQuickActionsEditorDeps());
    return `<details class="pi-enh-quick-config-editor" data-quick-actions-editor ${disabled ? "data-disabled=true" : ""}><summary>管理快捷回复 · 正在加载…</summary></details>`;
  }
  function refreshQuickActionsEditorDom(root = doc): void {
    const bridge = getPanelHelpersBridge();
    if (bridge?.refreshQuickActionsEditorDom) {
      bridge.refreshQuickActionsEditorDom(root, getQuickActionsEditorDeps());
      return;
    }
    if (typeof win?.addEventListener === "function") {
      win.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.refreshQuickActionsEditorDom?.(root, getQuickActionsEditorDeps());
      }, { once: true });
    }
  }
  function bindQuickActionsEditor(panel: any): void {
    deps.getSettingsPanelsEngine()?.bindQuickActionsEditor?.(panel, {
      getDraftConfig: deps.getQuickActionsDraftConfig,
      setDraftConfig: deps.setQuickActionsDraftConfig,
      setSyncStatus: deps.setQuickActionsSyncStatus,
      getSyncLabel: quickActionsSyncLabel,
      cloneQuickAction: deps.cloneQuickAction,
      normalizeQuickActionsConfig: deps.normalizeQuickActionsConfig,
      defaultQuickActions: deps.getDefaultQuickActions(),
      maxItems: deps.getQuickActionsMaxItems(),
      persistDraft: deps.persistQuickActionsDraft,
      saveConfig: deps.saveQuickActionsConfig,
      refreshEditorDom: refreshQuickActionsEditorDom,
    });
  }

  function getSubagentRemoteDeps() {
    return {
      clientId: deps.SUBAGENT_DISPATCH_CLIENT_ID,
      prefKey: deps.SUBAGENT_DISPATCH_PREF_KEY,
      originSessionKey: deps.SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY,
      resumeTokenKey: deps.SUBAGENT_DISPATCH_RESUME_TOKEN_KEY,
      moduleId: deps.SUBAGENT_DISPATCH_MODULE_ID,
      getCurrentSessionId: deps.getCurrentSessionId,
      isModuleEnabled: deps.isModuleEnabled,
      setModuleEnabled: deps.setModuleEnabled,
      generateDecorationOpUuid: deps.generateDecorationOpUuid,
      getDurableStateBaseUrl: deps.getDurableStateBaseUrl,
      getDurableStateInstanceParam: deps.getDurableStateInstanceParam,
      fetchSubagentJson,
    };
  }
  const syncSubagentDispatchRemoteState = () => deps.getSettingsPanelsEngine()?.syncSubagentDispatchRemoteState?.(getSubagentRemoteDeps()) ?? Promise.resolve(false);
  const commitSubagentDispatchRemoteState = (enabled: boolean) => deps.getSettingsPanelsEngine()?.commitSubagentDispatchRemoteState?.(enabled, getSubagentRemoteDeps()) ?? Promise.resolve();
  function enqueueSubagentDispatchCommit(enabled: boolean) {
    return deps.getSettingsPanelsEngine()?.enqueueSubagentDispatchCommit?.(enabled, {
      commitSubagentDispatchRemoteState,
      isDisposed: deps.isDisposed,
      isPluginEnabled: deps.isPluginEnabled,
    }) ?? Promise.resolve();
  }
  function getSubagentControlDeps() {
    return {
      getSubagentModelDraftCwd: () => {
        try {
          const inp = doc?.querySelector?.('.pi-enh-subagent-model-control[data-role="main"]');
          if (inp && typeof inp.getAttribute === "function") {
            const c = String(inp.getAttribute("data-cwd") || "").trim();
            if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(c) && !c.includes("...")) return c;
          }
          const cwd = String(win?.__PI_CURRENT_SESSION_DATA__?.info?.cwd || "").trim();
          if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(cwd) && !cwd.includes("...")) return cwd;
        } catch {}
        return "";
      },
      getCurrentSessionId: deps.getCurrentSessionId,
      isModuleEnabled: deps.isModuleEnabled,
      isPluginEnabled: deps.isPluginEnabled,
      showToast: deps.showToast,
    };
  }
  const syncSubagentModelControlDisabled = (control: any) => getPanelHelpersBridge()?.syncSubagentModelControlDisabled?.(control, getSubagentControlDeps());
  function bindSubagentModelControls(panel: any): void {
    const bridge = getPanelHelpersBridge();
    if (bridge?.bindSubagentModelControls) {
      bridge.bindSubagentModelControls(panel, getSubagentControlDeps());
      return;
    }
    if (typeof win?.addEventListener === "function") {
      win.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.bindSubagentModelControls?.(panel, getSubagentControlDeps());
      }, { once: true });
    }
  }
  function getPanelControlsSyncDeps() {
    return {
      enhancementModules: deps.ENHANCEMENT_MODULES,
      enhancementPluginsCount: deps.ENHANCEMENT_PLUGINS.length,
      suiteVersion: deps.ENHANCEMENT_SUITE_VERSION,
      subagentDispatchModuleId: deps.SUBAGENT_DISPATCH_MODULE_ID,
      getModuleState: deps.getModuleState,
      isModuleEnabled: deps.isModuleEnabled,
      isPluginSelected: deps.isPluginSelected,
      isPluginEnabled: deps.isPluginEnabled,
      getPluginSettingDefinition: deps.getPluginSettingDefinition,
      getPluginSetting: deps.getPluginSetting,
      getSessionMemoryCacheLimit: deps.getSessionMemoryCacheLimit,
      isMobileEnvironment: deps.isMobileEnvironment,
      moduleStateLabel,
      syncSubagentModelControlDisabled,
      refreshQuickActionsEditorDom,
      getSyncOperationErrorsSize: deps.getSyncOperationErrorsSize,
    };
  }
  function moduleStateLabel(state: any, enabled?: boolean): string {
    if (typeof enabled === "boolean") {
      if (!enabled) return `已关闭 0/${state.total}`;
      return `${state.selected === state.total ? "全部开启" : state.selected === 0 ? "已启用" : "部分开启"} ${state.selected}/${state.total}`;
    }
    return state.state === "off" ? `已关闭 0/${state.total}` : `${state.state === "partial" ? "部分开启" : "全部开启"} ${state.active}/${state.total}`;
  }
  const renderModuleSettingControl = (setting: any, disabled: boolean) => deps.getSettingsPanelsEngine()?.renderModuleSettingControl?.(setting, disabled, getPanelControlsSyncDeps()) ?? "";
  const renderKernelHealthBadgeHtml = () => deps.getSettingsPanelsEngine()?.renderKernelHealthBadgeHtml?.(getPanelControlsSyncDeps()) ?? "";
  const syncEnhancementPanelControls = () => deps.getSettingsPanelsEngine()?.syncEnhancementPanelControls?.(getPanelControlsSyncDeps());
  async function resolveWindowsPiBridgeUrl() {
    const m = win?.__PI_ENH_NATIVE_MAINTENANCE__;
    if (m?.resolveWindowsPiBridgeUrl) return m.resolveWindowsPiBridgeUrl();
    throw new Error("Windows 本地桥接未运行（127.0.0.1:30149）");
  }
  function initCrossDeviceSyncController(card: any): void {
    const syncDeps = {
      suiteVersion: deps.ENHANCEMENT_SUITE_VERSION || "1.15.0",
      showToast: deps.showToast,
      getReloadFn: () => (typeof win?.__PI_ENH_RELOAD__ === "function" ? win.__PI_ENH_RELOAD__ : undefined),
    };
    const bridge = getPanelHelpersBridge();
    if (bridge?.initCrossDeviceSyncController) {
      bridge.initCrossDeviceSyncController(card, syncDeps);
      return;
    }
    if (typeof win?.addEventListener === "function") {
      win.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.initCrossDeviceSyncController?.(card, syncDeps);
      }, { once: true });
    }
  }
  function getArchivedPanelDeps() {
    return {
      knownSessionsMap: deps.getKnownSessionsMap(),
      knownSessionTitles: deps.getKnownSessionTitles(),
      showToast: deps.showToast,
      sessionDeleteIcon: deps.sessionDeleteIcon,
      sessionArchiveIcon: deps.sessionArchiveIcon,
      escapeHtml: deps.escapeHtml,
      readStoredArchivedEntries: deps.readStoredArchivedEntries,
      writeStoredArchivedEntries: deps.writeStoredArchivedEntries,
      persistArchivedSessionsToServer: deps.persistArchivedSessionsToServer,
      deleteArchivedSession: deps.deleteArchivedSession,
      restoreArchivedSession: deps.restoreArchivedSession,
      restoreArchivedSessions: deps.restoreArchivedSessions,
      requestSessionListRefresh: deps.requestSessionListRefresh,
      renderArchivedPanel: deps.renderArchivedPanelFn,
      rerenderArchivedPanelNow: deps.rerenderArchivedPanelNow,
      getArchivedPanelSearchQuery: deps.getArchiveSearchQuery,
      setArchivedPanelSearchQuery: deps.setArchiveSearchQuery,
      getSearchQuery: deps.getArchiveSearchQuery,
      setSearchQuery: deps.setArchiveSearchQuery,
      getSelectedArchivedIds: deps.getSelectedArchivedIds,
      selectedArchivedIds: deps.getSelectedArchivedIds(),
      getLastCheckedArchivedIndex: deps.getLastCheckedArchivedIndex,
      setLastCheckedArchivedIndex: deps.setLastCheckedArchivedIndex,
      getLastCheckedIndex: deps.getLastCheckedArchivedIndex,
      setLastCheckedIndex: deps.setLastCheckedArchivedIndex,
      getIsDateCleanPanelOpen: deps.getIsDateCleanPanelOpen,
      setIsDateCleanPanelOpen: deps.setIsDateCleanPanelOpen,
      getArchivedDateCutoffValue: deps.getArchivedDateCutoffValue,
      setArchivedDateCutoffValue: deps.setArchivedDateCutoffValue,
      getDateCutoffValue: deps.getArchivedDateCutoffValue,
      setDateCutoffValue: deps.setArchivedDateCutoffValue,
      getArchiveFenceCapabilities: deps.getArchiveFenceCapabilities,
    };
  }
  function getModulesPanelDeps() {
    return {
      ENHANCEMENT_MODULES: deps.ENHANCEMENT_MODULES,
      ENHANCEMENT_PLUGINS: deps.ENHANCEMENT_PLUGINS,
      ENHANCEMENT_SUITE_VERSION: deps.ENHANCEMENT_SUITE_VERSION,
      SUBAGENT_DISPATCH_MODULE_ID: deps.SUBAGENT_DISPATCH_MODULE_ID,
      enhancementPanelFilter: deps.enhancementPanelFilter,
      getModuleState: deps.getModuleState,
      isModuleEnabled: deps.isModuleEnabled,
      moduleStateLabel,
      renderKernelHealthBadgeHtml,
      renderModuleSettingControl,
      renderQuickActionsEditor,
      bindQuickActionsEditor,
      loadQuickActionsConfig: deps.loadQuickActionsConfig,
      refreshQuickActionsEditorDom,
      forceHardReloadApp: deps.forceHardReloadApp,
      enqueueSubagentDispatchCommit,
      getEnhancementModule: deps.getEnhancementModule,
      setModuleEnabled: deps.setModuleEnabled,
      setPluginEnabled: deps.setPluginEnabled,
      resetEnhancementSettings: deps.resetEnhancementSettings,
      copyText: deps.copyText,
      showToast: deps.showToast,
      toggleModuleFromPanel: deps.toggleModuleFromPanel,
      isPluginSelected: deps.isPluginSelected,
      isPluginEnabled: deps.isPluginEnabled,
      getPluginSetting: deps.getPluginSetting,
      setPluginSetting: deps.setPluginSetting,
      purgeExpiredArchives: deps.purgeExpiredArchives,
      clearSessionCaches: deps.clearSessionCaches,
      requestDesktopAttentionPermission: deps.requestDesktopAttentionPermission,
      syncManifestPinnedEntries: deps.syncManifestPinnedEntries,
      sessionPinIcon: deps.sessionPinIcon,
      bindSubagentModelControls,
      syncEnhancementPanelControls,
      syncSubagentDispatchRemoteState,
      initCrossDeviceSyncController,
      isPwaStandaloneMode: deps.isPwaStandaloneMode,
    };
  }
  return {
    quickActionsSyncLabel,
    fetchSubagentJson,
    renderQuickActionsEditor,
    refreshQuickActionsEditorDom,
    bindQuickActionsEditor,
    syncSubagentDispatchRemoteState,
    commitSubagentDispatchRemoteState,
    enqueueSubagentDispatchCommit,
    syncSubagentModelControlDisabled,
    bindSubagentModelControls,
    renderModuleSettingControl,
    moduleStateLabel,
    renderKernelHealthBadgeHtml,
    syncEnhancementPanelControls,
    resolveWindowsPiBridgeUrl,
    initCrossDeviceSyncController,
    getArchivedPanelDeps,
    getModulesPanelDeps,
  };
}

export interface NativeSettingsUiEngineApi {
  toggleSettingsTabShortcutAction: typeof toggleSettingsTabShortcutAction;
  createSettingsNativeBridgeController: typeof createSettingsNativeBridgeController;
  createSettingsHelpersController: typeof createSettingsHelpersController;
  performEnhancementRuntimeTeardown: typeof performEnhancementRuntimeTeardown;
  formatTokenNumber: typeof formatTokenNumber;
  renderUsagePanel: typeof renderUsagePanel;
  openUsageDashboard: typeof openUsageDashboard;
  toggleUsageDashboard: typeof toggleUsageDashboard;
  renderArchivedPanel: typeof renderArchivedPanel;
  renderFeatureToggle: typeof renderFeatureToggle;
  applyEnhancementPanelFilter: typeof applyEnhancementPanelFilter;
  renderEnhancementModulesPanel: typeof renderEnhancementModulesPanel;
  renderEnhancementsPanel: typeof renderEnhancementsPanel;
}

export function createNativeSettingsUiEngine(): NativeSettingsUiEngineApi {
  return {
    toggleSettingsTabShortcutAction,
    createSettingsNativeBridgeController,
    createSettingsHelpersController,
    performEnhancementRuntimeTeardown,
    formatTokenNumber,
    renderUsagePanel,
    openUsageDashboard,
    toggleUsageDashboard,
    renderArchivedPanel,
    renderFeatureToggle,
    applyEnhancementPanelFilter,
    renderEnhancementModulesPanel,
    renderEnhancementsPanel,
  };
}

export function installNativeSettingsUiEngine(): NativeSettingsUiEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { __PI_ENH_SETTINGS_UI_ENGINE__?: NativeSettingsUiEngineApi };
  if (win.__PI_ENH_SETTINGS_UI_ENGINE__) return win.__PI_ENH_SETTINGS_UI_ENGINE__;
  const api = createNativeSettingsUiEngine();
  win.__PI_ENH_SETTINGS_UI_ENGINE__ = api;
  window.dispatchEvent(new Event("pi-enh-settings-ui-ready"));
  return api;
}
