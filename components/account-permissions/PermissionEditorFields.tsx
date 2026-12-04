"use client";

import { FEATURE_PERMISSION_LABELS, type WebUserFeaturePermissions, type WebUserPermissionKey } from "@/lib/web-permissions";
import type { KnowledgeScopeDefinition, SelectableModelOption, SelectableSkillOption } from "./types";
import { parseMultilineList } from "./types";

interface Props {
  isAdminTarget?: boolean;
  knowledgeCatalog: readonly KnowledgeScopeDefinition[];
  selectedKnowledgeScopes: string[];
  onChangeKnowledgeScopes: (next: string[]) => void;
  permissions: WebUserFeaturePermissions;
  onTogglePermission: (key: WebUserPermissionKey, next: boolean) => void;
  allowedModels: string[];
  onChangeAllowedModels: (next: string[]) => void;
  allowedSkills: string[];
  onChangeAllowedSkills: (next: string[]) => void;
  allowedRootsText: string;
  onChangeAllowedRootsText: (next: string) => void;
  availableModels: readonly SelectableModelOption[];
  availableSkills: readonly SelectableSkillOption[];
}

export function PermissionEditorFields({
  isAdminTarget = false,
  knowledgeCatalog,
  selectedKnowledgeScopes,
  onChangeKnowledgeScopes,
  permissions,
  onTogglePermission,
  allowedModels,
  onChangeAllowedModels,
  allowedSkills,
  onChangeAllowedSkills,
  allowedRootsText,
  onChangeAllowedRootsText,
  availableModels,
  availableSkills,
}: Props) {
  const toggleInList = (list: string[], value: string, checked: boolean): string[] => {
    const set = new Set(list);
    if (checked) set.add(value);
    else set.delete(value);
    return Array.from(set);
  };

  return (
    <div className="account-perm-editor">
      <div className="account-perm-block">
        <div className="account-perm-block-title">四层知识与规则范围（继承自 Open WebUI 隔离模型）</div>
        <div className="account-perm-chip-grid">
          {knowledgeCatalog.map((scope) => {
            const disabled = isAdminTarget || scope.adminOnly;
            const checked = isAdminTarget ? true : selectedKnowledgeScopes.includes(scope.id);
            return (
              <label
                key={scope.id}
                className={`account-perm-check${checked ? " is-checked" : ""}${disabled ? " is-disabled" : ""}`}
                title={scope.description}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={(e) => onChangeKnowledgeScopes(toggleInList(selectedKnowledgeScopes, scope.id, e.target.checked))}
                />
                <span>{scope.label}</span>
              </label>
            );
          })}
        </div>
      </div>

      <div className="account-perm-block">
        <div className="account-perm-block-title">执行能力与工具授权</div>
        <div className="account-perm-switch-grid">
          {FEATURE_PERMISSION_LABELS.map((item) => {
            const checked = isAdminTarget ? true : permissions[item.key];
            return (
              <label
                key={item.key}
                className={`account-perm-switch${checked ? " is-checked" : ""}${isAdminTarget ? " is-disabled" : ""}`}
                title={item.description}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={isAdminTarget}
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

      {!isAdminTarget && (
        <>
          <div className="account-perm-block">
            <div className="account-perm-block-title">
              允许访问的工作区目录白名单（每行或逗号分隔）
            </div>
            <textarea
              rows={2}
              className="settings-input account-mono-input"
              value={allowedRootsText}
              onChange={(e) => onChangeAllowedRootsText(e.target.value)}
              placeholder="/workspace/work/sales"
            />
          </div>

          <div className="account-perm-two-col">
            <div className="account-perm-block">
              <div className="account-perm-block-title">
                模型白名单（留空 = 不限；点击或填写 provider/id）
              </div>
              {availableModels.length > 0 && (
                <div className="account-perm-picker">
                  {availableModels.slice(0, 24).map((m) => {
                    const checked = allowedModels.includes(m.key) || allowedModels.includes(m.id);
                    return (
                      <label key={m.key} className="account-perm-mini-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const cleaned = allowedModels.filter((x) => x !== m.id && x !== m.key);
                            onChangeAllowedModels(e.target.checked ? [...cleaned, m.key] : cleaned);
                          }}
                        />
                        <span>{m.name || m.id}</span>
                      </label>
                    );
                  })}
                </div>
              )}
              <textarea
                rows={2}
                className="settings-input account-mono-input"
                value={allowedModels.join("\n")}
                onChange={(e) => onChangeAllowedModels(parseMultilineList(e.target.value))}
                placeholder="留空代表继承权限组或全部可用模型"
              />
            </div>

            <div className="account-perm-block">
              <div className="account-perm-block-title">
                技能（Skills）白名单（留空 = 不限）
              </div>
              {availableSkills.length > 0 && (
                <div className="account-perm-picker">
                  {availableSkills.slice(0, 24).map((s) => {
                    const checked = allowedSkills.includes(s.name);
                    return (
                      <label key={s.name} className="account-perm-mini-check" title={s.description || s.name}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => onChangeAllowedSkills(toggleInList(allowedSkills, s.name, e.target.checked))}
                        />
                        <span>{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
              <textarea
                rows={2}
                className="settings-input account-mono-input"
                value={allowedSkills.join("\n")}
                onChange={(e) => onChangeAllowedSkills(parseMultilineList(e.target.value))}
                placeholder="例如：odoo18-customer-quotation-import"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
