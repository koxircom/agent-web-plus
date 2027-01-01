"use client";

import { useEffect } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";
import { prefetchAccountModalPayload } from "@/lib/modal-open-controllers";
import { preloadAccountPermissionsModal } from "./app-shell/AppShellDynamicPanels";

export function WebUserFooterBadge({ onOpenUsers }: { onOpenUsers: () => void }) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const capabilities = useWebUserCapabilities();
  const user = capabilities.authEnabled ? capabilities.currentUser : null;

  useEffect(() => {
    if (!user || typeof window === "undefined") return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(() => {
        void preloadAccountPermissionsModal().catch(() => {});
      }, { timeout: 2500 });
      return () => {
        win.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(() => {
      void preloadAccountPermissionsModal().catch(() => {});
    }, 2500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [user]);

  if (!user) {
    return <div className="sidebar-footer-spacer" aria-hidden="true" />;
  }

  const label = (user.displayName || user.username).trim();
  const initial = (label[0] || "U").toUpperCase();
  const isAdmin = user.role === "admin";

  return (
    <button
      type="button"
      className="sidebar-footer-user-btn"
      data-web-user-footer-badge="true"
      data-web-user-role={user.role}
      onPointerEnter={() => {
        void preloadAccountPermissionsModal().catch(() => {});
        void prefetchAccountModalPayload().catch(() => {});
      }}
      onFocus={() => {
        void preloadAccountPermissionsModal().catch(() => {});
        void prefetchAccountModalPayload().catch(() => {});
      }}
      onClick={onOpenUsers}
      title={`${label} (@${user.username})`}
    >
      <span
        aria-hidden="true"
        className={`sidebar-footer-avatar${isAdmin ? " is-admin" : ""}`}
      >
        {initial}
      </span>
      <span className="sidebar-footer-identity">
        <span className="sidebar-footer-name">{label}</span>
        <span className="sidebar-footer-role">{isEn ? (isAdmin ? "Admin" : "Member") : (isAdmin ? "管理员" : "成员")}</span>
      </span>
    </button>
  );
}
