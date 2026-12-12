"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ACCOUNT_MODAL_FRESH_SKIP_MS,
  clearAccountModalCache,
  getCachedAccountModalEntry,
  getCachedAccountModels,
  getCachedAccountSkills,
  invalidateAccountModalPayload,
  prefetchAccountModalPayload,
  prefetchAccountModels,
  setCachedAccountSkills,
} from "@/lib/modal-open-controllers";
import {
  getCachedWebUserCapabilities,
  primeWebUserCapabilitiesFromResponse,
  resetWebUserCapabilitiesCache,
  resolveWebUserCapabilities,
} from "@/lib/web-user-client";

export { clearAccountModalCache };
import { GroupsTab } from "./account-permissions/GroupsTab";
import { MyAccountTab } from "./account-permissions/MyAccountTab";
import type {
  SelectableModelOption,
  SelectableSkillOption,
  UsersPermissionsApiResponse,
} from "./account-permissions/types";
import { UsersTab } from "./account-permissions/UsersTab";

type AccountModalTab = "users" | "groups" | "me";

function mergeSkillOptions(
  primary: readonly SelectableSkillOption[],
  secondary: readonly SelectableSkillOption[],
): SelectableSkillOption[] {
  const map = new Map<string, SelectableSkillOption>();
  for (const item of primary) map.set(item.name, item);
  for (const item of secondary) {
    const existing = map.get(item.name);
    if (!existing || (!existing.description && item.description)) {
      map.set(item.name, item);
    }
  }
  return Array.from(map.values());
}

