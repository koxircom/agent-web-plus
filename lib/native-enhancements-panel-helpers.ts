export interface QuickActionDraftItem {
  id: string;
  label: string;
  message: string;
  condition: string;
  mode: string;
  priority: number;
  enabled: boolean;
}

export interface QuickActionsEditorDeps {
  actions: QuickActionDraftItem[];
  syncStatus: string;
  maxItems?: number;
  isModuleEnabled?: (id: string) => boolean;
  isPluginEnabled?: (id: string) => boolean;
}

export interface SubagentModelControlState {
  cwd: string;
  profiles: Array<{ name?: string; displayName?: string; scope?: string; description?: string; model?: string }>;
  models: Array<{ provider?: string; id?: string; name?: string }>;
  overrides: Record<string, { model?: string; thinking?: string }>;
  globalModel: string | null;
  loading: boolean;
  savingProfiles: Set<string>;
  settingsLoaded: boolean;
  profilesLoaded: boolean;
  modelsLoaded: boolean;
  settingsError: Error | null;
  modelsError: Error | null;
  profilesError: Error | null;
  requestToken: number;
  controller: AbortController | null;
}

export type SubagentControlElement = HTMLElement & {
  __piEnhSubagentModelState?: SubagentModelControlState;
};

export interface SubagentControlDeps {
  getActiveSubagentCwd?: () => string;
  getCurrentSessionId?: () => string | null | undefined;
  isModuleEnabled?: (id: string) => boolean;
  isPluginEnabled?: (id: string) => boolean;
  showToast?: (msg: string, icon?: unknown, duration?: number) => void;
}

export interface CrossDeviceSyncDeps {
  suiteVersion?: string;
  showToast?: (msg: string, icon?: unknown, duration?: number) => void;
  getReloadFn?: () => (() => void) | undefined;
}

export interface NativeEnhancementsPanelHelpersApi {
  quickActionsSyncLabel: (syncStatus: string) => string;
  renderQuickActionsEditorBody: (disabled: boolean, deps: QuickActionsEditorDeps) => string;
  renderQuickActionsEditor: (disabled: boolean, deps: QuickActionsEditorDeps) => string;
  refreshQuickActionsEditorDom: (root: ParentNode | null | undefined, deps: QuickActionsEditorDeps) => void;
  fetchSubagentJson: (url: string, options?: RequestInit & { timeoutMs?: number }) => Promise<Record<string, unknown>>;
  syncSubagentModelControlDisabled: (control: SubagentControlElement | null, deps?: SubagentControlDeps) => void;
  renderSubagentModelControl: (control: SubagentControlElement | null, state: SubagentModelControlState | null, deps?: SubagentControlDeps) => void;
  loadSubagentModelControl: (control: SubagentControlElement | null, state: SubagentModelControlState | null, deps?: SubagentControlDeps) => Promise<void>;
  saveSubagentProfileOverride: (control: SubagentControlElement | null, state: SubagentModelControlState | null, profileName: string, deps?: SubagentControlDeps) => Promise<void>;
  bindSubagentModelControls: (panel: ParentNode | null | undefined, deps?: SubagentControlDeps) => void;
  resolveBridgeSyncUrl: () => Promise<string>;
  updateSyncCardView: (card: Element | null, data: Record<string, unknown> | null, deps?: CrossDeviceSyncDeps) => Promise<void>;
  fetchSyncStatus: (card: Element | null, force?: boolean, deps?: CrossDeviceSyncDeps) => Promise<unknown>;
  initCrossDeviceSyncController: (card: Element | null, deps?: CrossDeviceSyncDeps) => void;
}

const SUBAGENT_MODEL_UNAVAILABLE_VALUE = "__subagent_model_unavailable__";
const SUBAGENT_SETTINGS_TIMEOUT_MS = 20000;
const SUBAGENT_PROFILES_TIMEOUT_MS = 20000;
const SUBAGENT_MODELS_TIMEOUT_MS = 30000;

const SUBAGENT_THINKING_LEVELS = [
  { value: "", label: "遵循默认 (inherit)" },
  { value: "off", label: "关闭 (off)" },
  { value: "minimal", label: "极简 (minimal)" },
  { value: "low", label: "低深度 (low)" },
  { value: "medium", label: "中深度 (medium)" },
  { value: "high", label: "高深度 (high)" },
  { value: "xhigh", label: "超高深度 (xhigh)" },
  { value: "max", label: "最大深度 (max)" },
] as const;

let cachedBridgeBaseSyncUrl: string | null = null;

export function escapeEnhHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function quickActionsSyncLabel(syncStatus: string): string {
  if (syncStatus === "syncing") return "正在同步";
  if (syncStatus === "dirty") return "本地有修改，尚未同步";
  if (syncStatus === "error") return "同步失败，AI 继续使用上一版";
  if (syncStatus === "loading") return "正在同步";
  return "已同步到 AI";
}

