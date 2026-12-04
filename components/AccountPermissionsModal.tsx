"use client";

import { useCallback, useEffect, useState } from "react";
import { resetWebUserCapabilitiesCache, resolveWebUserCapabilities } from "@/lib/web-user-client";
import { GroupsTab } from "./account-permissions/GroupsTab";
import { MyAccountTab } from "./account-permissions/MyAccountTab";
import type {
  SelectableModelOption,
  SelectableSkillOption,
  UsersPermissionsApiResponse,
} from "./account-permissions/types";
import { UsersTab } from "./account-permissions/UsersTab";

type AccountModalTab = "users" | "groups" | "me";

export function AccountPermissionsModal({
  cwd,
  onClose,
}: {
  cwd: string | null;
  onClose: () => void;
}) {
  const [data, setData] = useState<UsersPermissionsApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<AccountModalTab>("me");
  const [availableModels, setAvailableModels] = useState<SelectableModelOption[]>([]);
  const [availableSkills, setAvailableSkills] = useState<SelectableSkillOption[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/web-users", { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as (UsersPermissionsApiResponse & { error?: string }) | null;
      if (!res.ok || !body) throw new Error(body?.error || "读取账号与权限数据失败");
      setData(body);
      setTab((prev) => {
        if (!body.canManage) return "me";
        return prev === "me" && !body.users.length && body.groups.length === 0 ? "users" : prev;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Only admins fetch models/skills catalog pickers when a workspace cwd exists
  useEffect(() => {
    if (!data?.canManage || !cwd) return;
    let active = true;
    void fetch(`/api/models?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { modelList?: Array<{ id: string; name: string; provider: string }> } | null) => {
        if (!active || !Array.isArray(json?.modelList)) return;
        setAvailableModels(
          json.modelList.map((m) => ({
            key: `${m.provider}/${m.id}`,
            id: m.id,
            name: m.name || m.id,
            provider: m.provider,
          })),
        );
      })
      .catch(() => {});

    void fetch(`/api/skills?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { skills?: Array<{ name: string; description?: string }> } | null) => {
        if (!active || !Array.isArray(json?.skills)) return;
        setAvailableSkills(json.skills.map((s) => ({ name: s.name, description: s.description })));
      })
      .catch(() => {});

    return () => { active = false; };
  }, [data?.canManage, cwd]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleAction = useCallback(async (payload: Record<string, unknown>, okMessage: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/web-users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(body?.error || "操作失败");
      setNotice(okMessage);
      resetWebUserCapabilitiesCache();
      await Promise.all([loadData(), resolveWebUserCapabilities({ force: true })]);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, [loadData]);

  const canManage = Boolean(data?.canManage);

  return (
    <div
      className="account-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={canManage ? "账户与权限管理" : "我的账户与权限"}
      data-account-permissions-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="account-modal-card">
        <div className="account-modal-header">
          <div>
            <h2>{canManage ? "账户与权限管理" : "我的账户与权限"}</h2>
            <p>{canManage ? "配置多用户角色、四层知识授权、岗位权限组、模型与工具能力" : "查看本人当前生效的权限边界、工作规则并管理密码"}</p>
          </div>
          <button type="button" className="account-modal-close" aria-label="关闭" onClick={onClose}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {canManage && (
          <div className="account-modal-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "users"}
              data-account-tab="users"
              className={`account-modal-tab${tab === "users" ? " is-active" : ""}`}
              onClick={() => setTab("users")}
            >
              账号管理 ({data?.users.length ?? 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "groups"}
              data-account-tab="groups"
              className={`account-modal-tab${tab === "groups" ? " is-active" : ""}`}
              onClick={() => setTab("groups")}
            >
              权限组与岗位 ({data?.groups.length ?? 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "me"}
              data-account-tab="me"
              className={`account-modal-tab${tab === "me" ? " is-active" : ""}`}
              onClick={() => setTab("me")}
            >
              我的账户
            </button>
          </div>
        )}

        <div className="account-modal-body">
          {error && <div role="alert" className="account-alert error">{error}</div>}
          {notice && <div role="status" className="account-alert ok">{notice}</div>}
          {loading && !data ? (
            <div className="account-empty-hint">正在读取账户与权限信息...</div>
          ) : data ? (
            <>
              {canManage && tab === "users" && (
                <UsersTab
                  users={data.users}
                  groups={data.groups}
                  knowledgeCatalog={data.knowledgeScopes}
                  availableModels={availableModels}
                  availableSkills={availableSkills}
                  currentUserId={data.currentUser?.id ?? null}
                  busy={busy}
                  onAction={handleAction}
                />
              )}
              {canManage && tab === "groups" && (
                <GroupsTab
                  groups={data.groups}
                  users={data.users}
                  knowledgeCatalog={data.knowledgeScopes}
                  availableModels={availableModels}
                  availableSkills={availableSkills}
                  busy={busy}
                  onAction={handleAction}
                />
              )}
              {(!canManage || tab === "me") && (
                <MyAccountTab
                  currentUser={data.currentUser}
                  authEnabled={data.authEnabled}
                  knowledgeCatalog={data.knowledgeScopes}
                  busy={busy}
                  onAction={handleAction}
                />
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
