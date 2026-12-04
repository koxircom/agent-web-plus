"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ConfigButton, ConfigSwitch } from "../SettingsUi";
import { SettingsGroup } from "../SettingsGroup";

type WebUserRole = "admin" | "member";

interface UserRow {
  id: string;
  username: string;
  displayName: string;
  role: WebUserRole;
  allowedRoots: string[];
  defaultCwd: string;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
  isLegacyAdmin?: boolean;
}

interface UsersApiState {
  authEnabled: boolean;
  hasEnvPassword: boolean;
  multiUserEnabled: boolean;
  canManage: boolean;
  currentUser: UserRow | null;
  users: UserRow[];
}

function parseRootsText(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function UsersSettingsPanel() {
  const [data, setData] = useState<UsersApiState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<WebUserRole>("member");
  const [newDefaultCwd, setNewDefaultCwd] = useState("");
  const [newAllowedRoots, setNewAllowedRoots] = useState("");

  // Self-service password change state
  const [selfCurrentPassword, setSelfCurrentPassword] = useState("");
  const [selfNewPassword, setSelfNewPassword] = useState("");
  const [selfConfirmPassword, setSelfConfirmPassword] = useState("");

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [editRole, setEditRole] = useState<WebUserRole>("member");
  const [editDefaultCwd, setEditDefaultCwd] = useState("");
  const [editAllowedRoots, setEditAllowedRoots] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/web-users", { cache: "no-store" });
      const body = await res.json().catch(() => null) as UsersApiState & { error?: string } | null;
      if (!res.ok || !body) {
        throw new Error(body?.error || "读取账号列表失败");
      }
      setData(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const postAction = useCallback(async (payload: Record<string, unknown>, okMessage: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/web-users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => null) as { users?: UserRow[]; error?: string } | null;
      if (!res.ok) {
        throw new Error(body?.error || "操作失败");
      }
      setNotice(okMessage);
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, [load]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ok = await postAction(
      {
        action: "create",
        username: newUsername.trim(),
        displayName: newDisplayName.trim() || newUsername.trim(),
        password: newPassword,
        role: newRole,
        defaultCwd: newDefaultCwd.trim(),
        allowedRoots: parseRootsText(newAllowedRoots),
      },
      `已创建账号 ${newUsername.trim().toLowerCase()}`,
    );
    if (ok) {
      setNewUsername("");
      setNewDisplayName("");
      setNewPassword("");
      setNewDefaultCwd("");
      setNewAllowedRoots("");
    }
  };

  const startEdit = (user: UserRow) => {
    setEditingId(user.id);
    setEditDisplayName(user.displayName);
    setEditPassword("");
    setEditRole(user.role);
    setEditDefaultCwd(user.defaultCwd);
    setEditAllowedRoots(user.allowedRoots.join("\n"));
    setError(null);
    setNotice(null);
  };

  const handleSaveEdit = async (id: string) => {
    const ok = await postAction(
      {
        action: "update",
        id,
        displayName: editDisplayName.trim(),
        ...(editPassword ? { password: editPassword } : {}),
        role: editRole,
        defaultCwd: editDefaultCwd.trim(),
        allowedRoots: parseRootsText(editAllowedRoots),
      },
      "账号配置已更新",
    );
    if (ok) setEditingId(null);
  };

  return (
    <div data-users-settings-panel="true" className="settings-general-stack" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <SettingsGroup divided={false} className="settings-general-section settings-card">
        <div className="settings-card-header">
          <h3 className="settings-card-title">当前登录身份与轻量多用户隔离</h3>
          <p className="settings-general-description">
            为同团队成员分配独立账号、工作目录白名单与会话隔离（主实例单密码 PI_WEB_PASSWORD 始终作为主管理员兼容保留）。同容器 bash 终端仍共享系统 UID，适合可信团队/家庭轻量化合署。
          </p>
        </div>
        <div className="settings-card-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {loading && !data ? (
            <p className="settings-general-description">正在加载账号信息…</p>
          ) : (
            <>
              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    当前账号：{data?.currentUser ? `${data.currentUser.displayName} (@${data.currentUser.username})` : "本地免密模式"}
                  </span>
                  <div className="settings-row-description">
                    角色：{data?.currentUser?.role === "member" ? "普通成员（受目录与会话白名单限制）" : "管理员（全局目录与全部会话）"}
                    {data?.hasEnvPassword ? " · 已配置 PI_WEB_PASSWORD 兜底主管理员" : ""}
                  </div>
                </div>
                <div className="settings-row-control">
                  <ConfigButton variant="secondary" disabled={busy} onClick={() => void load()}>
                    刷新
                  </ConfigButton>
                </div>
              </div>
              {data?.currentUser?.role === "member" && (
                <div className="settings-row-description" style={{ fontSize: 12 }}>
                  允许工作目录：
                  {data.currentUser.allowedRoots.length > 0
                    ? data.currentUser.allowedRoots.join("、")
                    : data.currentUser.defaultCwd || "未分配目录，请联系管理员设置"}
                </div>
              )}
            </>
          )}
          {error && <p role="alert" className="settings-general-error">{error}</p>}
          {notice && <p role="status" style={{ color: "var(--accent)", fontSize: 12, margin: 0 }}>{notice}</p>}
        </div>
      </SettingsGroup>

      {data?.currentUser && !data.currentUser.isLegacyAdmin && (
        <SettingsGroup divided={false} className="settings-general-section settings-card">
          <div className="settings-card-header">
            <h3 className="settings-card-title">修改我的密码</h3>
          </div>
          <form
            data-web-user-change-password-form="true"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (selfNewPassword.length < 6) {
                setError("新密码至少需要 6 位");
                return;
              }
              if (selfNewPassword !== selfConfirmPassword) {
                setError("两次输入的新密码不一致");
                return;
              }
              void postAction(
                {
                  action: "change_password",
                  currentPassword: selfCurrentPassword,
                  newPassword: selfNewPassword,
                },
                "密码已更新，旧登录会话已自动失效",
              ).then((ok) => {
                if (ok) {
                  setSelfCurrentPassword("");
                  setSelfNewPassword("");
                  setSelfConfirmPassword("");
                }
              });
            }}
            className="settings-card-body"
            style={{ display: "flex", flexDirection: "column", gap: 10 }}
          >
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
              <input
                type="password"
                value={selfCurrentPassword}
                onChange={(e) => setSelfCurrentPassword(e.target.value)}
                placeholder="当前密码"
                required
                className="settings-input"
              />
              <input
                type="password"
                value={selfNewPassword}
                onChange={(e) => setSelfNewPassword(e.target.value)}
                placeholder="新密码（至少 6 位）"
                required
                minLength={6}
                className="settings-input"
              />
              <input
                type="password"
                value={selfConfirmPassword}
                onChange={(e) => setSelfConfirmPassword(e.target.value)}
                placeholder="确认新密码"
                required
                minLength={6}
                className="settings-input"
              />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span className="settings-row-description" style={{ fontSize: 12 }}>
                修改成功后会自动刷新当前登录凭据，并使其它设备上的旧 Cookie 立即失效。
              </span>
              <ConfigButton
                type="submit"
                variant="secondary"
                disabled={busy || !selfCurrentPassword || selfNewPassword.length < 6 || !selfConfirmPassword}
              >
                更新密码
              </ConfigButton>
            </div>
          </form>
        </SettingsGroup>
      )}

      {data?.canManage && (
        <>
          <SettingsGroup divided={false} className="settings-general-section settings-card">
            <div className="settings-card-header">
              <h3 className="settings-card-title">成员账号列表（{data.users.length}）</h3>
            </div>
            <div className="settings-card-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {data.users.length === 0 ? (
                <p className="settings-general-description">
                  尚未创建多用户账号。创建后登录页将自动显示用户名输入框；未创建前保持极简单密码模式。
                </p>
              ) : (
                data.users.map((user) => {
                  const isEditing = editingId === user.id;
                  return (
                    <div
                      key={user.id}
                      data-web-user-row={user.username}
                      style={{
                        border: "1px solid var(--border)",
                        borderRadius: 8,
                        padding: "10px 12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>{user.displayName}</strong>
                          <code style={{ fontSize: 12, opacity: 0.8 }}>@{user.username}</code>
                          <span style={{
                            fontSize: 11,
                            padding: "1px 6px",
                            borderRadius: 999,
                            border: "1px solid var(--border)",
                            color: user.role === "admin" ? "var(--accent)" : "var(--text-muted)",
                          }}>
                            {user.role === "admin" ? "管理员" : "成员"}
                          </span>
                          {user.disabled && (
                            <span style={{ fontSize: 11, color: "#dc2626" }}>已禁用</span>
                          )}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <ConfigSwitch
                            checked={!user.disabled}
                            disabled={busy}
                            label={`启用 ${user.username}`}
                            onChange={(enabled) => void postAction(
                              { action: "update", id: user.id, disabled: !enabled },
                              enabled ? `已启用 ${user.username}` : `已禁用 ${user.username}`,
                            )}
                          />
                          <ConfigButton variant="secondary" size="small" disabled={busy} onClick={() => (isEditing ? setEditingId(null) : startEdit(user))}>
                            {isEditing ? "取消" : "编辑"}
                          </ConfigButton>
                          <ConfigButton variant="danger" size="small" disabled={busy} onClick={() => void postAction({ action: "delete", id: user.id }, `已删除 ${user.username}`)}>
                            删除
                          </ConfigButton>
                        </div>
                      </div>

                      {!isEditing ? (
                        <div style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 2 }}>
                          <div>默认工作区：{user.defaultCwd || "（未指定）"}</div>
                          <div>目录白名单：{user.role === "admin" ? "全局（管理员不受限）" : (user.allowedRoots.join(" , ") || "仅默认目录 / 未配置")}</div>
                        </div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 6, borderTop: "1px dashed var(--border)" }}>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                            <input
                              type="text"
                              value={editDisplayName}
                              onChange={(e) => setEditDisplayName(e.target.value)}
                              placeholder="显示名称"
                              className="settings-input"
                            />
                            <select
                              value={editRole}
                              onChange={(e) => setEditRole(e.target.value as WebUserRole)}
                              className="settings-input"
                            >
                              <option value="member">普通成员（目录+会话隔离）</option>
                              <option value="admin">管理员（全局访问）</option>
                            </select>
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                            <input
                              type="password"
                              value={editPassword}
                              onChange={(e) => setEditPassword(e.target.value)}
                              placeholder="留空不改密码（至少 6 位）"
                              className="settings-input"
                            />
                            <input
                              type="text"
                              value={editDefaultCwd}
                              onChange={(e) => setEditDefaultCwd(e.target.value)}
                              placeholder="默认工作区路径（如 /workspace/team-a）"
                              className="settings-input"
                            />
                          </div>
                          {editRole === "member" && (
                            <textarea
                              rows={3}
                              value={editAllowedRoots}
                              onChange={(e) => setEditAllowedRoots(e.target.value)}
                              placeholder="允许访问的目录白名单，每行一个绝对路径"
                              className="settings-input"
                              style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}
                            />
                          )}
                          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                            <ConfigButton variant="primary" size="small" disabled={busy} onClick={() => void handleSaveEdit(user.id)}>
                              保存修改
                            </ConfigButton>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </SettingsGroup>

          <SettingsGroup divided={false} className="settings-general-section settings-card">
            <div className="settings-card-header">
              <h3 className="settings-card-title">新增账号</h3>
            </div>
            <form className="settings-card-body" onSubmit={handleCreate} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                <input
                  type="text"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="用户名（如 colleague）"
                  required
                  className="settings-input"
                />
                <input
                  type="text"
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  placeholder="显示名（如 同事A）"
                  className="settings-input"
                />
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="登录密码（至少 6 位）"
                  required
                  minLength={6}
                  className="settings-input"
                />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: 8 }}>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as WebUserRole)}
                  className="settings-input"
                >
                  <option value="member">普通成员</option>
                  <option value="admin">管理员</option>
                </select>
                <input
                  type="text"
                  value={newDefaultCwd}
                  onChange={(e) => setNewDefaultCwd(e.target.value)}
                  placeholder="默认工作区目录（可选，如 /workspace/work/colleague）"
                  className="settings-input"
                />
              </div>
              {newRole === "member" && (
                <textarea
                  rows={2}
                  value={newAllowedRoots}
                  onChange={(e) => setNewAllowedRoots(e.target.value)}
                  placeholder="允许访问的目录白名单，每行或逗号分隔绝对路径（如 /workspace/work/colleague）"
                  className="settings-input"
                  style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}
                />
              )}
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <ConfigButton type="submit" variant="primary" disabled={busy || !newUsername.trim() || newPassword.length < 6}>
                  创建成员账号
                </ConfigButton>
              </div>
            </form>
          </SettingsGroup>
        </>
      )}
    </div>
  );
}