export function renderQuickActionsEditorBody(
  disabled: boolean,
  deps: QuickActionsEditorDeps,
): string {
  const actions = Array.isArray(deps?.actions) ? deps.actions : [];
  const maxItems = deps?.maxItems ?? 12;
  const rows = actions
    .map(
      (action, index) => `
      <article class="pi-enh-quick-config-row" data-quick-action-row="${index}">
        <div class="pi-enh-quick-config-row-head">
          <strong>${escapeEnhHtml(action.label)}</strong>
          <span class="pi-enh-quick-config-priority">优先级 ${action.priority}</span>
          <label class="pi-enh-quick-config-enabled"><input type="checkbox" data-quick-action-field="enabled" data-quick-action-index="${index}" ${action.enabled ? "checked" : ""} ${disabled ? "disabled" : ""}>启用</label>
        </div>
        <div class="pi-enh-quick-config-grid">
          <label><span>按钮名称</span><input type="text" maxlength="24" data-quick-action-field="label" data-quick-action-index="${index}" value="${escapeEnhHtml(action.label)}" ${disabled ? "disabled" : ""}></label>
          <label><span>发送内容</span><input type="text" maxlength="200" data-quick-action-field="message" data-quick-action-index="${index}" value="${escapeEnhHtml(action.message)}" ${disabled ? "disabled" : ""}></label>
          <label class="pi-enh-quick-config-condition"><span>AI 匹配条件</span><textarea maxlength="500" rows="2" data-quick-action-field="condition" data-quick-action-index="${index}" ${disabled ? "disabled" : ""}>${escapeEnhHtml(action.condition)}</textarea></label>
          <label><span>点击行为</span><select data-quick-action-field="mode" data-quick-action-index="${index}" ${disabled ? "disabled" : ""}><option value="send" ${action.mode === "send" ? "selected" : ""}>直接发送</option><option value="fill" ${action.mode === "fill" ? "selected" : ""}>仅填入输入框</option></select></label>
          <label><span>优先级</span><input type="number" data-quick-action-field="priority" data-quick-action-index="${index}" value="${action.priority}" ${disabled ? "disabled" : ""}></label>
        </div>
        <div class="pi-enh-quick-config-actions">
          <button type="button" class="pi-enh-btn-sm" data-quick-action-command="up" data-quick-action-index="${index}" ${disabled || index === 0 ? "disabled" : ""}>上移</button>
          <button type="button" class="pi-enh-btn-sm" data-quick-action-command="down" data-quick-action-index="${index}" ${disabled || index === actions.length - 1 ? "disabled" : ""}>下移</button>
          <button type="button" class="pi-enh-btn-sm" data-quick-action-command="duplicate" data-quick-action-index="${index}" ${disabled || actions.length >= maxItems ? "disabled" : ""}>复制</button>
          <button type="button" class="pi-enh-btn-sm" data-quick-action-command="delete" data-quick-action-index="${index}" ${disabled ? "disabled" : ""}>删除</button>
        </div>
      </article>`,
    )
    .join("");
  return `
      <summary>管理快捷回复 · <span data-quick-actions-sync-state>${quickActionsSyncLabel(deps?.syncStatus || "synced")}</span></summary>
      <div class="pi-enh-quick-config-body">
        <div class="pi-enh-quick-config-toolbar">
          <span>全局共享 · ${actions.length}/${maxItems} 项</span>
          <div>
            <button type="button" class="pi-enh-btn-sm" data-quick-action-command="add" ${disabled || actions.length >= maxItems ? "disabled" : ""}>新增</button>
            <button type="button" class="pi-enh-btn-sm" data-quick-action-command="reset" ${disabled ? "disabled" : ""}>恢复默认</button>
            <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-quick-action-command="save" ${disabled ? "disabled" : ""}>保存并同步</button>
          </div>
        </div>
        ${rows || '<div class="pi-enh-quick-config-empty">暂无快捷回复。可新增动作；无匹配时仍保留 ⚡。</div>'}
      </div>`;
}

export function renderQuickActionsEditor(
  disabled: boolean,
  deps: QuickActionsEditorDeps,
): string {
  return `<details class="pi-enh-quick-config-editor" data-quick-actions-editor ${disabled ? "data-disabled=true" : ""}>${renderQuickActionsEditorBody(disabled, deps)}</details>`;
}

export function refreshQuickActionsEditorDom(
  root: ParentNode | null | undefined,
  deps: QuickActionsEditorDeps,
): void {
  const editor = root?.querySelector<HTMLDetailsElement>("[data-quick-actions-editor]");
  if (!editor) return;
  const wasOpen = Boolean(editor.open || editor.hasAttribute?.("open"));
  const moduleDisabled =
    !(deps.isModuleEnabled?.("composer-workflow") ?? true) ||
    !(deps.isPluginEnabled?.("quick-action-buttons") ?? true);
  editor.innerHTML = renderQuickActionsEditorBody(moduleDisabled, deps);
  if (wasOpen) editor.setAttribute?.("open", "");
}