export function AccountPermissionsModal({
  cwd,
  onClose,
}: {
  cwd: string | null;
  onClose: () => void;
}) {
  const [initialEntry] = useState(() => getCachedAccountModalEntry());
  const initialCache = initialEntry?.data ?? null;
  const [data, setData] = useState<UsersPermissionsApiResponse | null>(initialCache);
  const [loading, setLoading] = useState(() => !initialCache);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<AccountModalTab>(() => (initialCache && !initialCache.canManage ? "me" : "users"));
  const [availableModels, setAvailableModels] = useState<SelectableModelOption[]>(() => {
    const effective = cwd || initialCache?.catalogCwd || initialCache?.currentUser?.defaultCwd || null;
    return getCachedAccountModels(effective) ?? [];
  });
  const [availableSkills, setAvailableSkills] = useState<SelectableSkillOption[]>(() => {
    const fromCatalog = initialCache?.canManage && Array.isArray(initialCache.catalogSkills)
      ? initialCache.catalogSkills
      : [];
    const effective = cwd || initialCache?.catalogCwd || initialCache?.currentUser?.defaultCwd || null;
    const fromCwd = getCachedAccountSkills(effective) ?? [];
    return mergeSkillOptions(fromCatalog, fromCwd);
  });

  const loadData = useCallback(async (options?: { background?: boolean; force?: boolean }): Promise<UsersPermissionsApiResponse | null> => {
    const background = options?.background === true;
    const force = options?.force === true;
    if (!background) setLoading(true);
    setError(null);
    try {
      const body = await prefetchAccountModalPayload({ force });
      if (!body) throw new Error("读取账号与权限数据失败");
      setData(body);
      if (body.canManage && Array.isArray(body.catalogSkills) && body.catalogSkills.length > 0) {
        setAvailableSkills((prev) => mergeSkillOptions(body.catalogSkills || [], prev));
      }
      setTab((prev) => (!body.canManage ? "me" : prev));
      return body;
    } catch (err) {
      if (!background || !getCachedAccountModalEntry()) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return null;
    } finally {
      if (!background) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialEntry && initialEntry.ageMs < ACCOUNT_MODAL_FRESH_SKIP_MS) {
      return;
    }
    void loadData({ background: Boolean(initialEntry), force: Boolean(initialEntry) });
  }, [loadData, initialEntry]);

  // Fetch models (immediately in parallel if cwd & admin capability already known)
  useEffect(() => {
    const cachedCaps = getCachedWebUserCapabilities();
    const canManageKnown = data?.canManage ?? (cachedCaps.loaded ? cachedCaps.canManage : false);
    if (!canManageKnown) return;
    const effectiveCwd = cwd || data?.catalogCwd || data?.currentUser?.defaultCwd || null;
    if (!effectiveCwd) return;

    const cachedHit = getCachedAccountModels(effectiveCwd);
    if (cachedHit) {
      setAvailableModels(cachedHit);
      return;
    }

    let active = true;
    void prefetchAccountModels(effectiveCwd)
      .then((mapped) => {
        if (active && mapped) setAvailableModels(mapped);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [data?.canManage, data?.catalogCwd, data?.currentUser?.defaultCwd, cwd]);

  // Only hit /api/skills when /api/web-users catalogSkills is empty or project cwd differs
  useEffect(() => {
    if (!data?.canManage) return;
    const effectiveCwd = cwd || data.catalogCwd || data.currentUser?.defaultCwd || null;
    if (!effectiveCwd) return;

    const hasCatalogSkills = Array.isArray(data.catalogSkills) && data.catalogSkills.length > 0;
    const sameRootAsCatalog = Boolean(data.catalogCwd && effectiveCwd === data.catalogCwd);
    if (hasCatalogSkills && (!cwd || sameRootAsCatalog)) {
      return;
    }

    const cachedHit = getCachedAccountSkills(effectiveCwd);
    if (cachedHit) {
      setAvailableSkills((prev) => mergeSkillOptions(prev, cachedHit));
      return;
    }

    let active = true;
    void fetch(`/api/skills?cwd=${encodeURIComponent(effectiveCwd)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { skills?: Array<{ name: string; description?: string }> } | null) => {
        if (!active || !Array.isArray(json?.skills)) return;
        const mapped = json.skills.map((s) => ({ name: s.name, description: s.description }));
        setCachedAccountSkills(effectiveCwd, mapped);
        setAvailableSkills((prev) => mergeSkillOptions(prev, mapped));
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [data?.canManage, data?.catalogCwd, data?.catalogSkills, data?.currentUser?.defaultCwd, cwd]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleAction = useCallback(
    async (payload: Record<string, unknown>, okMessage: string): Promise<boolean> => {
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
        invalidateAccountModalPayload();
        resetWebUserCapabilitiesCache();
        const refreshed = await loadData({ background: true, force: true });
        if (refreshed) {
          primeWebUserCapabilitiesFromResponse(refreshed);
        } else {
          await resolveWebUserCapabilities({ force: true });
        }
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [loadData],
  );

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
      <div className={`account-modal-card${canManage ? " is-workbench" : " is-compact"}`}>
        <div className="account-modal-header">
          <div className="account-modal-header-copy">
            <h2>{canManage ? "账户与权限管理" : "我的账户与权限"}</h2>
            <p>
              {canManage
                ? "按岗位权限组继承、三态个人覆盖与全量 Skills 卡片管理团队访问边界"
                : "查看当前生效的权限边界、配置个人偏好与更新登录密码"}
            </p>
          </div>
          <button type="button" className="account-modal-close" aria-label="关闭窗口" onClick={onClose}>
            <span>ESC</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {(error || notice) && (
          <div className="account-wb-banners">
            {error && <div role="alert" className="account-alert error">{error}</div>}
            {notice && <div role="status" className="account-alert ok">{notice}</div>}
          </div>
        )}

        <div className={canManage ? "account-wb-shell" : "account-modal-body"}>
          {canManage && (
            <aside className="account-wb-nav" role="tablist" aria-label="账户与权限一级导航">
              <div className="account-wb-nav-label">控制台</div>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "users"}
                data-account-tab="users"
                className={`account-wb-nav-btn${tab === "users" ? " is-active" : ""}`}
                onClick={() => setTab("users")}
              >
                <span className="account-wb-nav-btn-left">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                  </svg>
                  <span>账号管理</span>
                </span>
                <span className="account-wb-nav-count">{data?.users.length ?? 0}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "groups"}
                data-account-tab="groups"
                className={`account-wb-nav-btn${tab === "groups" ? " is-active" : ""}`}
                onClick={() => setTab("groups")}
              >
                <span className="account-wb-nav-btn-left">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    <path d="m9 12 2 2 4-4" />
                  </svg>
                  <span>权限组与岗位</span>
                </span>
                <span className="account-wb-nav-count">{data?.groups.length ?? 0}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "me"}
                data-account-tab="me"
                className={`account-wb-nav-btn${tab === "me" ? " is-active" : ""}`}
                onClick={() => setTab("me")}
              >
                <span className="account-wb-nav-btn-left">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <circle cx="12" cy="10" r="3" />
                    <path d="M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662" />
                  </svg>
                  <span>我的账户</span>
                </span>
              </button>
            </aside>
          )}

          <div className="account-wb-main">
            {loading && !data ? (
              <div className="account-wb-empty-center">
                <div className="account-empty-hint">正在读取账户与权限信息...</div>
              </div>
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
    </div>
  );
}
