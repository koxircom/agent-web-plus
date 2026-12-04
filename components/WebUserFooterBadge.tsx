"use client";

import { useWebUserCapabilities } from "@/hooks/useWebUserCapabilities";

export function WebUserFooterBadge({ onOpenUsers }: { onOpenUsers: () => void }) {
  const capabilities = useWebUserCapabilities();
  const user = capabilities.authEnabled ? capabilities.currentUser : null;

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
        <span className="sidebar-footer-role">{isAdmin ? "管理员" : "成员"}</span>
      </span>
    </button>
  );
}
