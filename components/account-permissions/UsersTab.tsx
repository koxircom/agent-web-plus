"use client";

import { useMemo, useState, type FormEvent } from "react";
import { ConfigButton, ConfigSwitch } from "../SettingsUi";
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
  users: AccountUserRow[];
  groups: PermissionGroupRecord[];
  knowledgeCatalog: readonly KnowledgeScopeDefinition[];
  availableModels: readonly SelectableModelOption[];
  availableSkills: readonly SelectableSkillOption[];
  currentUserId: string | null;
  busy: boolean;
  onAction: (payload: Record<string, unknown>, okMessage: string) => Promise<boolean>;
}

export function UsersTab({
  users,
  groups,
  knowledgeCatalog,
  availableModels,
  availableSkills,
  currentUserId,
  busy,
  onAction,
}: Props) {
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  // Create form state
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<"admin" | "member">("member");
  const [newDepartment, setNewDepartment] = useState("");
  const [newExternalAccount, setNewExternalAccount] = useState("");
  const [newDefaultCwd, setNewDefaultCwd] = useState("");
  const [newGroupIds, setNewGroupIds] = useState<string[]>([]);
  const [newAllowedRootsText, setNewAllowedRootsText] = useState("");
  const [newAllowedModels, setNewAllowedModels] = useState<string[]>([]);
  const [newAllowedSkills, setNewAllowedSkills] = useState<string[]>([]);
  const [newKnowledgeScopes, setNewKnowledgeScopes] = useState<string[]>(["public", "personal"]);
  const [newPermissions, setNewPermissions] = useState<WebUserFeaturePermissions>({ ...DEFAULT_MEMBER_FEATURE_PERMISSIONS });
  const [newPersonalRules, setNewPersonalRules] = useState("");

  // Edit form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [editRole, setEditRole] = useState<"admin" | "member">("member");
  const [editDepartment, setEditDepartment] = useState("");
  const [editExternalAccount, setEditExternalAccount] = useState("");
  const [editDefaultCwd, setEditDefaultCwd] = useState("");
  const [editGroupIds, setEditGroupIds] = useState<string[]>([]);
  const [editAllowedRootsText, setEditAllowedRootsText] = useState("");
  const [editAllowedModels, setEditAllowedModels] = useState<string[]>([]);
  const [editAllowedSkills, setEditAllowedSkills] = useState<string[]>([]);
  const [editKnowledgeScopes, setEditKnowledgeScopes] = useState<string[]>([]);
  const [editPermissions, setEditPermissions] = useState<WebUserFeaturePermissions>({ ...DEFAULT_MEMBER_FEATURE_PERMISSIONS });
  const [editPersonalRules, setEditPersonalRules] = useState("");

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) =>
      u.username.toLowerCase().includes(q)
      || u.displayName.toLowerCase().includes(q)
      || (u.department || "").toLowerCase().includes(q)
      || (u.externalAccount || "").toLowerCase().includes(q),
    );
  }, [users, search]);

  const toggleGroupSelection = (list: string[], id: string, checked: boolean) => {
    const next = new Set(list);
    if (checked) next.add(id);
    else next.delete(id);
    return Array.from(next);
  };

  const applyGroupsPreviewPermissions = (selectedIds: string[]): WebUserFeaturePermissions => {
    if (selectedIds.length === 0) return { ...DEFAULT_MEMBER_FEATURE_PERMISSIONS };
    const matched = groups.filter((g) => selectedIds.includes(g.id));
    const next = { ...DEFAULT_MEMBER_FEATURE_PERMISSIONS };
    for (const { key } of FEATURE_PERMISSION_LABELS) {
      next[key] = matched.some((g) => Boolean(g.permissions?.[key]));
    }
    return next;
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await onAction(
      {
        action: "create",
        username: newUsername.trim(),
        displayName: newDisplayName.trim() || newUsername.trim(),
        password: newPassword,
        role: newRole,
        department: newDepartment.trim(),
        externalAccount: newExternalAccount.trim(),
        defaultCwd: newDefaultCwd.trim(),
        groupIds: newRole === "member" ? newGroupIds : [],
        allowedRoots: parseMultilineList(newAllowedRootsText),
        allowedModels: newRole === "member" ? newAllowedModels : [],
        allowedSkills: newRole === "member" ? newAllowedSkills : [],
        knowledgeScopes: newRole === "member" ? newKnowledgeScopes : [],
        permissions: newRole === "member" ? newPermissions : {},
        personalPromptRules: newPersonalRules.trim(),
      },
      `已创建账号 ${newUsername.trim().toLowerCase()}`,
    );
    if (ok) {
      setNewUsername("");
      setNewDisplayName("");
      setNewPassword("");
      setNewDepartment("");
      setNewExternalAccount("");
      setNewDefaultCwd("");
      setNewGroupIds([]);
      setNewAllowedRootsText("");
      setNewAllowedModels([]);
      setNewAllowedSkills([]);
      setNewKnowledgeScopes(["public", "personal"]);
      setNewPermissions({ ...DEFAULT_MEMBER_FEATURE_PERMISSIONS });
      setNewPersonalRules("");
      setShowCreate(false);
    }
  };

  const startEdit = (user: AccountUserRow) => {
    setEditingId(user.id);
    setEditDisplayName(user.displayName);
    setEditPassword("");
    setEditRole(user.role);
    setEditDepartment(user.department || "");
    setEditExternalAccount(user.externalAccount || "");
    setEditDefaultCwd(user.defaultCwd || "");
    setEditGroupIds([...(user.groupIds || [])]);
    setEditAllowedRootsText((user.allowedRoots || []).join("\n"));
    setEditAllowedModels([...(user.allowedModels || [])]);
    setEditAllowedSkills([...(user.allowedSkills || [])]);
    setEditKnowledgeScopes([...(user.effectivePermissions?.knowledgeScopes || user.knowledgeScopes || ["public", "personal"])]);
    setEditPermissions({ ...(user.effectivePermissions?.permissions || DEFAULT_MEMBER_FEATURE_PERMISSIONS) });
    setEditPersonalRules(user.personalPromptRules || "");
  };

  const handleSaveEdit = async (id: string) => {
    const ok = await onAction(
      {
        action: "update",
        id,
        displayName: editDisplayName.trim(),
        ...(editPassword ? { password: editPassword } : {}),
        role: editRole,
        department: editDepartment.trim(),
        externalAccount: editExternalAccount.trim(),
        defaultCwd: editDefaultCwd.trim(),
        groupIds: editRole === "member" ? editGroupIds : [],
        allowedRoots: parseMultilineList(editAllowedRootsText),
        allowedModels: editRole === "member" ? editAllowedModels : [],
        allowedSkills: editRole === "member" ? editAllowedSkills : [],
        knowledgeScopes: editRole === "member" ? editKnowledgeScopes : [],
        permissions: editRole === "member" ? editPermissions : {},
        personalPromptRules: editPersonalRules.trim(),
      },
      "账号权限配置已保存",
    );
    if (ok) setEditingId(null);
  };

  return (
    <div className="account-tab-stack">
      <div className="account-toolbar">
        <input
          type="search"
          className="settings-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索用户名、姓名、部门或 Odoo 账号..."
          style={{ maxWidth: 320 }}
        />
        <ConfigButton variant="primary" size="small" onClick={() => setShowCreate((v) => !v)}>
          {showCreate ? "收起新增表单" : "+ 新增账号"}
        </ConfigButton>
      </div>

      {showCreate && (
        <form className="account-card account-form-card" onSubmit={(e) => void handleCreate(e)}>
          <div className="account-card-title">新增账号与岗位授权</div>
          <div className="account-grid-3">
            <input type="text" className="settings-input" placeholder="用户名（如 haiqin）" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} required />
            <input type="text" className="settings-input" placeholder="显示姓名（如 海琴）" value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} />
            <input type="password" className="settings-input" placeholder="登录密码（至少 6 位）" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={6} />
          </div>
          <div className="account-grid-3">
            <select className="settings-input" value={newRole} onChange={(e) => setNewRole(e.target.value as "admin" | "member")}>
              <option value="member">普通成员（按权限隔离）</option>
              <option value="admin">管理员（全量权限）</option>
            </select>
            <input type="text" className="settings-input" placeholder="岗位 / 部门（如 销售部）" value={newDepartment} onChange={(e) => setNewDepartment(e.target.value)} />
            <input type="text" className="settings-input" placeholder="关联 Odoo 账号（可选）" value={newExternalAccount} onChange={(e) => setNewExternalAccount(e.target.value)} />
          </div>
          <input type="text" className="settings-input" placeholder="默认工作区目录（如 /workspace/work/sales）" value={newDefaultCwd} onChange={(e) => setNewDefaultCwd(e.target.value)} />

          {newRole === "member" && groups.length > 0 && (
            <div className="account-perm-block">
              <div className="account-perm-block-title">分配权限组（可多选，自动继承岗位能力、知识层级与 Skills 白名单）</div>
              <div className="account-perm-chip-grid">
                {groups.map((g) => {
                  const checked = newGroupIds.includes(g.id);
                  return (
                    <label key={g.id} className={`account-perm-check${checked ? " is-checked" : ""}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const nextIds = toggleGroupSelection(newGroupIds, g.id, e.target.checked);
                          setNewGroupIds(nextIds);
                          setNewPermissions(applyGroupsPreviewPermissions(nextIds));
                        }}
                      />
                      <span>{g.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <PermissionEditorFields
            isAdminTarget={newRole === "admin"}
            knowledgeCatalog={knowledgeCatalog}
            selectedKnowledgeScopes={newKnowledgeScopes}
            onChangeKnowledgeScopes={setNewKnowledgeScopes}
            permissions={newPermissions}
            onTogglePermission={(k: WebUserPermissionKey, val: boolean) => setNewPermissions((p) => ({ ...p, [k]: val }))}
            allowedModels={newAllowedModels}
            onChangeAllowedModels={setNewAllowedModels}
            allowedSkills={newAllowedSkills}
            onChangeAllowedSkills={setNewAllowedSkills}
            allowedRootsText={newAllowedRootsText}
            onChangeAllowedRootsText={setNewAllowedRootsText}
            availableModels={availableModels}
            availableSkills={availableSkills}
          />

          <textarea
            rows={2}
            className="settings-input"
            value={newPersonalRules}
            onChange={(e) => setNewPersonalRules(e.target.value)}
            placeholder="个人默认工作偏好或岗位规则备注（可选）"
          />

          <div className="account-form-actions">
            <ConfigButton type="button" size="small" onClick={() => setShowCreate(false)}>取消</ConfigButton>
            <ConfigButton type="submit" variant="primary" size="small" disabled={busy || !newUsername.trim() || newPassword.length < 6}>
              创建账号
            </ConfigButton>
          </div>
        </form>
      )}

      {filteredUsers.length === 0 ? (
        <div className="account-empty-hint">
          当前仅配置了环境变量主管理员（Pi Admin），点击右上角「+ 新增账号」即可为团队成员分配独立登录账号与岗位权限。
        </div>
      ) : (
        <div className="account-user-list">
          {filteredUsers.map((user) => {
            const isEditing = editingId === user.id;
            const eff = user.effectivePermissions;
            const summaryItems = user.role === "admin"
              ? ["全量权限"]
              : [
                  ...(eff?.groupNames?.length ? eff.groupNames : ["未分组"]),
                  eff?.allModels ? "全模型" : `${eff?.allowedModels.length || 0} 个模型`,
                  eff?.allSkills ? "全技能" : `${eff?.allowedSkills.length || 0} 项技能`,
                  eff?.permissions.allowTerminal ? "可开终端" : "禁终端",
                  eff?.permissions.allowWriteTools ? "可写工具" : "只读工具",
                ];

            return (
              <div key={user.id} className="account-card account-user-row">
                <div className="account-user-header">
                  <div className="account-user-main">
                    <span className={`account-avatar${user.role === "admin" ? " is-admin" : ""}`}>
                      {(user.displayName || user.username)[0]?.toUpperCase() || "U"}
                    </span>
                    <div className="account-user-meta">
                      <div className="account-user-title-line">
                        <strong>{user.displayName}</strong>
                        <span className="account-username">@{user.username}</span>
                        <span className={`account-role-tag${user.role === "admin" ? " is-admin" : ""}`}>
                          {user.role === "admin" ? "管理员" : "普通成员"}
                        </span>
                        {user.department && <span className="account-meta-tag">{user.department}</span>}
                        {user.externalAccount && <span className="account-meta-tag">Odoo: {user.externalAccount}</span>}
                        {user.disabled && <span className="account-disabled-tag">已停用</span>}
                      </div>
                      <div className="account-user-summary">
                        {summaryItems.join(" · ")}
                        {user.allowedRoots.length > 0 ? ` · 目录: ${user.allowedRoots.join(", ")}` : ""}
                      </div>
                    </div>
                  </div>
                  <div className="account-user-actions">
                    <ConfigSwitch
                      label={`启用 ${user.username}`}
                      checked={!user.disabled}
                      disabled={busy}
                      onChange={(enabled) => void onAction({ action: "update", id: user.id, disabled: !enabled }, enabled ? `已启用 ${user.username}` : `已停用 ${user.username}`)}
                    />
                    <ConfigButton size="small" disabled={busy} onClick={() => (isEditing ? setEditingId(null) : startEdit(user))}>
                      {isEditing ? "收起" : "权限设置"}
                    </ConfigButton>
                    {currentUserId !== user.id && (
                      <ConfigButton size="small" disabled={busy} onClick={() => void onAction({ action: "delete", id: user.id }, `已删除账号 ${user.username}`)}>
                        删除
                      </ConfigButton>
                    )}
                  </div>
                </div>

                {isEditing && (
                  <div className="account-user-edit-body">
                    <div className="account-grid-3">
                      <input type="text" className="settings-input" value={editDisplayName} onChange={(e) => setEditDisplayName(e.target.value)} placeholder="显示名称" />
                      <input type="password" className="settings-input" value={editPassword} onChange={(e) => setEditPassword(e.target.value)} placeholder="重置密码（留空不修改）" />
                      <select className="settings-input" value={editRole} onChange={(e) => setEditRole(e.target.value as "admin" | "member")}>
                        <option value="member">普通成员</option>
                        <option value="admin">管理员</option>
                      </select>
                    </div>
                    <div className="account-grid-3">
                      <input type="text" className="settings-input" value={editDepartment} onChange={(e) => setEditDepartment(e.target.value)} placeholder="岗位 / 部门" />
                      <input type="text" className="settings-input" value={editExternalAccount} onChange={(e) => setEditExternalAccount(e.target.value)} placeholder="关联 Odoo 账号" />
                      <input type="text" className="settings-input" value={editDefaultCwd} onChange={(e) => setEditDefaultCwd(e.target.value)} placeholder="默认工作区目录" />
                    </div>

                    {editRole === "member" && groups.length > 0 && (
                      <div className="account-perm-block">
                        <div className="account-perm-block-title">所属权限组</div>
                        <div className="account-perm-chip-grid">
                          {groups.map((g) => {
                            const checked = editGroupIds.includes(g.id);
                            return (
                              <label key={g.id} className={`account-perm-check${checked ? " is-checked" : ""}`}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const nextIds = toggleGroupSelection(editGroupIds, g.id, e.target.checked);
                                    setEditGroupIds(nextIds);
                                    setEditPermissions(applyGroupsPreviewPermissions(nextIds));
                                  }}
                                />
                                <span>{g.name}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <PermissionEditorFields
                      isAdminTarget={editRole === "admin"}
                      knowledgeCatalog={knowledgeCatalog}
                      selectedKnowledgeScopes={editKnowledgeScopes}
                      onChangeKnowledgeScopes={setEditKnowledgeScopes}
                      permissions={editPermissions}
                      onTogglePermission={(k: WebUserPermissionKey, val: boolean) => setEditPermissions((p) => ({ ...p, [k]: val }))}
                      allowedModels={editAllowedModels}
                      onChangeAllowedModels={setEditAllowedModels}
                      allowedSkills={editAllowedSkills}
                      onChangeAllowedSkills={setEditAllowedSkills}
                      allowedRootsText={editAllowedRootsText}
                      onChangeAllowedRootsText={setEditAllowedRootsText}
                      availableModels={availableModels}
                      availableSkills={availableSkills}
                    />

                    <div className="account-form-actions">
                      <ConfigButton size="small" onClick={() => setEditingId(null)}>取消</ConfigButton>
                      <ConfigButton variant="primary" size="small" disabled={busy} onClick={() => void handleSaveEdit(user.id)}>
                        保存权限修改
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