function normalizeSubagentModel(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeSubagentThinking(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeSubagentCwd(value: unknown): string {
  const cwd = typeof value === "string" ? value.trim() : "";
  if (!cwd || cwd.includes("...")) return "";
  return /^(?:[A-Za-z]:[\\/]|[\\/])/.test(cwd) ? cwd : "";
}

export async function fetchSubagentJson(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  const { timeoutMs = 20000, ...requestOptions } = options || {};
  let timeoutController: AbortController | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const parentSignal = requestOptions.signal;
  let signal = parentSignal;
  let abortHandler: (() => void) | null = null;

  if (typeof AbortController === "function") {
    timeoutController = new AbortController();
    if (parentSignal) {
      if (parentSignal.aborted) {
        try {
          timeoutController.abort(parentSignal.reason);
        } catch {
          // Ignore abort errors.
        }
      } else {
        abortHandler = () => {
          try {
            timeoutController?.abort(parentSignal.reason);
          } catch {
            // Ignore abort errors.
          }
        };
        parentSignal.addEventListener("abort", abortHandler);
      }
    }
    signal = timeoutController.signal;
    if (Number(timeoutMs) > 0) {
      timeoutId = setTimeout(() => {
        try {
          timeoutController?.abort(new Error(`Timeout after ${timeoutMs}ms`));
        } catch {
          // Ignore abort errors.
        }
      }, Number(timeoutMs));
    }
  }

  try {
    const response = await fetch(url, {
      ...requestOptions,
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = {};
    }
    if (!response.ok || data?.error) {
      throw new Error(
        typeof data?.error === "string" ? data.error : `HTTP ${response.status}`,
      );
    }
    return data && typeof data === "object" ? data : {};
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (parentSignal && abortHandler) {
      try {
        parentSignal.removeEventListener("abort", abortHandler);
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}

export function syncSubagentModelControlDisabled(
  control: SubagentControlElement | null,
  deps: SubagentControlDeps = {},
): void {
  if (!control) return;
  const state = control.__piEnhSubagentModelState;
  const featureId = control.getAttribute("data-subagent-model-feature") || "";
  const row = control.closest("[data-module-row]");
  const moduleId = row?.getAttribute("data-module-row") || "";
  const moduleDisabled = moduleId ? !(deps.isModuleEnabled?.(moduleId) ?? true) : false;
  const featureDisabled = featureId ? !(deps.isPluginEnabled?.(featureId) ?? true) : false;
  const commonDisabled = moduleDisabled || featureDisabled;

  const reload = control.querySelector<HTMLButtonElement>("[data-subagent-model-reload]");
  if (reload) {
    reload.disabled =
      Boolean(state?.loading) ||
      Boolean(state?.savingProfiles && state.savingProfiles.size > 0);
  }

  for (const select of control.querySelectorAll<HTMLSelectElement>(
    "select[data-subagent-profile-model]",
  )) {
    const prof = (select.getAttribute("data-subagent-profile-model") || "").toLowerCase();
    const isSavingThis = state?.savingProfiles?.has(prof);
    const canEditModel = Boolean(
      state?.settingsLoaded && state?.modelsLoaded && !state?.modelsError,
    );
    select.disabled = commonDisabled || Boolean(isSavingThis) || !canEditModel;
  }

  for (const select of control.querySelectorAll<HTMLSelectElement>(
    "select[data-subagent-profile-thinking]",
  )) {
    const prof = (select.getAttribute("data-subagent-profile-thinking") || "").toLowerCase();
    const isSavingThis = state?.savingProfiles?.has(prof);
    const canEditThinking = Boolean(state?.settingsLoaded);
    select.disabled = commonDisabled || Boolean(isSavingThis) || !canEditThinking;
  }
}

export function renderSubagentModelControl(
  control: SubagentControlElement | null,
  state: SubagentModelControlState | null,
  deps: SubagentControlDeps = {},
): void {
  if (!control || !state) return;
  const cwdNode = control.querySelector<HTMLElement>("[data-subagent-model-cwd]");
  const statusNode = control.querySelector<HTMLElement>("[data-subagent-model-status]");
  const matrixBody = control.querySelector<HTMLElement>("[data-subagent-matrix-body]");
  if (cwdNode) {
    cwdNode.textContent = state.cwd
      ? `当前 cwd：${state.cwd}`
      : "当前 cwd：未检测到有效工作目录";
    cwdNode.title = state.cwd || "";
  }
  if (!matrixBody) return;

  const profiles = Array.isArray(state.profiles) ? state.profiles : [];
  const hasProfiles = profiles.length > 0;

  if (state.loading && !hasProfiles && !state.profilesLoaded) {
    matrixBody.innerHTML =
      '<div class="pi-enh-subagent-message">正在读取子 Agent 列表、模型配置与服务端状态…</div>';
    if (statusNode) statusNode.textContent = "正在读取子 Agent 列表与可用模型…";
    syncSubagentModelControlDisabled(control, deps);
    return;
  }

  if (state.profilesError && !hasProfiles) {
    matrixBody.innerHTML =
      '<div class="pi-enh-subagent-message" data-error>无法读取子 Agent profile 列表；请检查连接后点击“重新读取”。</div>';
    if (statusNode) statusNode.textContent = "子 Agent profile 列表读取失败。";
    syncSubagentModelControlDisabled(control, deps);
    return;
  }

  if ((!state.settingsLoaded || state.settingsError) && !hasProfiles) {
    matrixBody.innerHTML =
      '<div class="pi-enh-subagent-message" data-error>无法读取服务端子任务设置；请检查连接后点击“重新读取”。</div>';
    if (statusNode) statusNode.textContent = "服务端设置读取失败。";
    syncSubagentModelControlDisabled(control, deps);
    return;
  }

  if (!state.loading && state.profilesLoaded && profiles.length === 0 && !state.profilesError) {
    matrixBody.innerHTML = `<div class="pi-enh-subagent-message">${
      state.cwd
        ? "当前 cwd 下未检测到任何子 Agent profile。"
        : "当前没有有效 cwd，无法加载子 Agent 列表。"
    }</div>`;
    if (statusNode) {
      statusNode.textContent = state.cwd
        ? "未找到可配置的子 Agent。"
        : "请在有效工作区会话下配置子 Agent。";
    }
    syncSubagentModelControlDisabled(control, deps);
    return;
  }

  if (matrixBody.querySelector(".pi-enh-subagent-message")) {
    while (matrixBody.firstChild) matrixBody.removeChild(matrixBody.firstChild);
  }

  if (state.profilesLoaded) {
    const activeProfKeys = new Set(
      profiles
        .map((p) => String(p?.name || "").trim().toLowerCase())
        .filter(Boolean),
    );
    for (const existingRow of matrixBody.querySelectorAll("[data-subagent-row]")) {
      const profKey = (existingRow.getAttribute("data-subagent-row") || "")
        .trim()
        .toLowerCase();
      if (profKey && !activeProfKeys.has(profKey) && !state.savingProfiles?.has(profKey)) {
        existingRow.remove();
      }
    }
  }

  const models = Array.isArray(state.models) ? state.models : [];
  const modelOptions = models
    .map((m) => {
      const provider = typeof m?.provider === "string" ? m.provider.trim() : "";
      const id = typeof m?.id === "string" ? m.id.trim() : "";
      if (!provider || !id) return null;
      const value = `${provider}/${id}`;
      const name = typeof m.name === "string" && m.name.trim() ? m.name.trim() : id;
      return { value, label: `${name} (${value})` };
    })
    .filter((item): item is { value: string; label: string } => Boolean(item));

  const overrides =
    state.overrides && typeof state.overrides === "object" ? state.overrides : {};

  const populateModelSelect = (
    modelSelect: HTMLSelectElement,
    profileModel: string | undefined,
    configuredModel: string | null,
  ) => {
    const defaultModelOpt = document.createElement("option");
    defaultModelOpt.value = "";
    defaultModelOpt.textContent = profileModel
      ? `遵循 profile (${profileModel})`
      : "遵循主会话模型";
    while (modelSelect.firstChild) modelSelect.removeChild(modelSelect.firstChild);
    modelSelect.appendChild(defaultModelOpt);

    let found = false;
    for (const m of modelOptions) {
      const opt = document.createElement("option");
      opt.value = m.value;
      opt.textContent = m.label;
      if (m.value === configuredModel) {
        opt.selected = true;
        found = true;
      }
      modelSelect.appendChild(opt);
    }
    if (configuredModel && !found) {
      const missingOpt = document.createElement("option");
      if (state.modelsLoaded) {
        missingOpt.value = SUBAGENT_MODEL_UNAVAILABLE_VALUE;
        missingOpt.textContent = `不可用: ${configuredModel}`;
        missingOpt.disabled = true;
      } else if (state.modelsError) {
        missingOpt.value = configuredModel;
        missingOpt.textContent = `${configuredModel} (模型列表加载失败)`;
      } else {
        missingOpt.value = configuredModel;
        missingOpt.textContent = `${configuredModel} (加载中…)`;
      }
      missingOpt.selected = true;
      modelSelect.appendChild(missingOpt);
    }
    if (!configuredModel) defaultModelOpt.selected = true;
  };

  for (const profile of profiles) {
    const profName = String(profile?.name || "").trim();
    if (!profName) continue;
    const profKey = profName.toLowerCase();
    const profOverride = overrides[profKey] || {};
    const configuredModel = normalizeSubagentModel(profOverride.model);
    const configuredThinking = normalizeSubagentThinking(profOverride.thinking) || "";
    const isSaving = state.savingProfiles?.has(profKey);

    let row = matrixBody.querySelector<HTMLElement>(
      `[data-subagent-row="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(profName) : profName}"]`,
    );
    if (row) {
      if (isSaving) {
        const statusSpan = row.querySelector<HTMLElement>(
          `[data-subagent-row-status="${profName}"]`,
        );
        if (statusSpan) {
          statusSpan.textContent = "保存中…";
          statusSpan.style.color = "var(--text-muted)";
        }
        continue;
      }

      const modelSelect = row.querySelector<HTMLSelectElement>(
        `select[data-subagent-profile-model="${profName}"]`,
      );
      if (modelSelect && document.activeElement !== modelSelect) {
        populateModelSelect(modelSelect, profile.model, configuredModel);
      }

      const thinkingSelect = row.querySelector<HTMLSelectElement>(
        `select[data-subagent-profile-thinking="${profName}"]`,
      );
      if (thinkingSelect && document.activeElement !== thinkingSelect) {
        thinkingSelect.value = configuredThinking || "";
      }
      continue;
    }

    row = document.createElement("div");
    row.className = "pi-enh-subagent-row";
    row.setAttribute("data-subagent-row", profName);

    const scopeText =
      profile.scope === "builtin"
        ? "内置"
        : profile.scope === "project"
          ? "项目"
          : "全局";
    const displayName = profile.displayName || profName;
    const desc = profile.description || "无描述";

    const infoCol = document.createElement("div");
    infoCol.className = "pi-enh-subagent-row-info";
    infoCol.innerHTML = `
        <div class="pi-enh-subagent-row-heading">
          <strong class="pi-enh-subagent-row-name">${escapeEnhHtml(displayName)}</strong>
          <span class="pi-enh-subagent-row-scope">${escapeEnhHtml(scopeText)}</span>
          ${profile.model ? `<span class="pi-enh-subagent-row-default" title="Profile 自身默认模型: ${escapeEnhHtml(profile.model)}">(默认: ${escapeEnhHtml(profile.model)})</span>` : ""}
        </div>
        <span class="pi-enh-subagent-row-description" title="${escapeEnhHtml(desc)}">${escapeEnhHtml(desc)}</span>
      `;
    row.appendChild(infoCol);

    const ctrlCol = document.createElement("div");
    ctrlCol.className = "pi-enh-subagent-row-controls";

    const modelLabel = document.createElement("label");
    modelLabel.innerHTML = "<span>模型:</span>";
    const modelSelect = document.createElement("select");
    modelSelect.setAttribute("data-subagent-profile-model", profName);
    modelSelect.setAttribute("aria-label", `${displayName} 模型`);
    populateModelSelect(modelSelect, profile.model, configuredModel);
    modelLabel.appendChild(modelSelect);
    ctrlCol.appendChild(modelLabel);

    const thinkingLabel = document.createElement("label");
    thinkingLabel.innerHTML = "<span>思考:</span>";
    const thinkingSelect = document.createElement("select");
    thinkingSelect.setAttribute("data-subagent-profile-thinking", profName);
    thinkingSelect.setAttribute("aria-label", `${displayName} 思考深度`);
    for (const lvl of SUBAGENT_THINKING_LEVELS) {
      const opt = document.createElement("option");
      opt.value = lvl.value;
      opt.textContent = lvl.label;
      if (lvl.value === configuredThinking) opt.selected = true;
      thinkingSelect.appendChild(opt);
    }
    thinkingLabel.appendChild(thinkingSelect);
    ctrlCol.appendChild(thinkingLabel);

    const statusSpan = document.createElement("span");
    statusSpan.setAttribute("data-subagent-row-status", profName);
    statusSpan.className = "pi-enh-subagent-row-status";
    if (isSaving) statusSpan.textContent = "保存中…";
    ctrlCol.appendChild(statusSpan);

    row.appendChild(ctrlCol);
    matrixBody.appendChild(row);
  }

  if (statusNode) {
    const warnings: string[] = [];
    if (state.settingsError) warnings.push("服务端设置读取失败(已保留已有配置)");
    if (state.profilesError) warnings.push("子 Agent profiles 更新失败");
    if (state.modelsError) warnings.push("模型列表加载失败");

    if (warnings.length > 0) {
      statusNode.textContent = warnings.join("；") + "。";
    } else if (state.loading) {
      statusNode.textContent = "已加载子 Agent profiles；正在读取最新模型配置…";
    } else {
      statusNode.textContent =
        "每个子 Agent 独立配置模型与思考深度；单次调用显式参数优先。";
    }
  }
  syncSubagentModelControlDisabled(control, deps);
}

export async function loadSubagentModelControl(
  control: SubagentControlElement | null,
  state: SubagentModelControlState | null,
  deps: SubagentControlDeps = {},
): Promise<void> {
  if (!control || !state) return;
  try {
    state.controller?.abort();
  } catch {
    // Ignore abort error.
  }
  const token = (state.requestToken || 0) + 1;
  state.requestToken = token;
  state.loading = true;
  state.settingsError = null;
  state.modelsError = null;
  state.profilesError = null;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  state.controller = controller;
  renderSubagentModelControl(control, state, deps);

  const sessionId =
    deps.getCurrentSessionId?.() ||
    new URLSearchParams(window.location.search).get("session") ||
    "";
  const isCurrent = () =>
    control.isConnected &&
    control.__piEnhSubagentModelState === state &&
    state.requestToken === token;

  if (!state.cwd && sessionId) {
    try {
      const sessionData = (await fetchSubagentJson(
        `/api/sessions/${encodeURIComponent(sessionId)}?tree=summary&tail=1&deferThinking=1&deferMedia=1`,
        { signal: controller?.signal, timeoutMs: SUBAGENT_SETTINGS_TIMEOUT_MS },
      )) as { info?: { cwd?: string } };
      if (!isCurrent()) return;
      state.cwd = normalizeSubagentCwd(sessionData?.info?.cwd);
      if (!state.cwd) state.profilesError = new Error("当前会话工作目录无效");
    } catch (error) {
      if (!isCurrent()) return;
      state.profilesError = error instanceof Error ? error : new Error(String(error));
    }
  }

  const settingsPromise = fetchSubagentJson("/api/subagents/settings", {
    signal: controller?.signal,
    timeoutMs: SUBAGENT_SETTINGS_TIMEOUT_MS,
  })
    .then((data) => {
      if (!isCurrent()) return;
      if (data.subagentOverrides && typeof data.subagentOverrides === "object") {
        const nextOverrides = {
          ...(data.subagentOverrides as Record<string, { model?: string; thinking?: string }>),
        };
        if (state.savingProfiles && state.savingProfiles.size > 0 && state.overrides) {
          for (const savingProf of state.savingProfiles) {
            if (state.overrides[savingProf] !== undefined) {
              nextOverrides[savingProf] = state.overrides[savingProf];
            }
          }
        }
        state.overrides = nextOverrides;
      }
      state.globalModel = normalizeSubagentModel(data?.subagentModel);
      state.settingsLoaded = true;
      state.settingsError = null;
      renderSubagentModelControl(control, state, deps);
    })
    .catch((err) => {
      if (!isCurrent()) return;
      state.settingsError = err instanceof Error ? err : new Error(String(err));
      renderSubagentModelControl(control, state, deps);
    });

  const profilesPromise = (
    state.profilesError && !state.cwd
      ? Promise.reject(state.profilesError)
      : state.cwd
        ? fetchSubagentJson(
            `/api/subagents/profiles?cwd=${encodeURIComponent(state.cwd)}`,
            { signal: controller?.signal, timeoutMs: SUBAGENT_PROFILES_TIMEOUT_MS },
          )
        : Promise.resolve({ profiles: [] })
  )
    .then((data) => {
      if (!isCurrent()) return;
      if (Array.isArray(data?.profiles)) {
        state.profiles = data.profiles as SubagentModelControlState["profiles"];
        state.profilesLoaded = true;
        state.profilesError = null;
      } else {
        state.profilesError = new Error("子 Agent profiles 格式无效");
      }
      renderSubagentModelControl(control, state, deps);
    })
    .catch((err) => {
      if (!isCurrent()) return;
      state.profilesError = err instanceof Error ? err : new Error(String(err));
      renderSubagentModelControl(control, state, deps);
    });

  const modelsPromise = (
    state.cwd
      ? fetchSubagentJson(`/api/models?cwd=${encodeURIComponent(state.cwd)}`, {
          signal: controller?.signal,
          timeoutMs: SUBAGENT_MODELS_TIMEOUT_MS,
        })
      : Promise.resolve({ modelList: [], modelError: null } as Record<string, unknown>)
  )
    .then((data) => {
      if (!isCurrent()) return;
      if (Array.isArray(data?.modelList)) {
        state.models = data.modelList as SubagentModelControlState["models"];
        state.modelsLoaded = true;
        state.modelsError = data.modelError ? new Error(String(data.modelError)) : null;
      } else {
        state.modelsError = new Error("可用模型列表格式无效");
      }
      renderSubagentModelControl(control, state, deps);
    })
    .catch((err) => {
      if (!isCurrent()) return;
      state.modelsError = err instanceof Error ? err : new Error(String(err));
      renderSubagentModelControl(control, state, deps);
    });

  try {
    await Promise.allSettled([settingsPromise, profilesPromise, modelsPromise]);
  } finally {
    if (isCurrent()) {
      state.loading = false;
      if (state.controller === controller) state.controller = null;
      renderSubagentModelControl(control, state, deps);
    }
  }
}

export async function saveSubagentProfileOverride(
  control: SubagentControlElement | null,
  state: SubagentModelControlState | null,
  profileName: string,
  deps: SubagentControlDeps = {},
): Promise<void> {
  if (!control || !state || !state.settingsLoaded || !profileName) return;
  const profKey = profileName.toLowerCase();
  const modelSelect = control.querySelector<HTMLSelectElement>(
    `select[data-subagent-profile-model="${profileName}"]`,
  );
  const thinkingSelect = control.querySelector<HTMLSelectElement>(
    `select[data-subagent-profile-thinking="${profileName}"]`,
  );
  if (!modelSelect || !thinkingSelect) return;

  const rawModel = String(modelSelect.value || "");
  if (rawModel === SUBAGENT_MODEL_UNAVAILABLE_VALUE) return;
  const nextModel = normalizeSubagentModel(rawModel);
  const nextThinking = normalizeSubagentThinking(thinkingSelect.value);

  const prevOverride = state.overrides?.[profKey] || {};
  const prevModel = normalizeSubagentModel(prevOverride.model);
  const prevThinking = normalizeSubagentThinking(prevOverride.thinking);

  if (nextModel === prevModel && nextThinking === prevThinking) return;

  if (!state.savingProfiles) state.savingProfiles = new Set();
  state.savingProfiles.add(profKey);

  const statusNode = control.querySelector<HTMLElement>(
    `[data-subagent-row-status="${profileName}"]`,
  );
  if (statusNode) {
    statusNode.textContent = "保存中…";
    statusNode.style.color = "var(--text-muted)";
  }
  syncSubagentModelControlDisabled(control, deps);

  try {
    const data = await fetchSubagentJson("/api/subagents/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profileOverride: {
          profile: profileName,
          model: nextModel,
          thinking: nextThinking,
        },
      }),
      timeoutMs: SUBAGENT_SETTINGS_TIMEOUT_MS,
    });

    if (!control.isConnected || control.__piEnhSubagentModelState !== state) return;

    state.overrides =
      data.subagentOverrides && typeof data.subagentOverrides === "object"
        ? (data.subagentOverrides as SubagentModelControlState["overrides"])
        : state.overrides || {};

    state.savingProfiles.delete(profKey);
    if (statusNode) {
      statusNode.textContent = "✓ 已存";
      statusNode.style.color = "#22c55e";
      setTimeout(() => {
        if (control.isConnected && statusNode.textContent === "✓ 已存") {
          statusNode.textContent = "";
        }
      }, 2500);
    }
    syncSubagentModelControlDisabled(control, deps);
    deps.showToast?.(`子 Agent [${profileName}] 配置已保存`);
  } catch (error) {
    if (!control.isConnected || control.__piEnhSubagentModelState !== state) return;
    console.warn(`[Agent Web Plus Enhancements] 保存子 Agent ${profileName} 配置失败:`, error);
    state.savingProfiles.delete(profKey);
    modelSelect.value = prevModel || "";
    thinkingSelect.value = prevThinking || "";
    if (statusNode) {
      statusNode.textContent = "失败";
      statusNode.style.color = "#ef4444";
    }
    syncSubagentModelControlDisabled(control, deps);
    deps.showToast?.(`子 Agent [${profileName}] 配置保存失败，请重试`, null, 5000);
  }
}

export function bindSubagentModelControls(
  panel: ParentNode | null | undefined,
  deps: SubagentControlDeps = {},
): void {
  if (!panel) return;
  for (const control of panel.querySelectorAll<SubagentControlElement>(
    "[data-subagent-model-control]",
  )) {
    const state: SubagentModelControlState = {
      cwd: deps.getActiveSubagentCwd?.() || "",
      profiles: [],
      models: [],
      overrides: {},
      globalModel: null,
      loading: false,
      savingProfiles: new Set(),
      settingsLoaded: false,
      profilesLoaded: false,
      modelsLoaded: false,
      settingsError: null,
      modelsError: null,
      profilesError: null,
      requestToken: 0,
      controller: null,
    };
    control.__piEnhSubagentModelState = state;
    const reload = control.querySelector("[data-subagent-model-reload]");
    reload?.addEventListener("click", () => {
      if (!state.loading && (!state.savingProfiles || state.savingProfiles.size === 0)) {
        void loadSubagentModelControl(control, state, deps);
      }
    });

    control.addEventListener("change", (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.tagName !== "SELECT") return;
      const profName =
        target.getAttribute("data-subagent-profile-model") ||
        target.getAttribute("data-subagent-profile-thinking");
      if (profName) {
        void saveSubagentProfileOverride(control, state, profName, deps);
      }
    });

    void loadSubagentModelControl(control, state, deps);
  }
}

export async function resolveBridgeSyncUrl(): Promise<string> {
  if (cachedBridgeBaseSyncUrl) return cachedBridgeBaseSyncUrl;
  const hostname =
    (typeof window !== "undefined" && window.location?.hostname) || "127.0.0.1";
  const candidates = [`http://${hostname}:30149`, "http://127.0.0.1:30149"];
  for (const cand of candidates) {
    try {
      const res = await fetch(`${cand}/ping`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        cachedBridgeBaseSyncUrl = cand;
        return cand;
      }
    } catch {
      // Ignore unreachable candidate.
    }
  }
  cachedBridgeBaseSyncUrl = `http://${hostname}:30149`;
  return cachedBridgeBaseSyncUrl;
}

export async function updateSyncCardView(
  card: Element | null,
  rawData: Record<string, unknown> | null,
  deps: CrossDeviceSyncDeps = {},
): Promise<void> {
  if (!card) return;
  const data = rawData as Record<string, any> | null;
  const suiteVer = deps.suiteVersion || "1.15.0";
  const badge = card.querySelector("[data-sync-badge]");
  const sourceDetail = card.querySelector("[data-sync-source-detail]");
  const targetDetail = card.querySelector("[data-sync-target-detail]");
  const windowsDetail = card.querySelector("[data-sync-windows-detail]");
  const macDetail = card.querySelector("[data-sync-mac-detail]");
  const arrow = card.querySelector<HTMLElement>("[data-sync-arrow]");
  const syncBtn = card.querySelector<HTMLButtonElement>('[data-sync-action="sync"]');
  const rollbackBtn = card.querySelector<HTMLButtonElement>(
    '[data-sync-action="rollback"]',
  );
  const isColleagueInstance =
    typeof window !== "undefined" && String(window.location?.port) === "30142";

  const colleagueCheckbox = card.querySelector<HTMLInputElement>(
    '[data-sync-target-toggle="colleague"]',
  );
  const windowsCheckbox = card.querySelector<HTMLInputElement>(
    '[data-sync-target-toggle="windows"]',
  );
  const macCheckbox = card.querySelector<HTMLInputElement>(
    '[data-sync-target-toggle="mac"]',
  );

  if (data?.preferences) {
    if (colleagueCheckbox) colleagueCheckbox.checked = data.preferences.colleague !== false;
    if (windowsCheckbox) windowsCheckbox.checked = data.preferences.windows !== false;
    if (macCheckbox) macCheckbox.checked = data.preferences.mac !== false;
  }

  if (!data || !data.ok) {
    if (badge) {
      badge.setAttribute("data-state", "DISCONNECTED");
      badge.textContent = String(data?.message || "同步守护未响应");
    }
    if (sourceDetail) sourceDetail.textContent = "守护未连接";
    if (targetDetail) targetDetail.textContent = "守护未连接";
    if (windowsDetail) windowsDetail.textContent = "守护未连接";
    if (macDetail) macDetail.textContent = "守护未连接";
    if (syncBtn) syncBtn.disabled = true;
    if (rollbackBtn) rollbackBtn.disabled = true;
    return;
  }

  const srcVer = data.sourceVersion ? `v${data.sourceVersion}` : `v${suiteVer}`;
  const srcTime = data.sourceMtime
    ? new Date(data.sourceMtime).toLocaleTimeString()
    : "";

  const colleagueInfo = data.colleague || {
    version: data.targetVersion,
    targetMtime: data.targetMtime,
    isSynced: data.isColleagueSynced !== false,
    backups: data.backups || [],
  };
  const dstVer = colleagueInfo.version ? `v${colleagueInfo.version}` : `v${suiteVer}`;
  const dstTime = colleagueInfo.targetMtime
    ? new Date(colleagueInfo.targetMtime).toLocaleTimeString()
    : "";

  const windowsInfo = data.windows;
  const macInfo = data.mac;

  if (sourceDetail) {
    sourceDetail.textContent = `${srcVer}${srcTime ? ` · ${srcTime}` : ""} · 日常开发源`;
  }
  if (targetDetail) {
    if (data.preferences && !data.preferences.colleague) {
      targetDetail.textContent = `${dstVer}${dstTime ? ` · ${dstTime}` : ""} · 同步已暂停 (未勾选)`;
    } else {
      const synDesc = colleagueInfo.isSynced
        ? isColleagueInstance
          ? "本机已热生效"
          : "自动热生效就绪"
        : "待同步最新改动";
      targetDetail.textContent = `${dstVer}${dstTime ? ` · ${dstTime}` : ""} · ${synDesc}`;
    }
  }
  if (windowsDetail) {
    if (data.preferences && !data.preferences.windows) {
      windowsDetail.textContent = `同步已暂停 (未勾选)${windowsInfo?.online ? "" : " · 设备离线"}`;
    } else if (!windowsInfo || !windowsInfo.online) {
      windowsDetail.textContent = windowsInfo?.error
        ? `离线待机 (${windowsInfo.error}) · 开机自动补齐`
        : "离线待机 · 开机后自动同步";
    } else {
      const winVer = windowsInfo.version ? `v${windowsInfo.version}` : "v未知";
      const winTime = windowsInfo.targetMtime
        ? new Date(windowsInfo.targetMtime).toLocaleTimeString()
        : "";
      const winDesc = windowsInfo.isSynced ? "自动热生效就绪" : "待同步最新改动";
      windowsDetail.textContent = `${winVer}${winTime ? ` · ${winTime}` : ""} · ${winDesc}`;
    }
  }
  if (macDetail) {
    if (data.preferences && !data.preferences.mac) {
      macDetail.textContent = `同步已暂停 (未勾选)${macInfo?.online ? "" : " · 设备离线"}`;
    } else if (!macInfo || !macInfo.online) {
      macDetail.textContent = macInfo?.error
        ? `离线待机 (${macInfo.error}) · 开机自动补齐`
        : "离线待机 · 开机后自动同步";
    } else {
      const macVer = macInfo.version ? `v${macInfo.version}` : "v未知";
      const macTime = macInfo.targetMtime
        ? new Date(macInfo.targetMtime).toLocaleTimeString()
        : "";
      const macDesc = macInfo.isSynced ? "自动热生效就绪" : "待同步最新改动";
      macDetail.textContent = `${macVer}${macTime ? ` · ${macTime}` : ""} · ${macDesc}`;
    }
  }

  const allSynced = Boolean(data.isFullySynced);
  if (badge) {
    if (allSynced) {
      badge.setAttribute("data-state", "SYNCED");
      const disabledCount = data.preferences
        ? [
            !data.preferences.colleague,
            !data.preferences.windows,
            !data.preferences.mac,
          ].filter(Boolean).length
        : 0;
      if (isColleagueInstance) {
        badge.textContent = `已同步 30141 最新插件 (${dstVer}) · 自动守护中`;
      } else if (disabledCount > 0) {
        badge.textContent = `已启用端已对齐 (${srcVer}) · ${disabledCount} 端同步已暂停`;
      } else {
        const winOnline = Boolean(windowsInfo?.online);
        const macOnline = Boolean(macInfo?.online);
        if (winOnline && macOnline) {
          badge.textContent = `四端已完全对齐 (${srcVer}) · 自动守护运行中`;
        } else {
          const offlineList: string[] = [];
          if (!winOnline) offlineList.push("Win");
          if (!macOnline) offlineList.push("Mac");
          badge.textContent = `已在线端已对齐 (${srcVer}) · ${offlineList.join("/")} 待机`;
        }
      }
    } else {
      badge.setAttribute("data-state", "PENDING");
      badge.textContent = "30141 有新改动待同步至各端";
    }
  }

  if (arrow) {
    arrow.textContent = "➔";
    arrow.title =
      "单向流转：群晖 30141 开发源 ➔ 群晖 30142 同事端 & Windows 本地端 & MacBook 本地端";
  }

  if (syncBtn) {
    if (isColleagueInstance) {
      syncBtn.disabled = false;
      syncBtn.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M23 4v6h-6M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>检查 30141 最新更新';
      syncBtn.title = "从 30141 获取最新增强插件并热生效";
    } else {
      syncBtn.disabled = allSynced;
      syncBtn.innerHTML = allSynced
        ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>各已启用端已对齐'
        : '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>立即同步至各端';
    }
  }

  if (rollbackBtn) {
    const hasBackups30142 =
      data.backups?.length > 0 || colleagueInfo.backups?.length > 0;
    const hasBackupsWin = windowsInfo?.backups?.length > 0;
    const hasBackupsMac = macInfo?.backups?.length > 0;
    rollbackBtn.disabled = !hasBackups30142 && !hasBackupsWin && !hasBackupsMac;
    rollbackBtn.title = "一键回滚 30142、Windows 或 MacBook 至最近历史快照";
  }
}

export async function fetchSyncStatus(
  card: Element | null,
  force = false,
  deps: CrossDeviceSyncDeps = {},
): Promise<unknown> {
  try {
    const bridgeUrl = await resolveBridgeSyncUrl();
    const query = force ? "?refresh=1" : "";
    const res = await fetch(`${bridgeUrl}/sync/status${query}`, {
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json()) as Record<string, unknown>;
    await updateSyncCardView(card, data, deps);
    return data;
  } catch {
    await updateSyncCardView(card, { ok: false, message: "同步服务不可达" }, deps);
    return null;
  }
}

export function initCrossDeviceSyncController(
  card: Element | null,
  deps: CrossDeviceSyncDeps = {},
): void {
  if (!card) return;
  void fetchSyncStatus(card, false, deps);

  card.querySelectorAll<HTMLInputElement>("[data-sync-target-toggle]").forEach((toggle) => {
    toggle.addEventListener("change", async () => {
      const target = toggle.getAttribute("data-sync-target-toggle") || "";
      const enabled = toggle.checked;
      const prev = !enabled;
      const targetNames: Record<string, string> = {
        colleague: "30142 同事端",
        windows: "Windows 本地端",
        mac: "MacBook 本地端",
      };
      const label = targetNames[target] || target;
      toggle.disabled = true;

      try {
        const bridgeUrl = await resolveBridgeSyncUrl();
        const res = await fetch(`${bridgeUrl}/sync/preferences`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target, enabled }),
          signal: AbortSignal.timeout(10000),
        });
        const result = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !result.ok) {
          toggle.checked = prev;
          deps.showToast?.(`设置保存失败: ${result?.error || "请求未成功"}`, null, 4000);
        } else {
          deps.showToast?.(
            `${label} 自动同步已${enabled ? "开启（正在补齐最新改动）" : "暂停"}`,
          );
          await fetchSyncStatus(card, true, deps);
        }
      } catch (err) {
        toggle.checked = prev;
        const msg = err instanceof Error ? err.message : String(err);
        deps.showToast?.(`更新设置异常: ${msg}`, null, 4000);
      } finally {
        toggle.disabled = false;
      }
    });
  });

  card.querySelector('[data-sync-action="refresh"]')?.addEventListener("click", () => {
    void fetchSyncStatus(card, true, deps);
    deps.showToast?.("已刷新 30141、30142、Windows 与 Mac 对齐状态");
  });

  card.querySelector('[data-sync-action="sync"]')?.addEventListener("click", async () => {
    const syncBtn = card.querySelector<HTMLButtonElement>('[data-sync-action="sync"]');
    if (syncBtn) syncBtn.disabled = true;
    deps.showToast?.("正在将 30141 最新插件同步至各启用端并热生效…", null, 4000);
    try {
      const bridgeUrl = await resolveBridgeSyncUrl();
      const res = await fetch(`${bridgeUrl}/sync/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "all" }),
        signal: AbortSignal.timeout(25000),
      });
      const result = (await res.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (result.ok) {
        deps.showToast?.(result.message || "已成功同步至目标端！", null, 3500);
        await fetchSyncStatus(card, true, deps);
        deps.getReloadFn?.()?.();
      } else {
        deps.showToast?.(
          `同步失败: ${result.message || result.error || "未知错误"}`,
          null,
          5000,
        );
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      deps.showToast?.(`同步异常: ${msg}`, null, 5000);
    } finally {
      if (syncBtn) syncBtn.disabled = false;
    }
  });

  card.querySelector('[data-sync-action="rollback"]')?.addEventListener("click", async () => {
    const targetChoice = prompt(
      "请选择要回滚的目标端：\n输入 1: 回滚 30142 同事端\n输入 2: 回滚 Windows 本地端\n输入 3: 回滚 MacBook 本地端",
      "1",
    );
    if (!targetChoice) return;
    let target = "30142";
    let targetName = "30142 同事端";
    if (targetChoice.trim() === "2") {
      target = "windows";
      targetName = "Windows 本地端";
    } else if (targetChoice.trim() === "3") {
      target = "mac";
      targetName = "MacBook 本地端";
    }
    deps.showToast?.(`正在执行 ${targetName} 版本回滚…`, null, 4000);
    try {
      const bridgeUrl = await resolveBridgeSyncUrl();
      const res = await fetch(`${bridgeUrl}/sync/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
        signal: AbortSignal.timeout(20000),
      });
      const result = (await res.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (result.ok) {
        deps.showToast?.(
          result.message || `回滚成功！${targetName} 已恢复上一版本快照`,
          null,
          3500,
        );
        await fetchSyncStatus(card, true, deps);
        deps.getReloadFn?.()?.();
      } else {
        deps.showToast?.(
          `回滚失败: ${result.message || result.error || "未知错误"}`,
          null,
          5000,
        );
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      deps.showToast?.(`回滚异常: ${msg}`, null, 5000);
    }
  });
}

export function installNativeEnhancementsPanelHelpers(): NativeEnhancementsPanelHelpersApi | null {
  const api: NativeEnhancementsPanelHelpersApi = {
    quickActionsSyncLabel,
    renderQuickActionsEditorBody,
    renderQuickActionsEditor,
    refreshQuickActionsEditorDom,
    fetchSubagentJson,
    syncSubagentModelControlDisabled,
    renderSubagentModelControl,
    loadSubagentModelControl,
    saveSubagentProfileOverride,
    bindSubagentModelControls,
    resolveBridgeSyncUrl,
    updateSyncCardView,
    fetchSyncStatus,
    initCrossDeviceSyncController,
  };
  if (typeof window !== "undefined") {
    (window as unknown as Record<string, unknown>).__PI_ENH_PANEL_HELPERS__ = api;
  }
  return api;
}
