"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ChangePasswordForm } from "../settings/ChangePasswordForm";
import { ConfigButton } from "../SettingsUi";
import { FEATURE_PERMISSION_LABELS } from "@/lib/web-permissions";
import type { AccountUserRow, KnowledgeScopeDefinition } from "./types";

interface Props {
  currentUser: AccountUserRow | null;
  authEnabled: boolean;
  knowledgeCatalog: readonly KnowledgeScopeDefinition[];
  busy: boolean;
  onAction: (payload: Record<string, unknown>, okMessage: string) => Promise<boolean>;
}

export function MyAccountTab({
  currentUser,
  authEnabled,
  knowledgeCatalog,
  busy,
  onAction,
}: Props) {
  const [rules, setRules] = useState(currentUser?.personalPromptRules || "");
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    setRules(currentUser?.personalPromptRules || "");
  }, [currentUser?.personalPromptRules]);

  const handleSaveRules = async (e: FormEvent) => {
    e.preventDefault();
    await onAction(
      { action: "update_personal_rules", personalPromptRules: rules.trim() },
      "个人规则与偏好已保存",
    );
  };

  const handleLogout = async () => {
    setSigningOut(true);
    try {
      await fetch("/api/web-auth", { method: "DELETE" });
      window.location.assign("/login");
    } finally {
      setSigningOut(false);
    }
  };

  if (!authEnabled && !currentUser) {
    return (
      <div className="account-wb-me-scroll">
        <div className="account-empty-hint">
          当前环境未开启多用户认证，如在团队部署中开启认证，可在此管理个人偏好与登录密码。
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div className="account-wb-me-scroll">
        <div className="account-empty-hint">未能读取当前登录账户信息。</div>
      </div>
    );
  }

  const eff = currentUser.effectivePermissions;
  const allowRulesEdit = currentUser.role === "admin" || Boolean(eff?.permissions?.allowPersonalMemory);

  return (
    <div className="account-wb-me-scroll">
      <div className="account-tab-stack">
        <div className="account-card">
          <div className="account-user-header">
            <div className="account-user-main">
              <span className={`account-avatar${currentUser.role === "admin" ? " is-admin" : ""}`}>
                {(currentUser.displayName || currentUser.username).slice(0, 1).toUpperCase()}
              </span>
              <div className="account-user-meta">
                <div className="account-user-title-line">
                  <strong>{currentUser.displayName}</strong>
                  <span className="account-username">@{currentUser.username}</span>
                  <span className={`account-role-tag${currentUser.role === "admin" ? " is-admin" : ""}`}>
                    {currentUser.role === "admin" ? "管理员" : "普通成员"}
                  </span>
                  {currentUser.department && <span className="account-meta-tag">{currentUser.department}</span>}
                  {currentUser.odooBinding ? (
                    <span className="account-meta-tag">
                      Odoo: {currentUser.odooBinding.login} · UID #{currentUser.odooBinding.uid}
                    </span>
                  ) : (
                    currentUser.externalAccount && <span className="account-meta-tag">Odoo: {currentUser.externalAccount}</span>
                  )}
                  {eff?.groupNames?.map((gName) => (
                    <span key={gName} className="account-scope-tag">{gName}</span>
                  ))}
                </div>
                <div className="account-user-summary">
                  {currentUser.defaultCwd ? `默认工作区：${currentUser.defaultCwd}` : "默认工作区：跟随全局"}
                </div>
              </div>
            </div>
            <ConfigButton size="small" disabled={signingOut || busy} onClick={() => void handleLogout()}>
              {signingOut ? "正在退出..." : "退出登录"}
            </ConfigButton>
          </div>
        </div>

        <div className="account-card">
          <div className="account-card-title">当前生效权限明细</div>
          <div className="account-effective-grid">
            <div>
              <span className="account-effective-label">知识与规则层级</span>
              <div className="account-perm-chip-grid">
                {(eff?.knowledgeScopes || []).map((sid) => {
                  const def = knowledgeCatalog.find((k) => k.id === sid);
                  return <span key={sid} className="account-scope-tag">{def?.label || sid}</span>;
                })}
              </div>
            </div>
            <div>
              <span className="account-effective-label">能力与工具授权</span>
              <div className="account-perm-chip-grid">
                {FEATURE_PERMISSION_LABELS.map((item) => {
                  const allowed = currentUser.role === "admin" || Boolean(eff?.permissions?.[item.key]);
                  return (
                    <span key={item.key} className={`account-cap-pill${allowed ? " is-on" : " is-off"}`}>
                      {allowed ? "已开通" : "已禁用"} · {item.label}
                    </span>
                  );
                })}
              </div>
            </div>
            <div>
              <span className="account-effective-label">模型与技能访问范围</span>
              <div className="account-user-summary">
                模型：{eff?.allModels ? "不限（全部已配置模型）" : eff?.allowedModels.join(", ") || "无"}
                {" · "}
                技能：{eff?.allSkills ? "不限（项目与全局技能）" : eff?.allowedSkills.join(", ") || "无"}
              </div>
            </div>
            {currentUser.role === "member" && (
              <div>
                <span className="account-effective-label">允许访问的工作区目录</span>
                <div className="account-user-summary">
                  {eff?.allowedRoots?.length ? eff.allowedRoots.join("  |  ") : "暂未分配工作区目录"}
                </div>
              </div>
            )}
          </div>
        </div>

        <form className="account-card account-form-card" onSubmit={(e) => void handleSaveRules(e)}>
          <div className="account-card-title">个人固定规则与工作偏好</div>
          <textarea
            rows={4}
            className="settings-input"
            value={rules}
            disabled={!allowRulesEdit || busy}
            onChange={(e) => setRules(e.target.value)}
            placeholder={allowRulesEdit ? "填写仅对本人生效的工作习惯或回答风格偏好..." : "管理员暂未对当前账号开放个人规则编辑"}
          />
          <div className="account-form-actions">
            <ConfigButton type="submit" variant="primary" size="small" disabled={!allowRulesEdit || busy}>
              保存个人偏好
            </ConfigButton>
          </div>
        </form>

        <div className="account-card account-form-card">
          <div className="account-card-title">修改本人登录密码</div>
          <ChangePasswordForm />
        </div>
      </div>
    </div>
  );
}
