"use client";

import { useState, type FormEvent } from "react";
import { ConfigButton } from "../SettingsUi";
import {
  DEFAULT_MEMBER_FEATURE_PERMISSIONS,
  FEATURE_PERMISSION_LABELS,
  type WebUserFeaturePermissions,
  type WebUserPermissionKey,
} from "@/lib/web-permissions";
import { PermissionEditorFields } from "./PermissionEditorFields";
import {
  type AccountUserRow,
  type KnowledgeScopeDefinition,
  parseMultilineList,
  type PermissionGroupRecord,
  type SelectableModelOption,
  type SelectableSkillOption,
} from "./types";

interface Props {
  groups: PermissionGroupRecord[];
  users: AccountUserRow[];
  knowledgeCatalog: readonly KnowledgeScopeDefinition[];
  availableModels: readonly SelectableModelOption[];
  availableSkills: readonly SelectableSkillOption[];
  busy: boolean;
  onAction: (payload: Record<string, unknown>, okMessage: string) => Promise<boolean>;
}

export function GroupsTab({
  groups,
  users,
  knowledgeCatalog,
  availableModels,
  availableSkills,
  busy,
  onAction,
}: Props) {
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [rootsText, setRootsText] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [skills, setSkills] = useState<string[]>([]);
  const [scopes, setScopes] = useState<string[]>(["public", "personal"]);
  const [permissions, setPermissions] = useState<WebUserFeaturePermissions>({
    allowTerminal: false,
    allowFileWrite: false,
    allowGit: false,
    allowSkillsView: true,
    allowPersonalMemory: true,
    allowWriteTools: false,
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editRootsText, setEditRootsText] = useState("");
  const [editModels, setEditModels] = useState<string[]>([]);
  const [editSkills, setEditSkills] = useState<string[]>([]);
  const [editScopes, setEditScopes] = useState<string[]>([]);
  const [editPerms, setEditPerms] = useState<WebUserFeaturePermissions>({ ...DEFAULT_MEMBER_FEATURE_PERMISSIONS });

  const startEdit = (g: PermissionGroupRecord) => {
    setEditingId(g.id);
    setEditName(g.name);
    setEditDesc(g.description || "");
    setEditRootsText((g.allowedRoots || []).join("\n"));
    setEditModels([...(g.allowedModels || [])]);
    setEditSkills([...(g.allowedSkills || [])]);
    setEditScopes([...(g.knowledgeScopes || [])]);
    setEditPerms({ ...g.permissions });
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await onAction(
      {
        action: "create_group",
        name: name.trim(),
        description: description.trim(),
        allowedRoots: parseMultilineList(rootsText),
        allowedModels: models,
        allowedSkills: skills,
        knowledgeScopes: scopes,
        permissions,
      },
      `已创建权限组「${name.trim()}」`,
    );
    if (ok) {
      setName("");
      setDescription("");
      setRootsText("");
      setModels([]);
      setSkills([]);
      setScopes(["public", "personal"]);
      setShowCreate(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    const ok = await onAction(
      {
        action: "update_group",
        id,
        name: editName.trim(),
        description: editDesc.trim(),
        allowedRoots: parseMultilineList(editRootsText),
        allowedModels: editModels,
        allowedSkills: editSkills,
        knowledgeScopes: editScopes,
        permissions: editPerms,
      },
      `已更新权限组「${editName.trim()}」`,
    );
    if (ok) setEditingId(null);
  };

  return (
    <div className="account-tab-stack">
      <div className="account-toolbar">
        <div className="account-toolbar-hint">按岗位管理知识层级、Skills、模型与工具授权，账号加入组后自动继承。</div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          <ConfigButton size="small" disabled={busy} onClick={() => void onAction({ action: "apply_preset_groups" }, "已导入销售/采购/生产/财务/研发预设岗位组")}>
            一键导入常用岗位组
          </ConfigButton>
          <ConfigButton variant="primary" size="small" onClick={() => setShowCreate((v) => !v)}>
            {showCreate ? "收起表单" : "+ 新建权限组"}
          </ConfigButton>
        </div>
      </div>

      {showCreate && (
        <form className="account-card account-form-card" onSubmit={(e) => void handleCreate(e)}>
          <div className="account-grid-2">
            <input type="text" className="settings-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="权限组名称（如 售后客服组）" required />
            <input type="text" className="settings-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="岗位说明（可选）" />
          </div>
          <PermissionEditorFields
            knowledgeCatalog={knowledgeCatalog}
            selectedKnowledgeScopes={scopes}
            onChangeKnowledgeScopes={setScopes}
            permissions={permissions}
            onTogglePermission={(k: WebUserPermissionKey, val: boolean) => setPermissions((p) => ({ ...p, [k]: val }))}
            allowedModels={models}
            onChangeAllowedModels={setModels}
            allowedSkills={skills}
            onChangeAllowedSkills={setSkills}
            allowedRootsText={rootsText}
            onChangeAllowedRootsText={setRootsText}
            availableModels={availableModels}
            availableSkills={availableSkills}
          />
          <div className="account-form-actions">
            <ConfigButton size="small" onClick={() => setShowCreate(false)}>取消</ConfigButton>
            <ConfigButton type="submit" variant="primary" size="small" disabled={busy || !name.trim()}>保存权限组</ConfigButton>
          </div>
        </form>
      )}

      {groups.length === 0 ? (
        <div className="account-empty-hint">
          尚未建立权限组。可点击右上角「一键导入常用岗位组」，直接生成与 Open WebUI 一致的销售、采购、生产、财务与研发岗位模板。
        </div>
      ) : (
        <div className="account-user-list">
          {groups.map((g) => {
            const memberCount = users.filter((u) => u.groupIds.includes(g.id)).length;
            const isEditing = editingId === g.id;
            const activePerms = FEATURE_PERMISSION_LABELS.filter((item) => g.permissions?.[item.key]).map((item) => item.label);
            return (
              <div key={g.id} className="account-card account-user-row">
                <div className="account-user-header">
                  <div className="account-user-main">
                    <div className="account-user-meta">
                      <div className="account-user-title-line">
                        <strong>{g.name}</strong>
                        <span className="account-meta-tag">{memberCount} 名成员</span>
                        {g.knowledgeScopes.map((sid) => {
                          const def = knowledgeCatalog.find((k) => k.id === sid);
                          return <span key={sid} className="account-scope-tag">{def?.label || sid}</span>;
                        })}
                      </div>
                      {g.description && <div className="account-user-summary">{g.description}</div>}
                      <div className="account-user-summary">
                        能力：{activePerms.length > 0 ? activePerms.join(" / ") : "纯文本对话（无终端与工具）"}
                        {g.allowedSkills.length > 0 ? ` · 技能(${g.allowedSkills.length}): ${g.allowedSkills.join(", ")}` : " · 技能：未限制"}
                      </div>
                    </div>
                  </div>
                  <div className="account-user-actions">
                    <ConfigButton size="small" disabled={busy} onClick={() => (isEditing ? setEditingId(null) : startEdit(g))}>
                      {isEditing ? "收起" : "编辑"}
                    </ConfigButton>
                    <ConfigButton size="small" disabled={busy} onClick={() => void onAction({ action: "delete_group", id: g.id }, `已删除权限组「${g.name}」`)}>
                      删除
                    </ConfigButton>
                  </div>
                </div>
                {isEditing && (
                  <div className="account-user-edit-body">
                    <div className="account-grid-2">
                      <input type="text" className="settings-input" value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="权限组名称" />
                      <input type="text" className="settings-input" value={editDesc} onChange={(e) => setEditDesc(e.target.value)} placeholder="岗位描述" />
                    </div>
                    <PermissionEditorFields
                      knowledgeCatalog={knowledgeCatalog}
                      selectedKnowledgeScopes={editScopes}
                      onChangeKnowledgeScopes={setEditScopes}
                      permissions={editPerms}
                      onTogglePermission={(k: WebUserPermissionKey, val: boolean) => setEditPerms((p) => ({ ...p, [k]: val }))}
                      allowedModels={editModels}
                      onChangeAllowedModels={setEditModels}
                      allowedSkills={editSkills}
                      onChangeAllowedSkills={setEditSkills}
                      allowedRootsText={editRootsText}
                      onChangeAllowedRootsText={setEditRootsText}
                      availableModels={availableModels}
                      availableSkills={availableSkills}
                    />
                    <div className="account-form-actions">
                      <ConfigButton size="small" onClick={() => setEditingId(null)}>取消</ConfigButton>
                      <ConfigButton variant="primary" size="small" disabled={busy || !editName.trim()} onClick={() => void handleSaveEdit(g.id)}>
                        保存权限组
                      </ConfigButton>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
