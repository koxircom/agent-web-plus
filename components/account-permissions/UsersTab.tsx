"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import { TrashConfirmIconButton } from "../TrashConfirmIconButton";
import { ConfigButton, ConfigSwitch } from "../SettingsUi";
import { ConfigEntityOption, ConfigEntityPicker } from "../ConfigEntityPicker";
import {
  type WebUserPermissionOverrides,
} from "@/lib/web-permissions";
import {
  computeGroupBaselinePermissions,
  computeGroupInheritedModels,
  computeGroupInheritedRoots,
  computeGroupInheritedScopes,
  normalizeSparseOverrides,
} from "@/lib/skill-presets";
import {
  AllowedRootsSection,
  CapabilitiesOverrideSection,
  KnowledgeScopesSection,
  ModelsWhitelistSection,
} from "./PermissionEditorFields";
import { SkillsCardPicker } from "./SkillsCardPicker";
import {
  type AccountUserRow,
  type KnowledgeScopeDefinition,
  parseMultilineList,
  type PermissionGroupRecord,
  type SelectableModelOption,
  type SelectableSkillOption,
} from "./types";

type UserSecondaryTab = "basic" | "capabilities" | "skills" | "knowledge";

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

const USER_SECONDARY_TABS: Array<{ id: UserSecondaryTab; label: string }> = [
  { id: "basic", label: "基础与绑定" },
  { id: "capabilities", label: "岗位与能力" },
  { id: "skills", label: "Skills 技能" },
  { id: "knowledge", label: "知识与偏好" },
];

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
  const [selectedId, setSelectedId] = useState<string | null>(() => users[0]?.id ?? null);
  const [isCreating, setIsCreating] = useState(false);
  const [secondaryTab, setSecondaryTab] = useState<UserSecondaryTab>("basic");

  // Form fields (shared between create & edit detail pane)
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [department, setDepartment] = useState("");
  const [externalAccount, setExternalAccount] = useState("");
  const [defaultCwd, setDefaultCwd] = useState("");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [allowedRootsText, setAllowedRootsText] = useState("");
  const [allowedModels, setAllowedModels] = useState<string[]>([]);
  const [allowedSkills, setAllowedSkills] = useState<string[]>([]);
  const [knowledgeScopes, setKnowledgeScopes] = useState<string[]>(["public", "personal"]);
  const [permissions, setPermissions] = useState<WebUserPermissionOverrides>({});
  const [personalRules, setPersonalRules] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleteConfirm = useInlineConfirm({ disabled: busy });
  const resetDeleteConfirm = deleteConfirm.reset;

  const lastLoadedStampRef = useRef<string>("");

  const loadFromUser = (user: AccountUserRow) => {
    setUsername(user.username);
    setDisplayName(user.displayName);
    setPassword("");
    setRole(user.role);
    setDepartment(user.department || "");
    setExternalAccount(user.externalAccount || "");
    setDefaultCwd(user.defaultCwd || "");
    setGroupIds([...(user.groupIds || [])]);
    setAllowedRootsText((user.allowedRoots || []).join("\n"));
    setAllowedModels([...(user.allowedModels || [])]);
    setAllowedSkills([...(user.allowedSkills || [])]);
    setKnowledgeScopes([...(user.knowledgeScopes || [])]);
    // Always load ONLY sparse personal overrides — never flatten group-inherited effective permissions
    setPermissions(normalizeSparseOverrides(user.permissions));
    setPersonalRules(user.personalPromptRules || "");
  };

  const resetForCreate = () => {
    setIsCreating(true);
    setSecondaryTab("basic");
    setUsername("");
    setDisplayName("");
    setPassword("");
    setRole("member");
    setDepartment("");
    setExternalAccount("");
    setDefaultCwd("");
    setGroupIds([]);
    setAllowedRootsText("");
    setAllowedModels([]);
    setAllowedSkills([]);
    setKnowledgeScopes(["public", "personal"]);
    setPermissions({});
    setPersonalRules("");
  };

  const selectedUser = useMemo(
    () => (isCreating ? null : users.find((u) => u.id === selectedId) ?? users[0] ?? null),
    [users, selectedId, isCreating],
  );

  useEffect(() => {
    resetDeleteConfirm();
  }, [selectedUser?.id, isCreating, resetDeleteConfirm]);

  useEffect(() => {
    if (isCreating) return;
    if (!selectedUser) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (selectedUser.id !== selectedId) {
      setSelectedId(selectedUser.id);
    }
    const stamp = `${selectedUser.id}:${selectedUser.updatedAt}`;
    if (lastLoadedStampRef.current !== stamp) {
      lastLoadedStampRef.current = stamp;
      loadFromUser(selectedUser);
    }
  }, [selectedUser, selectedId, isCreating]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.username.toLowerCase().includes(q)
        || u.displayName.toLowerCase().includes(q)
        || (u.department || "").toLowerCase().includes(q)
        || (u.externalAccount || "").toLowerCase().includes(q)
        || (u.odooBinding?.login || "").toLowerCase().includes(q)
        || (u.odooBinding?.uid ? String(u.odooBinding.uid).includes(q) : false),
    );
  }, [users, search]);

  const assignedGroups = useMemo(
    () => groups.filter((g) => groupIds.includes(g.id)),
    [groups, groupIds],
  );

  const groupBaseline = useMemo(
    () => computeGroupBaselinePermissions(groupIds, groups),
    [groupIds, groups],
  );
  const inheritedRoots = useMemo(() => computeGroupInheritedRoots(groupIds, groups), [groupIds, groups]);
  const inheritedModels = useMemo(() => computeGroupInheritedModels(groupIds, groups), [groupIds, groups]);
  const inheritedScopes = useMemo(() => computeGroupInheritedScopes(groupIds, groups), [groupIds, groups]);

  const isDirty = useMemo(() => {
    if (isCreating) {
      return Boolean(username.trim() || displayName.trim() || password || personalRules.trim() || groupIds.length > 0);
    }
    if (!selectedUser) return false;
    const sameArray = (a: readonly string[], b: readonly string[]) =>
      a.length === b.length && a.every((v, idx) => v === b[idx]);
    const savedOverrides = normalizeSparseOverrides(selectedUser.permissions);
    const curOverrides = normalizeSparseOverrides(permissions);
    return (
      displayName.trim() !== selectedUser.displayName
      || Boolean(password)
      || role !== selectedUser.role
      || department.trim() !== (selectedUser.department || "")
      || externalAccount.trim() !== (selectedUser.externalAccount || "")
      || defaultCwd.trim() !== (selectedUser.defaultCwd || "")
      || !sameArray(groupIds, selectedUser.groupIds || [])
      || !sameArray(parseMultilineList(allowedRootsText), selectedUser.allowedRoots || [])
      || !sameArray(allowedModels, selectedUser.allowedModels || [])
      || !sameArray(allowedSkills, selectedUser.allowedSkills || [])
      || !sameArray(knowledgeScopes, selectedUser.knowledgeScopes || [])
      || JSON.stringify(curOverrides) !== JSON.stringify(savedOverrides)
      || personalRules.trim() !== (selectedUser.personalPromptRules || "").trim()
    );
  }, [
    isCreating,
    selectedUser,
    username,
    displayName,
    password,
    role,
    department,
    externalAccount,
    defaultCwd,
    groupIds,
    allowedRootsText,
    allowedModels,
    allowedSkills,
    knowledgeScopes,
    permissions,
    personalRules,
  ]);

  const toggleGroupSelection = (id: string, checked: boolean) => {
    const next = new Set(groupIds);
    if (checked) next.add(id);
    else next.delete(id);
    setGroupIds(Array.from(next));
  };

  const handleSave = async () => {
    if (isCreating) {
      const ok = await onAction(
        {
          action: "create",
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          password,
          role,
          department: department.trim(),
          externalAccount: externalAccount.trim(),
          defaultCwd: defaultCwd.trim(),
          groupIds: role === "member" ? groupIds : [],
          allowedRoots: parseMultilineList(allowedRootsText),
          allowedModels: role === "member" ? allowedModels : [],
          allowedSkills: role === "member" ? allowedSkills : [],
          knowledgeScopes: role === "member" ? knowledgeScopes : [],
          permissions: role === "member" ? normalizeSparseOverrides(permissions) : {},
          personalPromptRules: personalRules.trim(),
        },
        `已创建账号 ${username.trim().toLowerCase()}`,
      );
      if (ok) {
        setIsCreating(false);
        lastLoadedStampRef.current = "";
      }
      return;
    }

    if (!selectedUser) return;
    const ok = await onAction(
      {
        action: "update",
        id: selectedUser.id,
        displayName: displayName.trim(),
        ...(password ? { password } : {}),
        role,
        department: department.trim(),
        externalAccount: externalAccount.trim(),
        defaultCwd: defaultCwd.trim(),
        groupIds: role === "member" ? groupIds : [],
        allowedRoots: parseMultilineList(allowedRootsText),
        allowedModels: role === "member" ? allowedModels : [],
        allowedSkills: role === "member" ? allowedSkills : [],
        knowledgeScopes: role === "member" ? knowledgeScopes : [],
        permissions: role === "member" ? normalizeSparseOverrides(permissions) : {},
        personalPromptRules: personalRules.trim(),
      },
      `已保存「${displayName.trim() || selectedUser.username}」权限配置`,
    );
    if (ok) {
      setPassword("");
      lastLoadedStampRef.current = "";
    }
  };

  const overrideCount = Object.keys(normalizeSparseOverrides(permissions)).length;
  const effectiveSkillsBadge = useMemo(() => {
    if (role === "admin") return "全技能";
    const groupSkillSet = new Set(assignedGroups.flatMap((g) => g.allowedSkills || []));
    const total = new Set([...groupSkillSet, ...allowedSkills]).size;
    return total > 0 ? `${total} 项` : "不限";
  }, [role, assignedGroups, allowedSkills]);

  return (
    <div className="account-wb-split">
      {/* Top User Dropdown Picker */}
      <ConfigEntityPicker
        pickerId="account-users"
        ariaLabel="账号列表"
        triggerLeading={selectedUser && !isCreating ? (
          <span className={`account-avatar is-sm${selectedUser.role === "admin" ? " is-admin" : ""}`}>
            {(selectedUser.displayName || selectedUser.username).slice(0, 1).toUpperCase()}
          </span>
        ) : undefined}
        triggerLabel={isCreating ? "新增账号" : selectedUser?.displayName}
        triggerSublabel={isCreating ? undefined : selectedUser ? `@${selectedUser.username}` : undefined}
        triggerBadge={isCreating ? undefined : selectedUser ? (
          <>
            <span className={`account-role-tag${selectedUser.role === "admin" ? " is-admin" : ""}`}>
              {selectedUser.role === "admin" ? "管理员" : "成员"}
            </span>
            {selectedUser.disabled && <span className="account-disabled-inline">已停用</span>}
            <span>{users.length}人</span>
          </>
        ) : undefined}
        placeholder={users.length === 0 ? "暂无账号" : "选择或搜索账号"}
        searchable
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="搜索姓名、邮箱、部门或 UID..."
        searchAriaLabel="搜索账号"
        actions={
          <button
            type="button"
            className={`config-entity-picker-action is-primary${isCreating ? " is-active" : ""}`}
            disabled={busy}
            onClick={resetForCreate}
          >
            + 新增账号
          </button>
        }
      >
        {({ close }) => {
          if (filteredUsers.length === 0) {
            return (
              <div className="config-entity-picker-empty">
                未找到匹配账号。点击右侧「+ 新增账号」添加团队成员。
              </div>
            );
          }
          return filteredUsers.map((user) => {
            const eff = user.effectivePermissions;
            const isSelected = !isCreating && selectedUser?.id === user.id;
            const avatarText = (user.displayName || user.username).slice(0, 1).toUpperCase();
            const skillLabel = user.role === "admin"
              ? "全技能"
              : eff?.allSkills
                ? "全技能"
                : `${eff?.allowedSkills?.length || 0} 技能`;
            const groupLabel = eff?.groupNames?.length
              ? `${eff.groupNames.length} 个岗位组`
              : user.role === "admin"
                ? "全量权限"
                : "未分组";
            return (
              <ConfigEntityOption
                key={user.id}
                active={isSelected}
                muted={user.disabled}
                leading={
                  <span className={`account-avatar is-sm${user.role === "admin" ? " is-admin" : ""}`}>
                    {avatarText}
                  </span>
                }
                label={user.displayName}
                sublabel={`@${user.username}${user.odooBinding?.uid ? ` · UID #${user.odooBinding.uid}` : ""} · ${groupLabel} · ${skillLabel}`}
                badge={
                  <>
                    <span className={`account-role-tag${user.role === "admin" ? " is-admin" : ""}`}>
                      {user.role === "admin" ? "管理员" : "成员"}
                    </span>
                    {user.disabled && <span className="account-disabled-inline">已停用</span>}
                  </>
                }
                onSelect={() => {
                  setIsCreating(false);
                  setSelectedId(user.id);
                  lastLoadedStampRef.current = `${user.id}:${user.updatedAt}`;
                  loadFromUser(user);
                  close();
                }}
              />
            );
          });
        }}
      </ConfigEntityPicker>

      {/* Detail Workbench */}
      <section className="account-wb-detail-pane">
        {!isCreating && !selectedUser ? (
          <div className="account-wb-empty-center">
            <div className="account-empty-hint">
              当前暂无成员账号，点击右上角「+ 新增账号」即可创建。
            </div>
          </div>
        ) : (
          <>
            {/* Selected Summary Header */}
            <div className="account-wb-detail-header">
              <div className="account-user-main">
                <span className={`account-avatar${role === "admin" ? " is-admin" : ""}`}>
                  {(displayName || username || "N").slice(0, 1).toUpperCase()}
                </span>
                <div className="account-user-meta">
                  <div className="account-user-title-line">
                    <strong>{isCreating ? (displayName || "新建团队账号") : selectedUser?.displayName}</strong>
                    {!isCreating && selectedUser && (
                      <span className="account-username">@{selectedUser.username}</span>
                    )}
                    <span className={`account-role-tag${role === "admin" ? " is-admin" : ""}`}>
                      {role === "admin" ? "管理员" : "普通成员"}
                    </span>
                    {department && <span className="account-meta-tag">{department}</span>}
                    {!isCreating && selectedUser?.odooBinding && (
                      <span className="account-scope-tag">
                        Odoo: {selectedUser.odooBinding.login} · UID #{selectedUser.odooBinding.uid}
                      </span>
                    )}
                    {!isCreating && selectedUser?.disabled && <span className="account-disabled-tag">已禁用</span>}
                  </div>
                  <div className="account-user-summary">
                    {role === "admin"
                      ? "全工作区、全模型、全技能及终端/读写工具全量权限"
                      : `已绑定 ${assignedGroups.length} 个岗位组 · Skills ${effectiveSkillsBadge} · 个人独立覆盖 ${overrideCount} 项`}
                  </div>
                </div>
              </div>

              {!isCreating && selectedUser && (
                <div className="account-user-actions">
                  {selectedUser.id !== currentUserId && (
                    <>
                      <ConfigSwitch
                        checked={!selectedUser.disabled}
                        disabled={busy}
                        label={selectedUser.disabled ? "启用账号" : "禁用账号"}
                        onChange={(nextEnabled) =>
                          void onAction(
                            { action: "update", id: selectedUser.id, disabled: !nextEnabled },
                            nextEnabled ? "已启用账号" : "已禁用账号",
                          )
                        }
                      />
                      {(() => {
                        const isDeleting = deletingId === selectedUser.id;
                        const isConfirming = deleteConfirm.isConfirming(selectedUser.id);
                        return (
                          <TrashConfirmIconButton
                            data-inline-confirm-id={selectedUser.id}
                            confirming={isConfirming}
                            busy={isDeleting}
                            className={isConfirming || isDeleting ? "is-confirming" : undefined}
                            idleLabel={`删除账号 ${selectedUser.username}`}
                            confirmLabel={`再次点击确认删除账号 ${selectedUser.username}`}
                            busyLabel="正在删除…"
                            disabled={busy || isDeleting}
                            onClick={() => {
                              deleteConfirm.armOrConfirm(selectedUser.id, () => {
                                setDeletingId(selectedUser.id);
                                void onAction(
                                  { action: "delete", id: selectedUser.id },
                                  `已删除账号 ${selectedUser.username}`,
                                )
                                  .then((ok) => {
                                    if (ok) {
                                      setSelectedId(null);
                                      lastLoadedStampRef.current = "";
                                    }
                                  })
                                  .finally(() => {
                                    setDeletingId(null);
                                  });
                              });
                            }}
                          />
                        );
                      })()}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Secondary Tabs (Open WebUI pill segmented bar) */}
            <div className="account-wb-subtabs-wrap">
              <div className="account-wb-subtabs" role="tablist" aria-label="账号配置分区">
                {USER_SECONDARY_TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={secondaryTab === t.id}
                    data-user-subtab={t.id}
                    className={`account-wb-subtab${secondaryTab === t.id ? " is-active" : ""}`}
                    onClick={() => setSecondaryTab(t.id)}
                  >
                    <span>{t.label}</span>
                    {t.id === "skills" && (
                      <span className="account-subtab-badge">{effectiveSkillsBadge}</span>
                    )}
                    {t.id === "capabilities" && role === "member" && overrideCount > 0 && (
                      <span className="account-subtab-badge is-warn">覆盖 {overrideCount}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            {/* Scrollable Detail Tab Body */}
            <div className="account-wb-detail-scroll">
              {secondaryTab === "basic" && (
                <div className="account-wb-tab-panel">
                  <div className="account-section-card">
                    <div className="account-card-title">账号身份与凭据</div>
                    <div className="account-grid-2">
                      {isCreating ? (
                        <label className="account-field">
                          <span>登录用户名 / 邮箱 *</span>
                          <input
                            type="text"
                            className="settings-input"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder="如 user@company.com"
                            required
                          />
                        </label>
                      ) : (
                        <label className="account-field">
                          <span>登录账号（只读）</span>
                          <input type="text" className="settings-input" value={username} disabled />
                        </label>
                      )}
                      <label className="account-field">
                        <span>显示姓名</span>
                        <input
                          type="text"
                          className="settings-input"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder="如 张三"
                        />
                      </label>
                    </div>

                    <div className="account-grid-3">
                      <label className="account-field">
                        <span>{isCreating ? "初始登录密码（≥ 6 位）*" : "重置密码（留空则不改）"}</span>
                        <input
                          type="password"
                          className="settings-input"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder={isCreating ? "至少 6 位字符" : "留空保持原密码"}
                        />
                      </label>
                      <label className="account-field">
                        <span>系统角色</span>
                        <select
                          className="settings-input"
                          value={role}
                          onChange={(e) => setRole(e.target.value as "admin" | "member")}
                        >
                          <option value="member">普通成员（按岗位与权限隔离）</option>
                          <option value="admin">管理员（全量权限）</option>
                        </select>
                      </label>
                      <label className="account-field">
                        <span>岗位 / 部门</span>
                        <input
                          type="text"
                          className="settings-input"
                          value={department}
                          onChange={(e) => setDepartment(e.target.value)}
                          placeholder="如 销售部"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="account-section-card">
                    <div className="account-card-title">业务映射与工作区目录</div>
                    <div className="account-grid-2">
                      <label className="account-field">
                        <span>关联 Odoo / 外部业务账号</span>
                        <input
                          type="text"
                          className="settings-input"
                          value={externalAccount}
                          onChange={(e) => setExternalAccount(e.target.value)}
                          placeholder="如 Odoo login · UID #xx"
                        />
                      </label>
                      <label className="account-field">
                        <span>默认工作区目录</span>
                        <input
                          type="text"
                          className="settings-input account-mono-input"
                          value={defaultCwd}
                          onChange={(e) => setDefaultCwd(e.target.value)}
                          placeholder="/workspace/users/username"
                        />
                      </label>
                    </div>

                    {role === "member" && (
                      <AllowedRootsSection
                        allowedRootsText={allowedRootsText}
                        inheritedRoots={inheritedRoots}
                        onChangeAllowedRootsText={setAllowedRootsText}
                        disabled={busy}
                      />
                    )}
                  </div>

                  {!isCreating && selectedUser?.odooBinding && (
                    <div className="account-card account-odoo-binding-card">
                      <div className="account-odoo-binding-head">
                        <span className="account-status-emerald-dot" aria-hidden="true" />
                        <div className="account-card-title">已绑定的 Odoo 实名身份档案</div>
                      </div>
                      <div className="account-odoo-binding-grid">
                        <span><strong>Odoo 登录名：</strong>{selectedUser.odooBinding.login}</span>
                        <span><strong>Odoo UID：</strong>#{selectedUser.odooBinding.uid}</span>
                        <span><strong>联系人姓名：</strong>{selectedUser.odooBinding.partnerName || "-"}</span>
                        {selectedUser.odooBinding.db && (
                          <span><strong>数据库：</strong>{selectedUser.odooBinding.db}</span>
                        )}
                        {selectedUser.odooBinding.department && (
                          <span><strong>Odoo 部门：</strong>{selectedUser.odooBinding.department}</span>
                        )}
                        {selectedUser.odooBinding.jobTitle && (
                          <span><strong>职位：</strong>{selectedUser.odooBinding.jobTitle}</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {secondaryTab === "capabilities" && (
                <div className="account-wb-tab-panel">
                  {role === "member" && (
                    <div className="account-perm-block">
                      <div className="account-perm-block-title">
                        分配权限组 / 岗位角色（仅调整成员归属，不会覆盖下方“跟随权限组”的开关设置）
                      </div>
                      {groups.length === 0 ? (
                        <div className="account-empty-hint">
                          尚未创建岗位权限组，可先在左侧「权限组与岗位」一键导入或新建岗位组。
                        </div>
                      ) : (
                        <div className="account-perm-chip-grid">
                          {groups.map((g) => {
                            const checked = groupIds.includes(g.id);
                            return (
                              <label
                                key={g.id}
                                className={`account-perm-check${checked ? " is-checked" : ""}`}
                                title={g.description || g.name}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={busy}
                                  onChange={(e) => toggleGroupSelection(g.id, e.target.checked)}
                                />
                                <span>{g.name}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  <CapabilitiesOverrideSection
                    isAdminTarget={role === "admin"}
                    groupBaseline={groupBaseline}
                    overrides={permissions}
                    onChangeOverrides={setPermissions}
                    disabled={busy}
                  />

                  {role === "member" && (
                    <ModelsWhitelistSection
                      availableModels={availableModels}
                      allowedModels={allowedModels}
                      inheritedModels={inheritedModels}
                      onChangeAllowedModels={setAllowedModels}
                      disabled={busy}
                    />
                  )}
                </div>
              )}

              {secondaryTab === "skills" && (
                <div className="account-wb-tab-panel">
                  {role === "admin" ? (
                    <div className="account-empty-hint">
                      管理员角色拥有系统内所有全局及项目 Skills 权限，无需额外配置白名单。
                    </div>
                  ) : (
                    <SkillsCardPicker
                      mode="user"
                      availableSkills={availableSkills}
                      assignedGroups={assignedGroups}
                      selectedSkills={allowedSkills}
                      onChangeSelectedSkills={setAllowedSkills}
                      disabled={busy}
                    />
                  )}
                </div>
              )}

              {secondaryTab === "knowledge" && (
                <div className="account-wb-tab-panel">
                  <KnowledgeScopesSection
                    isAdminTarget={role === "admin"}
                    knowledgeCatalog={knowledgeCatalog}
                    selectedKnowledgeScopes={knowledgeScopes}
                    inheritedScopes={inheritedScopes}
                    onChangeKnowledgeScopes={setKnowledgeScopes}
                    disabled={busy}
                  />

                  <div className="account-perm-block">
                    <div className="account-perm-block-title">个人固定系统规则 / 工作偏好</div>
                    <div className="account-perm-block-sub">
                      每次该成员发起新对话或任务时会自动注入本人提示词上下文（不影响其他账号）。
                    </div>
                    <textarea
                      rows={6}
                      className="settings-input"
                      value={personalRules}
                      disabled={busy}
                      onChange={(e) => setPersonalRules(e.target.value)}
                      placeholder="例如：优先整理可执行核对步骤与业务风险；具体库存/报价数据以本人当前 Odoo 权限查询结果为准..."
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Sticky Fixed Footer */}
            <div className="account-wb-footer">
              <div className="account-wb-footer-status">
                {isDirty ? (
                  <span className="account-dirty-pill">有未保存修改</span>
                ) : (
                  <span className="account-clean-hint">
                    {isCreating ? "填写基础信息与授权后点击右侧按钮创建" : "已同步最新权限配置"}
                  </span>
                )}
              </div>
              <div className="account-wb-footer-actions">
                <ConfigButton
                  type="button"
                  size="small"
                  disabled={busy || (!isCreating && !isDirty)}
                  onClick={() => {
                    if (isCreating) {
                      setIsCreating(false);
                      lastLoadedStampRef.current = "";
                    } else if (selectedUser) {
                      loadFromUser(selectedUser);
                    }
                  }}
                >
                  {isCreating ? "取消新建" : "还原修改"}
                </ConfigButton>
                <ConfigButton
                  type="button"
                  variant="primary"
                  size="small"
                  disabled={
                    busy
                    || (isCreating && (!username.trim() || password.length < 6))
                    || (!isCreating && !isDirty)
                  }
                  onClick={() => void handleSave()}
                >
                  {isCreating ? "创建账号" : "保存权限修改"}
                </ConfigButton>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
