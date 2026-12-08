"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import { ConfigButton } from "../SettingsUi";
import {
  DEFAULT_MEMBER_FEATURE_PERMISSIONS,
  type WebUserFeaturePermissions,
  type WebUserPermissionKey,
} from "@/lib/web-permissions";
import {
  AllowedRootsSection,
  CapabilitiesSwitchSection,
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

type GroupSecondaryTab = "basic" | "skills" | "knowledge";

interface Props {
  groups: PermissionGroupRecord[];
  users: AccountUserRow[];
  knowledgeCatalog: readonly KnowledgeScopeDefinition[];
  availableModels: readonly SelectableModelOption[];
  availableSkills: readonly SelectableSkillOption[];
  busy: boolean;
  onAction: (payload: Record<string, unknown>, okMessage: string) => Promise<boolean>;
}

const GROUP_SECONDARY_TABS: Array<{ id: GroupSecondaryTab; label: string }> = [
  { id: "basic", label: "基础与能力开关" },
  { id: "skills", label: "Skills 白名单" },
  { id: "knowledge", label: "知识与绑定成员" },
];

export function GroupsTab({
  groups,
  users,
  knowledgeCatalog,
  availableModels,
  availableSkills,
  busy,
  onAction,
}: Props) {
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(() => groups[0]?.id ?? null);
  const [isCreating, setIsCreating] = useState(false);
  const [secondaryTab, setSecondaryTab] = useState<GroupSecondaryTab>("basic");

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [rootsText, setRootsText] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [skills, setSkills] = useState<string[]>([]);
  const [scopes, setScopes] = useState<string[]>(["public", "personal"]);
  const [permissions, setPermissions] = useState<WebUserFeaturePermissions>({
    ...DEFAULT_MEMBER_FEATURE_PERMISSIONS,
  });
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleteConfirm = useInlineConfirm({ disabled: busy });
  const resetDeleteConfirm = deleteConfirm.reset;

  const lastLoadedStampRef = useRef<string>("");

  const loadFromGroup = (g: PermissionGroupRecord) => {
    setName(g.name);
    setDescription(g.description || "");
    setRootsText((g.allowedRoots || []).join("\n"));
    setModels([...(g.allowedModels || [])]);
    setSkills([...(g.allowedSkills || [])]);
    setScopes([...(g.knowledgeScopes || [])]);
    setPermissions({ ...DEFAULT_MEMBER_FEATURE_PERMISSIONS, ...(g.permissions || {}) });
  };

  const resetForCreate = () => {
    setIsCreating(true);
    setSecondaryTab("basic");
    setName("");
    setDescription("");
    setRootsText("");
    setModels([]);
    setSkills([]);
    setScopes(["public", "personal"]);
    setPermissions({ ...DEFAULT_MEMBER_FEATURE_PERMISSIONS });
  };

  const selectedGroup = useMemo(
    () => (isCreating ? null : groups.find((g) => g.id === selectedId) ?? groups[0] ?? null),
    [groups, selectedId, isCreating],
  );

  useEffect(() => {
    resetDeleteConfirm();
  }, [selectedGroup?.id, isCreating, resetDeleteConfirm]);

  useEffect(() => {
    if (isCreating) return;
    if (!selectedGroup) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (selectedGroup.id !== selectedId) {
      setSelectedId(selectedGroup.id);
    }
    const stamp = `${selectedGroup.id}:${selectedGroup.updatedAt}`;
    if (lastLoadedStampRef.current !== stamp) {
      lastLoadedStampRef.current = stamp;
      loadFromGroup(selectedGroup);
    }
  }, [selectedGroup, selectedId, isCreating]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.name.toLowerCase().includes(q)
        || (g.description || "").toLowerCase().includes(q),
    );
  }, [groups, search]);

  const boundMembers = useMemo(
    () => (selectedGroup ? users.filter((u) => (u.groupIds || []).includes(selectedGroup.id)) : []),
    [users, selectedGroup],
  );

  const isDirty = useMemo(() => {
    if (isCreating) {
      return Boolean(name.trim() || description.trim() || skills.length > 0 || models.length > 0);
    }
    if (!selectedGroup) return false;
    const sameArray = (a: readonly string[], b: readonly string[]) =>
      a.length === b.length && a.every((v, idx) => v === b[idx]);
    return (
      name.trim() !== selectedGroup.name
      || description.trim() !== (selectedGroup.description || "")
      || !sameArray(parseMultilineList(rootsText), selectedGroup.allowedRoots || [])
      || !sameArray(models, selectedGroup.allowedModels || [])
      || !sameArray(skills, selectedGroup.allowedSkills || [])
      || !sameArray(scopes, selectedGroup.knowledgeScopes || [])
      || JSON.stringify(permissions) !== JSON.stringify({ ...DEFAULT_MEMBER_FEATURE_PERMISSIONS, ...(selectedGroup.permissions || {}) })
    );
  }, [isCreating, selectedGroup, name, description, rootsText, models, skills, scopes, permissions]);

  const handleSave = async () => {
    if (isCreating) {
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
        setIsCreating(false);
        lastLoadedStampRef.current = "";
      }
      return;
    }

    if (!selectedGroup) return;
    const ok = await onAction(
      {
        action: "update_group",
        id: selectedGroup.id,
        name: name.trim(),
        description: description.trim(),
        allowedRoots: parseMultilineList(rootsText),
        allowedModels: models,
        allowedSkills: skills,
        knowledgeScopes: scopes,
        permissions,
      },
      `已更新权限组「${name.trim()}」（相关跟随成员将自动同步生效）`,
    );
    if (ok) {
      lastLoadedStampRef.current = "";
    }
  };

  return (
    <div className="account-wb-split">
      {/* Middle Pane: Group List */}
      <aside className="account-wb-list-pane" aria-label="权限组清单">
        <div className="account-wb-list-top">
          <div className="account-wb-list-head">
            <span className="account-wb-list-title">岗位权限组 ({filteredGroups.length})</span>
            <ConfigButton type="button" variant="primary" size="small" disabled={busy} onClick={resetForCreate}>
              + 新建组
            </ConfigButton>
          </div>
          <div className="account-wb-list-subactions">
            <div className="account-search-input-wrap">
              <svg className="account-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input
                type="search"
                className="settings-input has-search-icon account-wb-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索岗位组名称或说明..."
                aria-label="搜索权限组"
              />
            </div>
            <ConfigButton
              type="button"
              size="small"
              disabled={busy}
              onClick={() =>
                void onAction(
                  { action: "apply_preset_groups" },
                  "已导入销售/采购/生产/财务/研发预设岗位组",
                )
              }
            >
              一键导入预设岗位组
            </ConfigButton>
          </div>
        </div>

        <div className="account-wb-list-scroll">
          {filteredGroups.length === 0 ? (
            <div className="account-empty-hint" style={{ margin: 8 }}>
              暂无岗位组，点击上方「一键导入预设岗位组」或「+ 新建组」创建。
            </div>
          ) : (
            filteredGroups.map((g) => {
              const memberCount = users.filter((u) => (u.groupIds || []).includes(g.id)).length;
              const isSelected = !isCreating && selectedGroup?.id === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  data-account-group-row={g.id}
                  className={`account-wb-list-item${isSelected ? " is-active" : ""}`}
                  onClick={() => {
                    setIsCreating(false);
                    setSelectedId(g.id);
                    lastLoadedStampRef.current = `${g.id}:${g.updatedAt}`;
                    loadFromGroup(g);
                  }}
                >
                  <span className="account-avatar is-sm">{g.name.slice(0, 1)}</span>
                  <div className="account-wb-list-meta">
                    <div className="account-wb-list-name-row">
                      <strong className="account-wb-list-name">{g.name}</strong>
                      <span className="account-meta-tag">{memberCount} 人</span>
                    </div>
                    <div className="account-wb-list-sub">
                      <span>{g.allowedSkills.length ? `${g.allowedSkills.length} 项 Skills` : "Skills 不限"}</span>
                      <span>· {g.knowledgeScopes.length} 层知识</span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Pane: Group Detail Workbench */}
      <section className="account-wb-detail-pane">
        {!isCreating && !selectedGroup ? (
          <div className="account-wb-empty-center">
            <div className="account-empty-hint">
              请先在左侧选择或创建一个岗位权限组。
            </div>
          </div>
        ) : (
          <>
            <div className="account-wb-detail-header">
              <div className="account-user-main">
                <span className="account-avatar is-admin">{(name || "组").slice(0, 1)}</span>
                <div className="account-user-meta">
                  <div className="account-user-title-line">
                    <strong>{isCreating ? (name || "新建岗位权限组") : selectedGroup?.name}</strong>
                    {!isCreating && (
                      <span className="account-scope-tag">绑定成员 {boundMembers.length} 人</span>
                    )}
                    <span className="account-meta-tag">
                      {skills.length ? `白名单 ${skills.length} 项 Skills` : "Skills 不限"}
                    </span>
                  </div>
                  <div className="account-user-summary">
                    {description || "按岗位集中管理知识范围、Skills 白名单与基础能力授权，调整后自动继承至所有跟随成员。"}
                  </div>
                </div>
              </div>

              {!isCreating && selectedGroup && (
                <div className="account-user-actions">
                  {(() => {
                    const isDeleting = deletingId === selectedGroup.id;
                    const isConfirming = deleteConfirm.isConfirming(selectedGroup.id);
                    return (
                      <ConfigButton
                        type="button"
                        variant="danger"
                        size="small"
                        data-inline-confirm-id={selectedGroup.id}
                        className={isConfirming || isDeleting ? "is-confirming" : undefined}
                        disabled={busy || isDeleting}
                        onClick={() => {
                          deleteConfirm.armOrConfirm(selectedGroup.id, () => {
                            setDeletingId(selectedGroup.id);
                            void onAction(
                              { action: "delete_group", id: selectedGroup.id },
                              `已删除权限组「${selectedGroup.name}」`,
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
                      >
                        {isDeleting ? "正在删除…" : isConfirming ? "确认删除" : "删除"}
                      </ConfigButton>
                    );
                  })()}
                </div>
              )}
            </div>

            <div className="account-wb-subtabs-wrap">
              <div className="account-wb-subtabs" role="tablist" aria-label="权限组配置分区">
                {GROUP_SECONDARY_TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={secondaryTab === t.id}
                    data-group-subtab={t.id}
                    className={`account-wb-subtab${secondaryTab === t.id ? " is-active" : ""}`}
                    onClick={() => setSecondaryTab(t.id)}
                  >
                    <span>{t.label}</span>
                    {t.id === "skills" && (
                      <span className="account-subtab-badge">{skills.length ? `${skills.length} 项` : "不限"}</span>
                    )}
                    {t.id === "knowledge" && !isCreating && (
                      <span className="account-subtab-badge">{boundMembers.length} 人</span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div className="account-wb-detail-scroll">
              {secondaryTab === "basic" && (
                <div className="account-wb-tab-panel">
                  <div className="account-grid-2">
                    <label className="account-field">
                      <span>权限组名称 *</span>
                      <input
                        type="text"
                        className="settings-input"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="如 销售岗位"
                        required
                      />
                    </label>
                    <label className="account-field">
                      <span>岗位职责说明</span>
                      <input
                        type="text"
                        className="settings-input"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="如 开放销售知识库、报价单技能，禁用终端与代码写入"
                      />
                    </label>
                  </div>

                  <CapabilitiesSwitchSection
                    permissions={permissions}
                    onTogglePermission={(k: WebUserPermissionKey, val: boolean) =>
                      setPermissions((p) => ({ ...p, [k]: val }))
                    }
                    disabled={busy}
                  />

                  <AllowedRootsSection
                    allowedRootsText={rootsText}
                    onChangeAllowedRootsText={setRootsText}
                    disabled={busy}
                  />

                  <ModelsWhitelistSection
                    availableModels={availableModels}
                    allowedModels={models}
                    onChangeAllowedModels={setModels}
                    disabled={busy}
                  />
                </div>
              )}

              {secondaryTab === "skills" && (
                <div className="account-wb-tab-panel">
                  <SkillsCardPicker
                    mode="group"
                    availableSkills={availableSkills}
                    selectedSkills={skills}
                    onChangeSelectedSkills={setSkills}
                    disabled={busy}
                  />
                </div>
              )}

              {secondaryTab === "knowledge" && (
                <div className="account-wb-tab-panel">
                  <KnowledgeScopesSection
                    knowledgeCatalog={knowledgeCatalog}
                    selectedKnowledgeScopes={scopes}
                    onChangeKnowledgeScopes={setScopes}
                    disabled={busy}
                  />

                  <div className="account-perm-block">
                    <div className="account-perm-block-title">
                      当前绑定成员 ({boundMembers.length})
                    </div>
                    {isCreating ? (
                      <div className="account-empty-hint">保存新建权限组后，可在「账号管理」中勾选成员加入本组。</div>
                    ) : boundMembers.length === 0 ? (
                      <div className="account-empty-hint">暂无成员归属此权限组，可在「账号管理 → 岗位与执行能力」中添加。</div>
                    ) : (
                      <div className="account-member-cards-grid">
                        {boundMembers.map((u) => (
                          <div key={u.id} className="account-member-mini-card">
                            <span className={`account-avatar is-sm${u.role === "admin" ? " is-admin" : ""}`}>
                              {(u.displayName || u.username).slice(0, 1).toUpperCase()}
                            </span>
                            <div className="account-member-mini-meta">
                              <strong>{u.displayName}</strong>
                              <small>
                                @{u.username}
                                {u.department ? ` · ${u.department}` : ""}
                                {u.odooBinding?.uid ? ` · UID #${u.odooBinding.uid}` : ""}
                              </small>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="account-wb-footer">
              <div className="account-wb-footer-status">
                {isDirty ? (
                  <span className="account-dirty-pill">有未保存修改</span>
                ) : (
                  <span className="account-clean-hint">
                    {isCreating ? "配置岗位权限后点击右侧创建" : `修改本组后将自动同步至 ${boundMembers.length} 名绑定成员`}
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
                    } else if (selectedGroup) {
                      loadFromGroup(selectedGroup);
                    }
                  }}
                >
                  {isCreating ? "取消新建" : "还原修改"}
                </ConfigButton>
                <ConfigButton
                  type="button"
                  variant="primary"
                  size="small"
                  disabled={busy || !name.trim() || (!isCreating && !isDirty)}
                  onClick={() => void handleSave()}
                >
                  {isCreating ? "创建权限组" : "保存权限组"}
                </ConfigButton>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
