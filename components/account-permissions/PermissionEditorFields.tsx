"use client";

import { useMemo, useState } from "react";
import { ConfigButton } from "../SettingsUi";
import {
  DEFAULT_MEMBER_FEATURE_PERMISSIONS,
  FEATURE_PERMISSION_LABELS,
  type KnowledgeScopeDefinition,
  type WebUserFeaturePermissions,
  type WebUserPermissionKey,
  type WebUserPermissionOverrides,
} from "@/lib/web-permissions";
import { parseMultilineList, type SelectableModelOption } from "./types";

function toggleInList(list: string[], id: string, checked: boolean): string[] {
  const next = new Set(list);
  if (checked) next.add(id);
  else next.delete(id);
  return Array.from(next);
}

export function CapabilitiesOverrideSection({
  isAdminTarget,
  groupBaseline,
  overrides,
  onChangeOverrides,
  disabled = false,
}: {
  isAdminTarget: boolean;
  groupBaseline: WebUserFeaturePermissions;
  overrides: WebUserPermissionOverrides;
  onChangeOverrides: (next: WebUserPermissionOverrides) => void;
  disabled?: boolean;
}) {
  const overrideCount = Object.keys(overrides).filter((k) => typeof overrides[k as WebUserPermissionKey] === "boolean").length;

  const setKeyMode = (key: WebUserPermissionKey, mode: "inherit" | "allow" | "deny") => {
    const next: WebUserPermissionOverrides = { ...overrides };
    if (mode === "inherit") delete next[key];
    else if (mode === "allow") next[key] = true;
    else next[key] = false;
    onChangeOverrides(next);
  };

  return (
    <div className="account-perm-block">
      <div className="account-perm-section-head">
        <div>
          <div className="account-perm-block-title">执行能力与工具授权（三态继承控制）</div>
          <div className="account-perm-block-sub">
            {isAdminTarget
              ? "管理员角色固定拥有全部终端、文件读写、Git 与工具执行权限。"
              : "选择「跟随权限组」后，未来调整权限组开关时该成员将自动同步生效；仅特殊需要时做「强制开通」或「强制禁用」。"}
          </div>
        </div>
        {!isAdminTarget && overrideCount > 0 && (
          <ConfigButton
            type="button"
            size="small"
            disabled={disabled}
            onClick={() => onChangeOverrides({})}
          >
            全部恢复跟随权限组 ({overrideCount})
          </ConfigButton>
        )}
      </div>

      <div className="account-tri-grid">
        {FEATURE_PERMISSION_LABELS.map((item) => {
          const baseVal = Boolean(groupBaseline[item.key]);
          const overrideVal = overrides[item.key];
          const currentMode: "inherit" | "allow" | "deny" =
            overrideVal === true ? "allow" : overrideVal === false ? "deny" : "inherit";
          const effectiveVal = isAdminTarget ? true : typeof overrideVal === "boolean" ? overrideVal : baseVal;

          return (
            <div
              key={item.key}
              data-perm-key={item.key}
              className={`account-tri-card${effectiveVal ? " is-effective-on" : ""}${currentMode !== "inherit" ? " is-overridden" : ""}`}
            >
              <div className="account-tri-top">
                <div className="account-tri-title-row">
                  <strong>{item.label}</strong>
                  <span className={`account-cap-pill ${effectiveVal ? "is-on" : "is-off"}`}>
                    生效：{effectiveVal ? "开通" : "禁用"}
                  </span>
                </div>
                <small className="account-tri-desc">{item.description}</small>
                {!isAdminTarget && (
                  <small className="account-tri-baseline">
                    权限组默认：{baseVal ? "开通" : "禁用"}
                    {currentMode !== "inherit" ? " · 已被个人设置覆盖" : " · 当前自动继承"}
                  </small>
                )}
              </div>

              {!isAdminTarget && (
                <div className="account-tri-segmented" role="group" aria-label={item.label}>
                  <button
                    type="button"
                    disabled={disabled}
                    data-tri-option="inherit"
                    className={`account-tri-btn${currentMode === "inherit" ? " is-active" : ""}`}
                    onClick={() => setKeyMode(item.key, "inherit")}
                  >
                    跟随权限组
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    data-tri-option="allow"
                    className={`account-tri-btn is-allow${currentMode === "allow" ? " is-active" : ""}`}
                    onClick={() => setKeyMode(item.key, "allow")}
                  >
                    强制开通
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    data-tri-option="deny"
                    className={`account-tri-btn is-deny${currentMode === "deny" ? " is-active" : ""}`}
                    onClick={() => setKeyMode(item.key, "deny")}
                  >
                    强制禁用
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CapabilitiesSwitchSection({
  permissions,
  onTogglePermission,
  disabled = false,
}: {
  permissions: WebUserFeaturePermissions;
  onTogglePermission: (key: WebUserPermissionKey, value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="account-perm-block">
      <div className="account-perm-block-title">岗位默认执行能力与工具授权</div>
      <div className="account-perm-switch-grid">
        {FEATURE_PERMISSION_LABELS.map((item) => {
          const checked = Boolean(permissions[item.key] ?? DEFAULT_MEMBER_FEATURE_PERMISSIONS[item.key]);
          return (
            <label
              key={item.key}
              className={`account-perm-switch${checked ? " is-checked" : ""}${disabled ? " is-disabled" : ""}`}
              title={item.description}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled}
                onChange={(e) => onTogglePermission(item.key, e.target.checked)}
              />
              <span className="account-perm-switch-text">
                <strong>{item.label}</strong>
                <small>{item.description}</small>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

export function KnowledgeScopesSection({
  isAdminTarget = false,
  knowledgeCatalog,
  selectedKnowledgeScopes,
  inheritedScopes = [],
  onChangeKnowledgeScopes,
  disabled = false,
}: {
  isAdminTarget?: boolean;
  knowledgeCatalog: readonly KnowledgeScopeDefinition[];
  selectedKnowledgeScopes: string[];
  inheritedScopes?: readonly string[];
  onChangeKnowledgeScopes: (next: string[]) => void;
  disabled?: boolean;
}) {
  const inheritedSet = new Set(inheritedScopes);
  return (
    <div className="account-perm-block">
      <div className="account-perm-block-title">四层知识库与经验范围</div>
      <div className="account-perm-chip-grid">
        {knowledgeCatalog.map((scope) => {
          const isInherited = !isAdminTarget && inheritedSet.has(scope.id);
          const isPersonal = selectedKnowledgeScopes.includes(scope.id);
          const checked = isAdminTarget || isInherited || isPersonal;
          const locked = disabled || isAdminTarget || scope.id === "admin" || isInherited;

          return (
            <label
              key={scope.id}
              className={`account-perm-check${checked ? " is-checked" : ""}${locked ? " is-disabled" : ""}`}
              title={isInherited ? `${scope.description}（来自权限组继承）` : scope.description}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={locked}
                onChange={(e) => onChangeKnowledgeScopes(toggleInList(selectedKnowledgeScopes, scope.id, e.target.checked))}
              />
              <span>{scope.label}</span>
              {isInherited && <span className="account-skill-badge is-inherited">继承</span>}
            </label>
          );
        })}
      </div>
    </div>
  );
}

export function ModelsWhitelistSection({
  availableModels,
  allowedModels,
  inheritedModels = [],
  onChangeAllowedModels,
  disabled = false,
}: {
  availableModels: readonly SelectableModelOption[];
  allowedModels: string[];
  inheritedModels?: readonly string[];
  onChangeAllowedModels: (next: string[]) => void;
  disabled?: boolean;
}) {
  const [modelSearch, setModelSearch] = useState("");
  const [showManual, setShowManual] = useState(false);
  const [manualText, setManualText] = useState("");

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return availableModels;
    return availableModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q)
        || (m.name || "").toLowerCase().includes(q)
        || m.provider.toLowerCase().includes(q),
    );
  }, [availableModels, modelSearch]);

  const inheritedSet = new Set(inheritedModels.map((m) => m.toLowerCase()));

  const addManualModels = () => {
    const parsed = parseMultilineList(manualText);
    if (!parsed.length) return;
    onChangeAllowedModels(Array.from(new Set([...allowedModels, ...parsed])));
    setManualText("");
    setShowManual(false);
  };

  return (
    <div className="account-perm-block">
      <div className="account-perm-section-head">
        <div>
          <div className="account-perm-block-title">模型白名单（留空且无权限组限制 = 全模型可用）</div>
          {inheritedModels.length > 0 && (
            <div className="account-perm-block-sub">权限组已继承：{inheritedModels.join(", ")}</div>
          )}
        </div>
        <div className="account-skill-toolbar-actions">
          <ConfigButton type="button" size="small" disabled={disabled} onClick={() => setShowManual((v) => !v)}>
            {showManual ? "收起手动输入" : "+ 手动填写 ID"}
          </ConfigButton>
          {allowedModels.length > 0 && (
            <ConfigButton type="button" size="small" disabled={disabled} onClick={() => onChangeAllowedModels([])}>
              清空
            </ConfigButton>
          )}
        </div>
      </div>

      {availableModels.length > 8 && (
        <input
          type="search"
          className="settings-input"
          value={modelSearch}
          onChange={(e) => setModelSearch(e.target.value)}
          placeholder="筛选模型（如 gpt / claude / gemini / qwen）..."
        />
      )}

      {showManual && (
        <div className="account-skill-manual-bar">
          <input
            type="text"
            className="settings-input account-mono-input"
            value={manualText}
            disabled={disabled}
            onChange={(e) => setManualText(e.target.value)}
            placeholder="填写 provider/id（多个请用逗号分隔）"
          />
          <ConfigButton type="button" size="small" variant="primary" disabled={disabled || !manualText.trim()} onClick={addManualModels}>
            添加
          </ConfigButton>
        </div>
      )}

      {filteredModels.length > 0 && (
        <div className="account-model-grid">
          {filteredModels.map((m) => {
            const isInherited = inheritedSet.has(m.key.toLowerCase()) || inheritedSet.has(m.id.toLowerCase());
            const isPersonal = allowedModels.includes(m.key) || allowedModels.includes(m.id);
            const checked = isInherited || isPersonal;
            return (
              <label
                key={m.key}
                className={`account-perm-mini-card${checked ? " is-checked" : ""}${isInherited && !isPersonal ? " is-disabled" : ""}`}
                title={m.key}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled || (isInherited && !isPersonal)}
                  onChange={(e) => {
                    const cleaned = allowedModels.filter((x) => x !== m.id && x !== m.key);
                    onChangeAllowedModels(e.target.checked ? [...cleaned, m.key] : cleaned);
                  }}
                />
                <span className="account-model-label">{m.name || m.id}</span>
                {isInherited && <span className="account-skill-badge is-inherited">继承</span>}
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function AllowedRootsSection({
  allowedRootsText,
  inheritedRoots = [],
  onChangeAllowedRootsText,
  disabled = false,
}: {
  allowedRootsText: string;
  inheritedRoots?: readonly string[];
  onChangeAllowedRootsText: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="account-perm-block">
      <div className="account-perm-block-title">允许访问的工作区目录白名单（每行或逗号分隔）</div>
      {inheritedRoots.length > 0 && (
        <div className="account-perm-block-sub">权限组已继承目录：{inheritedRoots.join(" · ")}</div>
      )}
      <textarea
        rows={2}
        className="settings-input account-mono-input"
        value={allowedRootsText}
        disabled={disabled}
        onChange={(e) => onChangeAllowedRootsText(e.target.value)}
        placeholder="/workspace/users/username"
      />
    </div>
  );
}
